/**
 * @figaro-protocol/sdk — The order fee
 *
 * The fee `commitWithOrderFee` sends with a `commit`: a third of the gas the
 * order costs the chain (`commitAndResolveGasOfOrder`), at the base fee of the
 * latest block, in ETH. Sixty percent goes to the designer of the process
 * design the order runs on, thirty to the DAO's Safe and ten to the founder.
 * Every order of the same gas pays the same fee: a share that cannot be paid
 * to its recipient goes to the DAO, and an order whose fee the DAO cannot
 * receive is not sent.
 *
 * No contract charges it. `FigaroCore.commit` takes no ETH and never reads its
 * sender, so a client sends the three transfers and the `commit` in one
 * transaction through Multicall3's `aggregate3Value`, all or nothing
 * (`docs/DESIGN_DECISIONS.md` § 53). A party that calls `commit` itself pays
 * no fee, and the Core treats its order the same.
 *
 * The batch path charges no fee: there the relay sends the transaction and
 * pays its gas.
 */

import { encodeFunctionData, parseAbi, type PublicClient, type WalletClient } from "viem";
import { CORE_ABI, KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND } from "./abis.js";
import { isNewProcessId } from "./commitments.js";
import { assertOrderFitsResolveCap, commitAndResolveGasOfOrder } from "./gasCeilings.js";
import type { Address, Commitment, Hex } from "./types.js";

// ── The rule ────────────────────────────────────────────────────────────────

/** The fee is the order's gas divided by this, at the base fee. */
export const ORDER_FEE_GAS_DIVISOR = 3n;

/** Each recipient's share of the fee, in percent. */
export const ORDER_FEE_SHARES = { designer: 60n, dao: 30n, founder: 10n } as const;

export type OrderFeeRole = keyof typeof ORDER_FEE_SHARES;

/** The order fee in wei for an order at `baseFeePerGas`: a third of
 *  `commitAndResolveGasOfOrder(root)` times the base fee, rounded down. */
export function orderFee(root: boolean, baseFeePerGas: bigint): bigint {
    if (baseFeePerGas < 0n) throw new Error(`base fee is negative: ${baseFeePerGas}`);
    return (commitAndResolveGasOfOrder(root) * baseFeePerGas) / ORDER_FEE_GAS_DIVISOR;
}

/** The three addresses the fee is paid to. The designer is absent when the
 *  order names no process design, one nobody registered, or one whose
 *  deposit was withdrawn (`readProcessDesigner`'s `depositWithdrawn`;
 *  `docs/DESIGN_DECISIONS.md` § 41): the caller leaves it out. */
export interface OrderFeeRecipients {
    designer?: Address;
    dao: Address;
    founder: Address;
}

export interface OrderFeeShare {
    role: OrderFeeRole;
    to: Address;
    value: bigint;
}

/**
 * The fee divided among its recipients. The designer and the DAO take their
 * percentage rounded down and the founder the rest. The designer's share goes
 * to the DAO when there is no designer, and the share of each role in
 * `toDao` goes to the DAO. The shares always add up to the fee; one of zero
 * wei is left out.
 */
export function orderFeeShares(
    fee: bigint,
    recipients: OrderFeeRecipients,
    toDao: readonly Exclude<OrderFeeRole, "dao">[] = [],
): OrderFeeShare[] {
    if (fee < 0n) throw new Error(`fee is negative: ${fee}`);
    const designer = (fee * ORDER_FEE_SHARES.designer) / 100n;
    const dao = (fee * ORDER_FEE_SHARES.dao) / 100n;
    const values: Record<OrderFeeRole, bigint> = { designer, dao, founder: fee - designer - dao };
    const moved = new Set<OrderFeeRole>(toDao);
    if (recipients.designer === undefined) moved.add("designer");
    for (const role of moved) {
        values.dao += values[role];
        values[role] = 0n;
    }
    const shares: OrderFeeShare[] = [];
    for (const role of ["designer", "dao", "founder"] as const) {
        const to = recipients[role];
        if (to !== undefined && values[role] > 0n) shares.push({ role, to, value: values[role] });
    }
    return shares;
}

// ── The designer ───────────────────────────────────────────────────────────

/** The reads `readProcessDesigner` makes. */
export interface ProcessDesignerReader {
    readContract(args: { address: Address; abi: typeof KEY_REGISTRY_ABI; functionName: "standing"; args: readonly [Hex, Hex] }): Promise<readonly [Address, bigint, boolean]>;
}

/** Who registered a process design in the list of keys, and whether the
 *  deposit is still there. `null` when the key is not registered. */
export interface ProcessDesigner {
    registeredBy: Address;
    registeredAt: bigint;
    depositWithdrawn: boolean;
}

/** The designer of record of `processDesignHash`: the account that
 *  registered it under the process design kind. */
export async function readProcessDesigner(
    client: ProcessDesignerReader,
    keyRegistry: Address,
    processDesignHash: Hex,
): Promise<ProcessDesigner | null> {
    const [registeredBy, registeredAt, depositWithdrawn] = await client.readContract({
        address: keyRegistry,
        abi: KEY_REGISTRY_ABI,
        functionName: "standing",
        args: [PROCESS_DESIGN_KIND, processDesignHash],
    });
    return registeredAt === 0n ? null : { registeredBy, registeredAt, depositWithdrawn };
}

// ── The bundle ─────────────────────────────────────────────────────────────

/** Multicall3's address, the same on every chain it is deployed to
 *  (https://github.com/mds1/multicall3). A local chain may need it deployed. */
export const MULTICALL3_ADDRESS: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

/** The one Multicall3 function the bundle calls. */
export const MULTICALL3_ABI = parseAbi([
    "struct Call3Value { address target; bool allowFailure; uint256 value; bytes callData; }",
    "struct Result { bool success; bytes returnData; }",
    "function aggregate3Value(Call3Value[] calls) payable returns (Result[] returnData)",
]);

export interface Call3Value {
    target: Address;
    allowFailure: boolean;
    value: bigint;
    callData: Hex;
}

/**
 * The calls of the bundle: one ETH transfer for each share, then the
 * `commit`. Every call must succeed (`allowFailure` false), and the
 * transaction's value is the sum of the shares (`value`), which Multicall3
 * requires.
 */
export function orderFeeCalls(
    core: Address,
    commitment: Commitment,
    buyerSig: Hex,
    sellerSig: Hex,
    shares: readonly OrderFeeShare[],
): { calls: Call3Value[]; value: bigint } {
    const calls: Call3Value[] = shares.map((s) => ({ target: s.to, allowFailure: false, value: s.value, callData: "0x" }));
    calls.push({
        target: core,
        allowFailure: false,
        value: 0n,
        callData: encodeFunctionData({ abi: CORE_ABI, functionName: "commit", args: [commitment, buyerSig, sellerSig] }),
    });
    return { calls, value: shares.reduce((sum, s) => sum + s.value, 0n) };
}

// ── Sending it ─────────────────────────────────────────────────────────────

export interface OrderFeeQuote {
    baseFeePerGas: bigint;
    fee: bigint;
    /** The shares the bundle pays; they add up to `fee`. */
    shares: OrderFeeShare[];
    /** The recipients whose transfer failed when the bundle was simulated, a
     *  contract that refuses ETH: their shares went to the DAO. */
    refused: Exclude<OrderFeeRole, "dao">[];
}

/** The latest block's base fee. A chain without one is refused: the fee is
 *  defined by it. */
export async function readBaseFee(client: { getBlock(args: { blockTag: "latest" }): Promise<{ baseFeePerGas?: bigint | null }> }): Promise<bigint> {
    const { baseFeePerGas } = await client.getBlock({ blockTag: "latest" });
    if (baseFeePerGas === undefined || baseFeePerGas === null) {
        throw new Error("the latest block has no base fee: the order fee is defined by it");
    }
    return baseFeePerGas;
}

/**
 * Send `commit` with the order fee, in one transaction through Multicall3.
 *
 * The bundle is simulated first with every transfer allowed to fail. The
 * share of a designer or a founder whose transfer fails there goes to the
 * DAO, reported in `refused`, so the fee stays the same and a recipient that
 * refuses ETH never blocks the commit. When the DAO's transfer fails, nothing
 * is sent. The bundle then sent allows no call to fail: the transfers and the
 * commit land together or not at all. A commit that would fail fails the
 * simulation, and nothing is sent. Refuses a chain where Multicall3 has no
 * code at `multicall3`.
 *
 * Refuses, as `commit` does, a sub-order that would push its process past
 * the resolve ceiling (`assertOrderFitsResolveCap`).
 */
export async function commitWithOrderFee(
    walletClient: WalletClient,
    publicClient: PublicClient,
    core: Address,
    commitment: Commitment,
    buyerSig: Hex,
    sellerSig: Hex,
    recipients: OrderFeeRecipients,
    multicall3: Address = MULTICALL3_ADDRESS,
): Promise<{ hash: Hex } & OrderFeeQuote> {
    const account = walletClient.account;
    if (!account) throw new Error("the wallet client has no account to send the bundle from");
    await assertOrderFitsResolveCap(publicClient, core, commitment.processId);
    const code = await publicClient.getCode({ address: multicall3 });
    if (code === undefined || code === "0x") throw new Error(`Multicall3 has no code at ${multicall3} on this chain`);

    const baseFeePerGas = await readBaseFee(publicClient);
    const fee = orderFee(isNewProcessId(commitment.processId), baseFeePerGas);
    const offered = orderFeeShares(fee, recipients);

    const trial = orderFeeCalls(core, commitment, buyerSig, sellerSig, offered);
    const { result } = await publicClient.simulateContract({
        account,
        address: multicall3,
        abi: MULTICALL3_ABI,
        functionName: "aggregate3Value",
        args: [trial.calls.map((c, i) => ({ ...c, allowFailure: i < offered.length }))],
        value: trial.value,
    });
    const failed = offered.filter((_, i) => result[i]?.success !== true).map((s) => s.role);
    if (failed.includes("dao")) {
        throw new Error(`the DAO's address ${recipients.dao} refused its share of the order fee: nothing was sent`);
    }
    const refused = failed.filter((role): role is Exclude<OrderFeeRole, "dao"> => role !== "dao");
    const shares = orderFeeShares(fee, recipients, refused);

    const bundle = orderFeeCalls(core, commitment, buyerSig, sellerSig, shares);
    const hash = await walletClient.writeContract({
        account,
        chain: walletClient.chain ?? null,
        address: multicall3,
        abi: MULTICALL3_ABI,
        functionName: "aggregate3Value",
        args: [bundle.calls],
        value: bundle.value,
    });
    return { hash, baseFeePerGas, fee, shares, refused };
}
