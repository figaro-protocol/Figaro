/**
 * The order fee: a third of an order's gas at the base fee, divided 60/30/10
 * among the designer, the DAO's Safe and the founder, and sent with `commit`
 * in one Multicall3 transaction (src/orderFee.ts).
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData, encodeFunctionData, type PublicClient, type WalletClient } from "viem";
import {
    FOUNDER_BY_CHAIN,
    MULTICALL3_ABI,
    MULTICALL3_ADDRESS,
    ORDER_FEE_SHARES,
    commitWithOrderFee,
    coreCommittingCall,
    founderOf,
    orderFee,
    orderFeeBundle,
    orderFeePaidIn,
    orderFeeBundleIn,
    isEthTransfer,
    orderFeeShares,
    planOrderFee,
    readBaseFee,
    readProcessDesigner,
    type Call3Value,
} from "../src/orderFee.js";
import { commitAndResolveGasOfOrder } from "../src/gasCeilings.js";
import { CORE_ABI } from "../src/abis.js";
import { PROCESS_DESIGN_KIND } from "../src/registries/abis.js";
import type { Address, Commitment, Hex } from "../src/types.js";
import { FEE_DAO as DAO, FEE_DESIGNER as DESIGNER, FEE_ORDER as ROOT, FEE_SIG as SIG, totalOf } from "./madeUpCommitment.js";
import { CHAIN_ID, ZERO_ADDRESS } from "./parties.js";

const GWEI = 10n ** 9n;
const CORE = `0x${"c0".repeat(20)}` as Address;
/** The local chain's, which this release states (`FOUNDER_BY_CHAIN`). */
const FOUNDER = founderOf(CHAIN_ID);
const KEYS = `0x${"4e".repeat(20)}` as Address;
const DESIGN = `0x${"de".repeat(32)}` as Hex;
const SENDER = `0x${"5e".repeat(20)}` as Address;
/** The three roles, each with its own recipient, and the bundle that pays
 *  them a fee of 1000 before the commit. */
const ALL = { designer: DESIGNER, dao: DAO, founder: FOUNDER };
const COMMIT = coreCommittingCall(CORE, ROOT, SIG, SIG);
const BUNDLE = orderFeeBundle(orderFeeShares(1000n, ALL), COMMIT);
/** What Multicall3's simulation answers for `calls` where those `fails` names fail. */
const simulated3 = (calls: readonly Call3Value[], fails: (to: Address) => boolean) =>
    ({ result: calls.map((c) => ({ success: !fails(c.target), returnData: "0x" as Hex })) });

/** What a node answers the trial of one share, a transfer to `to` under a gas
 *  limit: the account takes it, or needs `needs[to]` gas and runs out of a
 *  lower limit. */
const trialOf = (needs: Partial<Record<Address, bigint>> = {}) => vi.fn(async ({ to, gas }: { account: Address; to: Address; value: bigint; gas: bigint }) => {
    if (gas < (needs[to] ?? 0n)) throw Object.assign(new Error("The call failed."), { cause: { code: -32000, message: "out of gas" } });
    return { data: undefined };
});

describe("the order's gas and the fee", () => {
    it("is a third of commit and resolve, with the closing's fixed part on the order that opens the process", () => {
        // Worked by hand from the measured figures: 383,000 to commit, 30,000
        // to resolve each order, 73,000 once for each process.
        expect(commitAndResolveGasOfOrder(true)).toBe(486_000n);
        expect(commitAndResolveGasOfOrder(false)).toBe(413_000n);
        expect(orderFee(true, GWEI)).toBe(162_000n * GWEI);
        expect(orderFee(false, GWEI)).toBe(137_666_666_666_666n);
    });

    it("is zero at a base fee of zero, and refuses a negative one", () => {
        expect(orderFee(true, 0n)).toBe(0n);
        expect(() => orderFee(true, -1n)).toThrow(/negative/);
    });
});

describe("the shares", () => {
    it("are 60, 30 and 10 percent, and add up to the fee", () => {
        expect(ORDER_FEE_SHARES).toEqual({ designer: 60n, dao: 30n, founder: 10n });
        expect(orderFeeShares(1000n, ALL)).toEqual([
            { role: "designer", to: DESIGNER, value: 600n },
            { role: "dao", to: DAO, value: 300n },
            { role: "founder", to: FOUNDER, value: 100n },
        ]);
    });

    it("round the designer's and the DAO's down and give the founder the rest", () => {
        const shares = orderFeeShares(7n, ALL);
        expect(shares.map((s) => s.value)).toEqual([4n, 2n, 1n]);
    });

    it("pay the designer's share to the DAO when there is no designer, as its own share beside the DAO's, so the fee is the same", () => {
        expect(orderFeeShares(1000n, { dao: DAO, founder: FOUNDER })).toEqual([
            { role: "designer", to: DAO, value: 600n },
            { role: "dao", to: DAO, value: 300n },
            { role: "founder", to: FOUNDER, value: 100n },
        ]);
        expect(orderFeeShares(7n, { dao: DAO, founder: FOUNDER }).map((s) => [s.role, s.value])).toEqual([["designer", 4n], ["dao", 2n], ["founder", 1n]]);
    });

    it("pay the DAO the share of each role named to it, each at its own value and never added to another, and always add up to the fee", () => {
        expect(orderFeeShares(1000n, ALL, ["designer"])).toEqual([
            { role: "designer", to: DAO, value: 600n },
            { role: "dao", to: DAO, value: 300n },
            { role: "founder", to: FOUNDER, value: 100n },
        ]);
        expect(orderFeeShares(1000n, ALL, ["founder"])).toEqual([
            { role: "designer", to: DESIGNER, value: 600n },
            { role: "dao", to: DAO, value: 300n },
            { role: "founder", to: DAO, value: 100n },
        ]);
        expect(orderFeeShares(1000n, ALL, ["designer", "founder"]).map((s) => [s.role, s.to, s.value])).toEqual([["designer", DAO, 600n], ["dao", DAO, 300n], ["founder", DAO, 100n]]);
        // A share named to the DAO has the value it has when its recipient takes it.
        for (const fee of [1n, 7n, 101n, 137_666_666_666_666n]) {
            const values = (toDao: readonly ("designer" | "founder")[]) => orderFeeShares(fee, ALL, toDao).map((s) => [s.role, s.value]);
            expect(values(["designer", "founder"])).toEqual(values([]));
            expect(orderFeeShares(fee, { dao: DAO, founder: FOUNDER }).map((s) => [s.role, s.value])).toEqual(values([]));
        }
        for (const toDao of [[], ["designer"], ["founder"], ["designer", "founder"]] as const) {
            for (const fee of [1n, 2n, 3n, 7n, 99n, 101n, 162_000n * GWEI, 137_666_666_666_666n]) {
                expect(totalOf(orderFeeShares(fee, ALL, toDao)), `fee ${fee}, to the DAO ${toDao.join(",")}`).toBe(fee);
            }
        }
    });

    it("refuse a negative fee", () => {
        expect(() => orderFeeShares(-1n, ALL)).toThrow(/negative/);
    });

    it("leave out a share of zero wei", () => {
        expect(orderFeeShares(1n, ALL)).toEqual([
            { role: "founder", to: FOUNDER, value: 1n },
        ]);
        expect(orderFeeShares(0n, ALL)).toEqual([]);
    });
});

describe("the bundle", () => {
    it("pays each share by a transfer, then commits, and allows no call to fail", () => {
        const { calls, value } = BUNDLE;
        expect(value).toBe(1000n);
        expect(calls.map((c) => [c.target, c.value, c.callData, c.allowFailure])).toEqual([
            [DESIGNER, 600n, "0x", false],
            [DAO, 300n, "0x", false],
            [FOUNDER, 100n, "0x", false],
            [CORE, 0n, calls[3].callData, false],
        ]);
        const commit = decodeFunctionData({ abi: CORE_ABI, data: calls[3].callData });
        expect(commit.functionName).toBe("commit");
        const [c, buyerSig, sellerSig] = commit.args as readonly [Commitment, Hex, Hex];
        // Addresses come back checksummed: compared lowercase.
        expect({ ...c, buyer: c.buyer.toLowerCase(), seller: c.seller.toLowerCase(), token: c.token.toLowerCase() }).toEqual(ROOT);
        expect([buyerSig, sellerSig]).toEqual([SIG, SIG]);
    });

    it("with no share is the commit alone, at no value", () => {
        const { calls, value } = orderFeeBundle([], COMMIT);
        expect(value).toBe(0n);
        expect(calls.map((c) => c.target)).toEqual([CORE]);
    });

    it("hands the commit each signature in its own place", () => {
        const commit = decodeFunctionData({ abi: CORE_ABI, data: coreCommittingCall(CORE, ROOT, "0x01", "0x02").callData });
        expect(commit.args?.slice(1)).toEqual(["0x01", "0x02"]);
    });
});

describe("the designer of record", () => {
    it("is who registered the process design under its kind, and none when the key is not registered", async () => {
        const asked: unknown[] = [];
        const readContract = vi.fn(async (args: unknown) => { asked.push(args); return [DESIGNER, 1_700_000_000n, false] as const; });
        expect(await readProcessDesigner({ readContract }, CORE, DESIGN)).toEqual({
            registeredBy: DESIGNER, registeredAt: 1_700_000_000n, depositWithdrawn: false,
        });
        expect(asked[0]).toMatchObject({ functionName: "standing", args: [PROCESS_DESIGN_KIND, DESIGN] });
        const unregistered = vi.fn(async () => [ZERO_ADDRESS, 0n, false] as const);
        expect(await readProcessDesigner({ readContract: unregistered }, CORE, DESIGN)).toBeNull();
    });
});

describe("commitWithOrderFee", () => {
    /** A chain at `baseFeePerGas` whose simulation reports the transfers to
     *  `refusing` as failed, and a wallet that records what it sends. */
    function stubs(baseFeePerGas: bigint | null, refusing: Address[] = [], code: Hex = "0x6000", standing: readonly [Address, bigint, boolean] = [DESIGNER, 1n, false], chainId = CHAIN_ID) {
        const simulated: { calls: readonly Call3Value[]; value: bigint }[] = [];
        const sent: { address: Address; calls: readonly Call3Value[]; value: bigint }[] = [];
        const publicClient = {
            getBlock: vi.fn(async () => ({ gasLimit: 30_000_000n, baseFeePerGas })),
            getCode: vi.fn(async () => code),
            getChainId: vi.fn(async () => chainId),
            call: trialOf(),
            readContract: vi.fn(async () => standing),
            simulateContract: vi.fn(async (args: { args: readonly [readonly Call3Value[]]; value: bigint }) => {
                simulated.push({ calls: args.args[0], value: args.value });
                return simulated3(args.args[0], (to) => refusing.includes(to));
            }),
        } as unknown as PublicClient;
        const walletClient = {
            account: { address: SENDER, type: "json-rpc" },
            chain: null,
            writeContract: vi.fn(async (args: { address: Address; args: readonly [readonly Call3Value[]]; value: bigint }) => {
                sent.push({ address: args.address, calls: args.args[0], value: args.value });
                return `0x${"77".repeat(32)}` as Hex;
            }),
        } as unknown as WalletClient;
        return { publicClient, walletClient, simulated, sent };
    }
    const ADDRESSES = { core: CORE, keyRegistry: KEYS, daoTreasury: DAO };

    it("sends the transfers and the commit to Multicall3 in one transaction, worth the fee", async () => {
        const { publicClient, walletClient, sent } = stubs(GWEI);
        const out = await commitWithOrderFee(walletClient, publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN);
        expect(out.fee).toBe(162_000n * GWEI);
        expect(out.refused).toEqual([]);
        expect(sent).toHaveLength(1);
        expect(sent[0].address).toBe(MULTICALL3_ADDRESS);
        expect(sent[0].value).toBe(out.fee);
        expect(sent[0].calls.map((c) => [c.target, c.value, c.allowFailure])).toEqual([
            [DESIGNER, 97_200n * GWEI, false],
            [DAO, 48_600n * GWEI, false],
            [FOUNDER, 16_200n * GWEI, false],
            [CORE, 0n, false],
        ]);
        expect(MULTICALL3_ABI.find((i) => i.type === "function")?.name).toBe("aggregate3Value");
    });

    it("refuses a wallet client with no account, and reads and sends nothing", async () => {
        const { publicClient, walletClient, simulated, sent } = stubs(GWEI);
        const accountless = { ...walletClient, account: undefined } as unknown as WalletClient;
        await expect(commitWithOrderFee(accountless, publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN)).rejects.toThrow(/no account/);
        expect(simulated).toHaveLength(0);
        expect(sent).toHaveLength(0);
    });

    it("simulates first with each transfer allowed to fail and the commit not", async () => {
        const { publicClient, walletClient, simulated } = stubs(GWEI);
        await commitWithOrderFee(walletClient, publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN);
        expect(simulated[0].calls.map((c) => c.allowFailure)).toEqual([true, true, true, false]);
        expect(simulated[0].value).toBe(162_000n * GWEI);
    });

    // Whose transfer fails in the simulation, the role refused, and who is paid the designer's, the DAO's and the founder's share.
    it.each([
        ["sends the share of a designer whose transfer fails in the simulation to the DAO: the fee is the same", DESIGNER, "designer", [DAO, DAO, FOUNDER]],
        ["sends the founder's share to the DAO when the founder's transfer fails", FOUNDER, "founder", [DESIGNER, DAO, DAO]],
    ] as const)("%s", async (_name, failing, role, [designers, daos, founders]) => {
        const { publicClient, walletClient, sent } = stubs(GWEI, [failing]);
        const out = await commitWithOrderFee(walletClient, publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN);
        expect(out.refused).toEqual([role]);
        expect(sent[0].calls.map((c) => [c.target, c.value])).toEqual([
            [designers, 97_200n * GWEI],
            [daos, 48_600n * GWEI],
            [founders, 16_200n * GWEI],
            [CORE, 0n],
        ]);
        expect(sent[0].value).toBe(out.fee);
        expect(sent[0].calls.every((c) => !c.allowFailure)).toBe(true);
    });

    it("refuses, and sends nothing, a sub-order that would leave its process unresolvable", async () => {
        // The resolve cap reads the chain's gas limit and the Core's
        // `processes(id)` tuple, whose last word is the live order count.
        const { publicClient, walletClient, sent } = stubs(GWEI, [], "0x6000", [SENDER, 0n, false, 221n] as never);
        const sub: Commitment = { ...ROOT, processId: `0x${"aa".repeat(32)}` as Hex };
        await expect(commitWithOrderFee(walletClient, publicClient, ADDRESSES, sub, SIG, SIG, DESIGN))
            .rejects.toThrow(/permanently unresolvable/);
        expect(sent).toEqual([]);
    });

    it("charges a sub-order the fee of an order that opens no process", async () => {
        const { publicClient, walletClient, sent } = stubs(GWEI, [], "0x6000", [SENDER, 0n, false, 1n] as never);
        const sub: Commitment = { ...ROOT, processId: `0x${"aa".repeat(32)}` as Hex };
        const out = await commitWithOrderFee(walletClient, publicClient, ADDRESSES, sub, SIG, SIG);
        expect(out.fee).toBe(orderFee(false, GWEI));
        expect(sent[0].value).toBe(out.fee);
    });

    it("sends nothing when the DAO's transfer fails", async () => {
        const { publicClient, walletClient, sent } = stubs(GWEI, [DAO]);
        await expect(commitWithOrderFee(walletClient, publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN))
            .rejects.toThrow(/refused its share of the order fee: nothing was sent/);
        expect(sent).toEqual([]);
    });

    it("refuses a chain whose latest block has no base fee, or with no Multicall3, and sends nothing", async () => {
        const noBaseFee = stubs(null);
        await expect(commitWithOrderFee(noBaseFee.walletClient, noBaseFee.publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN))
            .rejects.toThrow(/no base fee/);
        expect(noBaseFee.sent).toEqual([]);
        const noMulticall = stubs(GWEI, [], "0x");
        await expect(commitWithOrderFee(noMulticall.walletClient, noMulticall.publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN))
            .rejects.toThrow(/Multicall3 has no code/);
        expect(noMulticall.sent).toEqual([]);
        // viem answers `undefined`, not "0x", for an address with no code.
        const noCode = stubs(GWEI);
        noCode.publicClient.getCode = vi.fn(async () => undefined) as never;
        await expect(commitWithOrderFee(noCode.walletClient, noCode.publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN))
            .rejects.toThrow(/Multicall3 has no code/);
        expect(noCode.sent).toEqual([]);
    });

    it.each([["0x" as Hex], [undefined]])("sends nothing when the DAO's address holds no code (the chain answers %s)", async (answer) => {
        const { publicClient, walletClient, sent, simulated } = stubs(GWEI);
        publicClient.getCode = vi.fn(async ({ address }: { address: Address }) => (address === DAO ? answer : "0x6000")) as never;
        await expect(commitWithOrderFee(walletClient, publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN))
            .rejects.toThrow(new RegExp(`the DAO's address ${DAO} holds no code on this chain.*nothing was sent`));
        expect(simulated).toEqual([]);
        expect(sent).toEqual([]);
    });

    it("takes no recipient from its caller: the designer from the list of keys, the DAO from the record, the founder from this release", async () => {
        const { publicClient, walletClient, sent } = stubs(GWEI);
        await commitWithOrderFee(walletClient, publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN);
        expect((publicClient.readContract as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ address: KEYS, functionName: "standing", args: [PROCESS_DESIGN_KIND, DESIGN] });
        expect(sent[0].calls.map((c) => c.target)).toEqual([DESIGNER, DAO, FOUNDER, CORE]);
    });

    it("sends the designer's share to the DAO when the order names no design, nobody registered it, or its deposit was withdrawn: the fee is the same", async () => {
        const toDao = [[DAO, 97_200n * GWEI], [DAO, 48_600n * GWEI], [FOUNDER, 16_200n * GWEI], [CORE, 0n]];
        const unnamed = stubs(GWEI);
        const out = await commitWithOrderFee(unnamed.walletClient, unnamed.publicClient, ADDRESSES, ROOT, SIG, SIG);
        expect(out.fee).toBe(162_000n * GWEI);
        expect(unnamed.sent[0].calls.map((c) => [c.target, c.value])).toEqual(toDao);
        const unregistered = stubs(GWEI, [], "0x6000", [ZERO_ADDRESS, 0n, false]);
        await commitWithOrderFee(unregistered.walletClient, unregistered.publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN);
        expect(unregistered.sent[0].calls.map((c) => [c.target, c.value])).toEqual(toDao);
        const withdrawn = stubs(GWEI, [], "0x6000", [DESIGNER, 1n, true]);
        await commitWithOrderFee(withdrawn.walletClient, withdrawn.publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN);
        expect(withdrawn.sent[0].calls.map((c) => [c.target, c.value])).toEqual(toDao);
    });

    it("sends nothing where the record names no DAO, or this release states no founder for the chain", async () => {
        const noDao = stubs(GWEI);
        await expect(commitWithOrderFee(noDao.walletClient, noDao.publicClient, { core: CORE, keyRegistry: KEYS }, ROOT, SIG, SIG, DESIGN))
            .rejects.toThrow(/names no DAO treasury/);
        expect(noDao.sent).toEqual([]);
        const noFounder = stubs(GWEI, [], "0x6000", [DESIGNER, 1n, false], 1);
        await expect(commitWithOrderFee(noFounder.walletClient, noFounder.publicClient, ADDRESSES, ROOT, SIG, SIG, DESIGN))
            .rejects.toThrow(/states no founder's address for chain 1/);
        expect(noFounder.sent).toEqual([]);
    });

    it("reads the base fee of the latest block", async () => {
        await expect(readBaseFee({ getBlock: async () => ({ baseFeePerGas: 5n }) })).resolves.toBe(5n);
    });

    it("reads a base fee of zero as zero, and refuses a block that states none", async () => {
        await expect(readBaseFee({ getBlock: async () => ({ baseFeePerGas: 0n }) })).resolves.toBe(0n);
        await expect(readBaseFee({ getBlock: async () => ({}) })).rejects.toThrow(/no base fee/);
    });
});

describe("planOrderFee", () => {
    const COORDINATOR = `0x${"c5".repeat(20)}` as Address;
    const SWAP_AND_COMMIT = { target: COORDINATOR, callData: "0x12345678" as Hex };
    function client(refusing: Address[] = []) {
        const simulations: { account: Address; calls: readonly Call3Value[] }[] = [];
        return {
            simulations,
            getCode: vi.fn(async () => "0x6000" as Hex),
            getBlock: vi.fn(async () => ({ baseFeePerGas: GWEI })),
            call: trialOf(),
            simulateContract: vi.fn(async (args: { account: Address; args: readonly [readonly Call3Value[]] }) => {
                simulations.push({ account: args.account, calls: args.args[0] });
                return simulated3(args.args[0], (to) => refusing.includes(to));
            }),
        };
    }

    it("puts the fee before any committing call, such as the swap coordinator's, simulated from the sender", async () => {
        const c = client();
        const plan = await planOrderFee(c, SENDER, false, SWAP_AND_COMMIT, CHAIN_ID, { designer: DESIGNER, dao: DAO });
        expect(plan.fee).toBe(orderFee(false, GWEI));
        expect(plan.value).toBe(plan.fee);
        expect(plan.calls.at(-1)).toEqual({ target: COORDINATOR, allowFailure: false, value: 0n, callData: "0x12345678" });
        expect(plan.calls.every((call) => call.allowFailure === false)).toBe(true);
        expect(c.simulations[0].account).toBe(SENDER);
        expect(plan.calls).toEqual(orderFeeBundle(plan.shares, SWAP_AND_COMMIT).calls);
    });

    it("pays a refusing founder's share to the DAO, and throws when the DAO refuses", async () => {
        const plan = await planOrderFee(client([FOUNDER]), SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, { designer: DESIGNER, dao: DAO });
        expect(plan.refused).toEqual(["founder"]);
        expect(plan.shares.map((sh) => [sh.role, sh.to])).toEqual([["designer", DESIGNER], ["dao", DAO], ["founder", DAO]]);
        expect(plan.value).toBe(plan.fee);
        await expect(planOrderFee(client([DAO]), SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, { dao: DAO })).rejects.toThrow(/DAO's address/);
    });

    it("simulates the bundle it rebuilt, and refuses one a transfer still fails in", async () => {
        /** A simulation in which the transfers to `to` fail. */
        const failing = (to: Address) => async (args: { args: readonly [readonly Call3Value[]] }) =>
            simulated3(args.args[0], (target) => target === to);
        const recipients = { designer: DESIGNER, dao: DAO };
        const c = client();
        c.simulateContract.mockImplementationOnce(failing(FOUNDER)).mockImplementationOnce(failing(DAO));
        await expect(planOrderFee(c, SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, recipients)).rejects.toThrow(/DAO's address .* nothing was sent/);
        // A second recipient that fails only in the rebuilt bundle goes to the DAO as the first did.
        const d = client();
        d.simulateContract.mockImplementationOnce(failing(FOUNDER)).mockImplementationOnce(failing(DESIGNER));
        const plan = await planOrderFee(d, SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, recipients);
        expect(plan.refused).toEqual(["founder", "designer"]);
        expect(plan.shares.map((sh) => sh.to)).toEqual([DAO, DAO, DAO]);
        expect(d.simulateContract).toHaveBeenCalledTimes(3);
    });

    it("asks each recipient for its own share from the sender, in a trial of 300,000 gas, as the relay does", async () => {
        const c = client();
        await planOrderFee(c, SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, { designer: DESIGNER, dao: DAO });
        expect(c.call.mock.calls.map(([asked]) => asked)).toEqual(
            orderFeeShares(162_000n * GWEI, ALL).map(({ to, value }) => ({ account: SENDER, to, value, gas: 300_000n })));
        // The relay's own figure, read from its source, is the same one.
        const relay = readFileSync(fileURLToPath(new URL("../../prover/sequencer/src/payment.rs", import.meta.url)), "utf8");
        expect(/^const RECIPIENT_GAS: u64 = ([\d_]+);$/m.exec(relay)?.[1].replaceAll("_", "")).toBe("300000");
    });

    it.each([
        ["designer", DESIGNER, [DAO, DAO, FOUNDER]],
        ["founder", FOUNDER, [DESIGNER, DAO, DAO]],
    ] as const)("pays the DAO the share of a %s whose account needs more than the trial's gas, though the whole bundle would pay it", async (role, costly, paid) => {
        const c = { ...client(), call: trialOf({ [costly]: 300_001n }) };
        const plan = await planOrderFee(c, SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, { designer: DESIGNER, dao: DAO });
        expect(plan.refused).toEqual([role]);
        expect(plan.shares.map((sh) => sh.to)).toEqual(paid);
        expect(plan.value).toBe(plan.fee);
    });

    it("pays a recipient that needs exactly the trial's gas, and plans nothing when the DAO needs more", async () => {
        const plan = (needs: Partial<Record<Address, bigint>>) =>
            planOrderFee({ ...client(), call: trialOf(needs) }, SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, { designer: DESIGNER, dao: DAO });
        expect((await plan({ [DESIGNER]: 300_000n })).refused).toEqual([]);
        await expect(plan({ [DAO]: 300_001n })).rejects.toThrow(/DAO's address .* refused its share of the order fee: nothing was sent/);
    });

    it("throws a trial the node could not make, and never reads it as a refusal", async () => {
        const c = { ...client(), call: vi.fn(async () => { throw new Error("fetch failed"); }) };
        await expect(planOrderFee(c, SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, { designer: DESIGNER, dao: DAO })).rejects.toThrow(/fetch failed/);
    });

    it("reads a transfer the simulation gives no result for as refused, never as paid", async () => {
        const none = client();
        none.simulateContract = vi.fn(async () => ({ result: [] }));
        await expect(planOrderFee(none, SENDER, true, SWAP_AND_COMMIT, CHAIN_ID, { dao: DAO })).rejects.toThrow(/DAO's address/);
    });
});

describe("the founder's address", () => {
    it("is the one each chain's expectations file states, for every such file", () => {
        const dir = fileURLToPath(new URL("../../deployments/", import.meta.url));
        const stated: Record<number, string | null> = {};
        for (const name of readdirSync(dir)) {
            const m = /^(\d+)\.expected\.json$/.exec(name);
            if (m) stated[Number(m[1])] = JSON.parse(readFileSync(dir + name, "utf8")).wallets.founder ?? null;
        }
        expect(Object.keys(stated).length).toBeGreaterThan(0);
        expect(FOUNDER_BY_CHAIN).toEqual(stated);
    });

    it("is refused where none is stated", () => {
        expect(founderOf(CHAIN_ID)).toBe(FOUNDER_BY_CHAIN[CHAIN_ID]);
        expect(() => founderOf(1)).toThrow(/states no founder's address for chain 1/);
        expect(() => founderOf(424242)).toThrow(/chain 424242/);
    });
});

/** The calldata of a bundle of `c` sent to Multicall3. */
const input = (c: readonly Call3Value[]) => encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3Value", args: [c] });

describe("orderFeePaidIn: the fee read back from the commit's transaction", () => {
    const { calls } = BUNDLE;
    /** The fee a bundle sent to Multicall3 paid, which the test expects to be read. */
    const read = (c: readonly Call3Value[]) => {
        const paid = orderFeePaidIn({ from: SENDER, to: MULTICALL3_ADDRESS, input: input(c) });
        if (paid === null || "unread" in paid) throw new Error(`no fee was read: ${JSON.stringify(paid)}`);
        return paid;
    };

    it("gives the sender, each transfer and their sum, and names no role", () => {
        const paid = read(calls);
        expect(paid.payer).toBe(SENDER);
        expect(paid.fee).toBe(1000n);
        // The calldata carries no case: the addresses come back checksummed.
        expect(paid.transfers.map((t) => [t.to.toLowerCase(), t.value])).toEqual([[DESIGNER, 600n], [DAO, 300n], [FOUNDER, 100n]]);
    });

    it("reads a bundle that paid nothing as a fee of zero", () => {
        expect(orderFeePaidIn({ from: SENDER, to: MULTICALL3_ADDRESS.toLowerCase() as Address, input: input(calls.slice(-1)) }))
            .toEqual({ payer: SENDER, fee: 0n, transfers: [] });
    });

    it("is null for a commit sent to the Core itself, calldata that is no bundle, an empty bundle, and a bundle with a call before its last that is no transfer", () => {
        const commit = calls.at(-1)!;
        expect(orderFeePaidIn({ from: SENDER, to: CORE, input: commit.callData })).toBeNull();
        expect(orderFeePaidIn({ from: SENDER, to: null, input: input(calls) })).toBeNull();
        expect(orderFeePaidIn({ from: SENDER, to: MULTICALL3_ADDRESS, input: commit.callData })).toBeNull();
        expect(orderFeePaidIn({ from: SENDER, to: MULTICALL3_ADDRESS, input: input([]) })).toBeNull();
        expect(orderFeePaidIn({ from: SENDER, to: MULTICALL3_ADDRESS, input: input([commit, commit]) })).toBeNull();
    });

    it("reads a bundle sent to another address than Multicall3 as no fee, whatever it carries", () => {
        expect(orderFeePaidIn({ from: SENDER, to: CORE, input: input(calls) })).toBeNull();
        expect(orderFeeBundleIn(input(calls))).not.toBeNull();
    });

    // What a landed transaction carried is read as it is: the count and the
    // amounts of the fee's rule are the signer's gate's, before a bundle is
    // signed (`signerGateOrderFee.test.ts` refuses each of these two).
    it("reads what a landed bundle carried, held to neither the gate's count nor its amounts: a transfer of nothing, a fourth transfer", () => {
        const commit = calls.at(-1)!;
        const nothing = calls.map((c, i) => (i === 0 ? { ...c, value: 0n } : c));
        expect(read(nothing).transfers.map((t) => t.value)).toEqual([0n, 300n, 100n]);
        const four = [{ target: SENDER, allowFailure: false, value: 1n, callData: "0x" as Hex }, ...calls];
        const paid = read(four);
        expect([paid.fee, paid.transfers.length]).toEqual([1001n, 4]);
        // Two transfers to one address, a share paid to the DAO beside the DAO's own, stay two.
        const toDao = orderFeeBundle(orderFeeShares(1000n, { dao: DAO, founder: FOUNDER }), COMMIT).calls;
        expect(read(toDao).transfers.map((t) => [t.to.toLowerCase(), t.value])).toEqual([[DAO, 600n], [DAO, 300n], [FOUNDER, 100n]]);
        expect(commit.callData).not.toBe("0x");
    });

    // Multicall3 goes on past a call that fails when the call is allowed to:
    // the transaction lands, the commit with it, and the transfer was not paid.
    it("states no fee for a bundle with a transfer allowed to fail: it is unread, with the reason, whichever transfer it is", () => {
        for (const at of [0, 1, 2]) {
            const mayFail = calls.map((c, i) => (i === at ? { ...c, allowFailure: true } : c));
            const paid = orderFeePaidIn({ from: SENDER, to: MULTICALL3_ADDRESS, input: input(mayFail) });
            expect(paid, `transfer ${at}`).toEqual({ unread: expect.stringContaining("allows a transfer to fail") });
        }
        // The committing call's own flag is no transfer's: the reader is given
        // the transaction that committed the order, so that call succeeded.
        const commitMayFail = calls.map((c, i) => (i === calls.length - 1 ? { ...c, allowFailure: true } : c));
        expect(read(commitMayFail).fee).toBe(1000n);
    });
});

describe("orderFeeBundleIn: the one parse of the bundle's calldata", () => {
    const { calls } = BUNDLE;
    const lower = (c: Call3Value) => ({ ...c, target: c.target.toLowerCase() });

    it("splits the calls before the last from the last, in order and as carried", () => {
        const bundle = orderFeeBundleIn(input(calls))!;
        expect(bundle.transfers.map(lower)).toEqual(calls.slice(0, -1).map(lower));
        expect(lower(bundle.committing!)).toEqual(lower(calls.at(-1)!));
        expect(bundle.transfers.every(isEthTransfer)).toBe(true);
        expect(isEthTransfer(bundle.committing!)).toBe(false);
    });

    it("reads a bundle of the committing call alone, and an empty one as having none", () => {
        expect(orderFeeBundleIn(input(calls.slice(-1)))).toMatchObject({ transfers: [], committing: { callData: calls.at(-1)!.callData } });
        expect(orderFeeBundleIn(input([]))).toEqual({ transfers: [], committing: null });
    });

    it("is null for calldata that is no aggregate3Value: a commit, a selector with no arguments, nothing", () => {
        expect(orderFeeBundleIn(calls.at(-1)!.callData)).toBeNull();
        expect(orderFeeBundleIn(`${input(calls).slice(0, 10)}00` as Hex)).toBeNull();
        expect(orderFeeBundleIn("0x")).toBeNull();
    });

    it("judges nothing: a call with calldata before the last, a call that may fail and a last call with value are carried as they are", () => {
        const commit = calls.at(-1)!;
        const odd = [{ ...commit, allowFailure: true }, { ...calls[0]!, value: 0n }, { ...commit, value: 5n }];
        const bundle = orderFeeBundleIn(input(odd))!;
        expect(bundle.transfers.map(isEthTransfer)).toEqual([false, true]);
        expect(bundle.transfers[0]!.allowFailure).toBe(true);
        expect(bundle.committing!.value).toBe(5n);
    });
});
