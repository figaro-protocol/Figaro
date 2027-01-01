/**
 * @figaro-protocol/sdk — The order fee
 *
 * The fee `commitWithOrderFee` sends with a `commit`: a third of the gas the
 * order costs the chain (`commitAndResolveGasOfOrder`), at the base fee of the
 * latest block, in ETH. Sixty percent goes to the designer of the process
 * design the order runs on, thirty to the DAO's Safe and ten to the founder.
 * Every order of the same gas pays the same fee: a share that cannot be paid
 * to its recipient is paid to the DAO, and an order whose fee the DAO cannot
 * receive is not sent.
 *
 * No contract charges it. `FigaroCore.commit` takes no ETH and never reads its
 * sender, so a client sends the three transfers and the `commit` in one
 * transaction through Multicall3's `aggregate3Value`, all or nothing
 * (`docs/DESIGN_DECISIONS.md` § 62). A party that calls `commit` itself pays
 * no fee, and the Core treats its order the same.
 *
 * On the batch path a relay pays the same fee, by the same rule
 * (`prover/sequencer/src/fee.rs`, held to this module by
 * `test/fixtures/order-fee-vectors.json`), out of the allowance the party
 * grants its operator (`orderPayment.ts`).
 */

import { decodeFunctionData, encodeFunctionData, parseAbi, type PublicClient, type WalletClient } from "viem";
import { CORE_ABI } from "./abis.js";
import { KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND } from "./registries/abis.js";
import { isNewProcessId } from "./commitments.js";
import { contractRefusal } from "./contractRefusal.js";
import { assertOrderFitsResolveCap, commitAndResolveGasOfOrder } from "./gasCeilings.js";
import { hexEqual, type Address, type Commitment, type FigaroAddresses, type Hex } from "./types.js";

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
 *  `docs/DESIGN_DECISIONS.md` § 41). */
export interface OrderFeeRecipients {
    designer?: Address;
    dao: Address;
    founder: Address;
}

/** The founder's address on each chain, as `deployments/<chainId>.expected.json`
 *  states it under `wallets.founder`; null where that file states none yet.
 *  No contract names the founder, so the address is part of this release:
 *  changing it is a new release, readable here. `sdk/tests/orderFee.test.ts`
 *  holds this table to those files. */
export const FOUNDER_BY_CHAIN: Readonly<Record<number, Address | null>> = {
    1: null,
    11155111: "0xB4592b12F02a46a8FD8529CE992f067403BDe3e9",
    560048: null,
    31337: "0x00000000000000000000000000000000000f0de5",
};

/** The founder's address on `chainId`. Throws where this release states
 *  none: no caller supplies it, and the fee is not sent without it. */
export function founderOf(chainId: number): Address {
    const founder = FOUNDER_BY_CHAIN[chainId];
    if (!founder) {
        throw new Error(`this release states no founder's address for chain ${chainId} (deployments/${chainId}.expected.json, wallets.founder), so the order fee cannot be paid: nothing was sent`);
    }
    return founder;
}

/** The two recipients read at the send: the designer from the list of keys,
 *  the DAO from the deployment record. The founder is `founderOf(chainId)`. */
export type OrderFeeReadRecipients = Omit<OrderFeeRecipients, "founder">;

export interface OrderFeeShare {
    role: OrderFeeRole;
    to: Address;
    value: bigint;
}

/**
 * The fee divided among its recipients. The designer and the DAO take their
 * percentage rounded down and the founder the rest. The designer's share is
 * paid to the DAO when there is no designer, and so is the share of each
 * role in `toDao`: as that role's share, at its own value and in its own
 * place, beside the DAO's own. The shares always add up to the fee; one of
 * zero wei is left out.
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
    const shares: OrderFeeShare[] = [];
    for (const role of ["designer", "dao", "founder"] as const) {
        const own = role === "dao" || toDao.includes(role) ? undefined : recipients[role];
        if (values[role] > 0n) shares.push({ role, to: own ?? recipients.dao, value: values[role] });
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

/** The call that commits the order, made last in the bundle: `commit` on
 *  the Core, or a contract that commits on the parties' signatures and reads
 *  no sender, such as the swap coordinator's `swapAndCommit`. */
export interface CommittingCall {
    target: Address;
    callData: Hex;
}

/** `FigaroCore.commit` of one fully signed commitment, as the bundle's last call. */
export function coreCommittingCall(core: Address, commitment: Commitment, buyerSig: Hex, sellerSig: Hex): CommittingCall {
    return { target: core, callData: encodeFunctionData({ abi: CORE_ABI, functionName: "commit", args: [commitment, buyerSig, sellerSig] }) };
}

/**
 * The calls of the bundle: one ETH transfer for each share, then the
 * committing call. Every call must succeed (`allowFailure` false), and the
 * transaction's value is the sum of the shares (`value`), which Multicall3
 * requires.
 */
export function orderFeeBundle(
    shares: readonly OrderFeeShare[],
    committing: CommittingCall,
): { calls: Call3Value[]; value: bigint } {
    const calls: Call3Value[] = shares.map((s) => ({ target: s.to, allowFailure: false, value: s.value, callData: "0x" }));
    calls.push({ target: committing.target, allowFailure: false, value: 0n, callData: committing.callData });
    return { calls, value: shares.reduce((sum, s) => sum + s.value, 0n) };
}

/** `orderFeeBundle` with `FigaroCore.commit` as the committing call. */
export function orderFeeCalls(
    core: Address,
    commitment: Commitment,
    buyerSig: Hex,
    sellerSig: Hex,
    shares: readonly OrderFeeShare[],
): { calls: Call3Value[]; value: bigint } {
    return orderFeeBundle(shares, coreCommittingCall(core, commitment, buyerSig, sellerSig));
}

// ── Reading it back ────────────────────────────────────────────────────────

/** A bundle's calls as an order fee's bundle lays them out (`orderFeeBundle`):
 *  every call before the last, then the last. */
export interface OrderFeeBundleCalls {
    /** Every call before the last, in the bundle's order and as it carries
     *  them. In an order fee's bundle each is an ETH transfer (`isEthTransfer`);
     *  the parse judges none of them. */
    transfers: readonly Call3Value[];
    /** The last call, where the bundle commits its order; null for a bundle
     *  with no call at all. */
    committing: Call3Value | null;
}

/**
 * The one parse of an order fee's bundle: the calldata of Multicall3's
 * `aggregate3Value`, split into the calls before the last and the last. Null
 * for calldata that does not decode as `aggregate3Value`.
 *
 * It reads the calldata alone and judges nothing: not the transaction's
 * target, not whether a call may fail, not what the calls are. Each reader
 * adds its own rule on top. `orderFeePaidIn` reads what a landed transaction
 * to Multicall3 paid; the signer's gate (`signer/gate.ts`) signs only a
 * bundle within one order's fee; a reader of the commit's signatures reads
 * each call's calldata whatever contract carried it.
 */
export function orderFeeBundleIn(input: Hex): OrderFeeBundleCalls | null {
    let calls: readonly Call3Value[];
    try {
        calls = decodeFunctionData({ abi: MULTICALL3_ABI, data: input }).args[0];
    } catch {
        return null;
    }
    return { transfers: calls.slice(0, -1), committing: calls.at(-1) ?? null };
}

/** Whether a call of a bundle is a plain ETH transfer: it carries no
 *  calldata, so it can only move its value to its target. */
export function isEthTransfer(call: Pick<Call3Value, "callData">): boolean {
    return call.callData === "0x";
}

/** The order fee one commit's transaction paid, read from the transaction
 *  itself: who sent it, the transfers and their sum, in wei. */
export interface OrderFeePaid {
    payer: Address;
    fee: bigint;
    transfers: { to: Address; value: bigint }[];
}

/** A fee the transaction's calldata does not settle, with the reason. */
export interface OrderFeeUnread {
    unread: string;
}

const A_TRANSFER_MAY_HAVE_FAILED = "its bundle allows a transfer to fail, and Multicall3 goes on past a call that fails when it is allowed to, so the transaction's calldata does not say whether that transfer was paid";

/**
 * The order fee a transaction paid beside its commit, or null when the
 * transaction is no order fee's bundle: one not sent to Multicall3, one that
 * does not decode as `aggregate3Value`, or one with a call before its last
 * that is no plain ETH transfer. A bundle with a transfer that is allowed to
 * fail is `unread`, with the reason: Multicall3 goes on past such a call
 * when it fails, so the calldata does not say whether that transfer was
 * paid, and nothing is stated in its place. The transfers leave no event, so this is
 * how an account reads the fee back: from the calldata of the transaction
 * that committed its order. The bundle names no role, so none is given: each
 * transfer is an address and an amount. A bundle that paid no fee, at a base
 * fee of zero, reads as a fee of zero.
 *
 * It states what the transaction carried, not whether that is the fee this
 * release would send: the signer's gate holds a bundle to the fee's rule
 * before it is signed (at most three transfers, none of nothing, no call
 * allowed to fail), and this reader holds a landed one to the count and the
 * amounts of none of them.
 */
export function orderFeePaidIn(
    tx: { from: Address; to?: Address | null; input: Hex },
    multicall3: Address = MULTICALL3_ADDRESS,
): OrderFeePaid | OrderFeeUnread | null {
    if (!tx.to || !hexEqual(tx.to, multicall3)) return null;
    const bundle = orderFeeBundleIn(tx.input);
    if (!bundle || bundle.committing === null) return null;
    const { transfers } = bundle;
    if (!transfers.every(isEthTransfer)) return null;
    if (transfers.some((c) => c.allowFailure)) return { unread: A_TRANSFER_MAY_HAVE_FAILED };
    return {
        payer: tx.from,
        fee: transfers.reduce((sum, c) => sum + c.value, 0n),
        transfers: transfers.map((c) => ({ to: c.target, value: c.value })),
    };
}

// ── Sending it ─────────────────────────────────────────────────────────────

export interface OrderFeeQuote {
    baseFeePerGas: bigint;
    fee: bigint;
    /** The shares the bundle pays; they add up to `fee`. */
    shares: OrderFeeShare[];
    /** The recipients whose account refused its share, in its own trial
     *  (`ORDER_FEE_RECIPIENT_GAS`) or when the bundle was simulated: their
     *  shares are paid to the DAO. */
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

/** The gas limit of a recipient's trial, a transfer of its share from the
 *  paying account: "takes its share" means within this. It is the limit of the
 *  whole transaction, so the 21,000 every transaction costs is inside it. The
 *  relay's `RECIPIENT_GAS` (`prover/sequencer/src/payment.rs`) is the same
 *  figure, so a recipient is paid alike on both paths; change them together. */
export const ORDER_FEE_RECIPIENT_GAS = 300_000n;

/** The reads and the simulations `planOrderFee` makes. */
export interface OrderFeePlanClient {
    call(args: { account: Address; to: Address; value: bigint; gas: bigint }): Promise<unknown>;
    getCode(args: { address: Address }): Promise<Hex | undefined>;
    getBlock(args: { blockTag: "latest" }): Promise<{ baseFeePerGas?: bigint | null }>;
    simulateContract(args: {
        account: Address;
        address: Address;
        abi: typeof MULTICALL3_ABI;
        functionName: "aggregate3Value";
        args: readonly [readonly Call3Value[]];
        value: bigint;
    }): Promise<{ result: readonly { success: boolean; returnData: Hex }[] }>;
}

/** Whether `share`'s account takes it from `account` within
 *  `ORDER_FEE_RECIPIENT_GAS`. Throws when the node could not run the trial:
 *  a failed read is no refusal. */
async function takesItsShare(client: OrderFeePlanClient, account: Address, { to, value }: OrderFeeShare): Promise<boolean> {
    try {
        await client.call({ account, to, value, gas: ORDER_FEE_RECIPIENT_GAS });
        return true;
    } catch (cause) {
        if (contractRefusal(cause) === null) throw cause;
        return false;
    }
}

/**
 * The bundle to send from `account`: the fee of an order that opens a process
 * (`root`) or joins one, divided among `recipients` and the founder this
 * release states for `chainId` (`founderOf`), then `committing`.
 *
 * Each recipient is asked for its own share first, in the trial the relay
 * makes: a transfer from `account` under a gas limit of
 * `ORDER_FEE_RECIPIENT_GAS`. Then the bundle is simulated with every transfer
 * allowed to fail. The share of a designer or a founder that refuses in
 * either goes to the DAO, reported in `refused`, and the rebuilt bundle is
 * simulated in turn, so the fee stays the same and a recipient that refuses
 * ETH never blocks the commit. When the DAO refuses in either, it throws. A committing call that would fail fails the simulation. Refuses a
 * chain where Multicall3 has no code at `multicall3`, and a DAO address that holds no code. The bundle returned
 * allows no call to fail.
 */
export async function planOrderFee(
    client: OrderFeePlanClient,
    account: Address,
    root: boolean,
    committing: CommittingCall,
    chainId: number,
    read: OrderFeeReadRecipients,
    multicall3: Address = MULTICALL3_ADDRESS,
): Promise<{ calls: Call3Value[]; value: bigint } & OrderFeeQuote> {
    const recipients: OrderFeeRecipients = { ...read, founder: founderOf(chainId) };
    const code = await client.getCode({ address: multicall3 });
    if (code === undefined || code === "0x") throw new Error(`Multicall3 has no code at ${multicall3} on this chain`);
    // The DAO's address must hold code (`docs/DESIGN_DECISIONS.md` § 62): a
    // record that names an empty address would send the DAO's share, and
    // every share transferred to it, to an account nobody may hold.
    const daoCode = await client.getCode({ address: recipients.dao });
    if (daoCode === undefined || daoCode === "0x") {
        throw new Error(`the DAO's address ${recipients.dao} holds no code on this chain, so the order fee cannot be paid: nothing was sent`);
    }

    const baseFeePerGas = await readBaseFee(client);
    const fee = orderFee(root, baseFeePerGas);

    let refused: Exclude<OrderFeeRole, "dao">[] = [];
    /** Counts the roles of `failed` shares among the refused; a share bound for the DAO stops the send. */
    const refuse = (failed: readonly OrderFeeShare[]) => {
        if (failed.some((s) => hexEqual(s.to, recipients.dao))) {
            throw new Error(`the DAO's address ${recipients.dao} refused its share of the order fee: nothing was sent`);
        }
        refused = [...refused, ...failed.map((s) => s.role as Exclude<OrderFeeRole, "dao">)];
    };
    const offered = orderFeeShares(fee, recipients);
    const taken = await Promise.all(offered.map((s) => takesItsShare(client, account, s)));
    refuse(offered.filter((_, i) => !taken[i]));

    // Every bundle is simulated before it is returned, one rebuilt for a refusal included.
    for (;;) {
        const shares = orderFeeShares(fee, recipients, refused);
        const trial = orderFeeBundle(shares, committing);
        const { result } = await client.simulateContract({
            account,
            address: multicall3,
            abi: MULTICALL3_ABI,
            functionName: "aggregate3Value",
            args: [trial.calls.map((c, i) => ({ ...c, allowFailure: i < shares.length }))],
            value: trial.value,
        });
        const failed = shares.filter((_, i) => result[i]?.success !== true);
        if (failed.length === 0) return { ...trial, baseFeePerGas, fee, shares, refused };
        refuse(failed);
    }
}

/**
 * Send `commit` with the order fee, in one transaction through Multicall3:
 * the bundle `planOrderFee` gives, whose transfers and commit land together
 * or not at all. When the DAO's transfer fails, or the commit would, nothing
 * is sent.
 *
 * No recipient is the caller's to name. The designer is whoever registered
 * `processDesignHash`, the process design the order's agreement names
 * (`agreement.provenance.processDesignHash`), read from the list of keys
 * while that registration's deposit stands; with no hash, no list of keys or
 * no such designer, its share goes to the DAO. The DAO is the deployment
 * record's `daoTreasury`, and the founder is this release's for the chain
 * (`founderOf`). Throws, sending nothing, when either is not stated or the
 * DAO's address holds no code.
 *
 * Refuses, as `commit` does, a sub-order that would push its process past
 * the resolve ceiling (`assertOrderFitsResolveCap`).
 */
export async function commitWithOrderFee(
    walletClient: WalletClient,
    publicClient: PublicClient,
    addresses: Pick<FigaroAddresses, "core" | "keyRegistry" | "daoTreasury">,
    commitment: Commitment,
    buyerSig: Hex,
    sellerSig: Hex,
    processDesignHash?: Hex,
    multicall3: Address = MULTICALL3_ADDRESS,
): Promise<{ hash: Hex } & OrderFeeQuote> {
    const account = walletClient.account;
    if (!account) throw new Error("the wallet client has no account to send the bundle from");
    const dao = addresses.daoTreasury;
    if (!dao) throw new Error("the deployment record names no DAO treasury, so the order fee cannot be paid: nothing was sent");
    await assertOrderFitsResolveCap(publicClient, addresses.core, commitment.processId);
    const designer = processDesignHash && addresses.keyRegistry
        ? await readProcessDesigner(publicClient as unknown as ProcessDesignerReader, addresses.keyRegistry, processDesignHash)
        : null;
    const { calls, value, baseFeePerGas, fee, shares, refused } = await planOrderFee(
        publicClient as unknown as OrderFeePlanClient,
        account.address,
        isNewProcessId(commitment.processId),
        coreCommittingCall(addresses.core, commitment, buyerSig, sellerSig),
        await publicClient.getChainId(),
        { designer: designer && !designer.depositWithdrawn ? designer.registeredBy : undefined, dao },
        multicall3,
    );
    const hash = await walletClient.writeContract({
        account,
        chain: walletClient.chain ?? null,
        address: multicall3,
        abi: MULTICALL3_ABI,
        functionName: "aggregate3Value",
        args: [calls],
        value,
    });
    return { hash, baseFeePerGas, fee, shares, refused };
}
