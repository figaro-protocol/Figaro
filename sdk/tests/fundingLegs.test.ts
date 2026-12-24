/**
 * readFundingLegs — the swap legs one commit transaction carries, decided from
 * the receipt's ERC-20 Transfer topology. The receipts in
 * `fixtures/funding-leg-receipts.json` are generated (`fundingLegReceipts.ts`):
 * the logs a plain `commit` and two `swapAndCommit` transactions leave, in the
 * order today's `WitnessSwapAndCommitCoordinator._fund` and `FigaroCore.commit`
 * emit them, each encoded with the SDK's production ABIs. They are the SDK's
 * own encoding, never a capture from a chain: the first test below fails
 * when the committed file differs from the generator, and
 * `HARVEST_FUNDING_LEG_RECEIPTS=1` rewrites it. The reader against receipts a
 * chain produced is held by `integration.test.ts` ("readFundingLegs reads a
 * plain commit's real receipt"), which needs a chain.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { encodeAbiParameters, encodeEventTopics, type Log } from "viem";
import { discoverCommitFundingLegs, readCommitFundingLegs, readFundingLegs, type FundingLegClient, type ReceiptLogInput } from "../src/derive/fundingLegs.js";
import { projectValueFlow } from "../src/derive/composition.js";
import { projectResolutionGraph } from "../src/derive/graphs.js";
import { parseOrderCommittedLogs } from "../src/events.js";
import { ERC20_ABI } from "../src/abis.js";
import type { Address, Hex } from "../src/types.js";
import { buildFundingLegReceipts } from "./fundingLegReceipts.js";
import { writeHarvestedFixture } from "./harvest.js";
import { BUYER, CORE, OTHER, SELLER } from "./parties.js";

const FIXTURE_PATH = path.resolve(__dirname, "fixtures/funding-leg-receipts.json");
const GENERATED = `${JSON.stringify(buildFundingLegReceipts(), null, 4)}\n`;

describe("fixtures/funding-leg-receipts.json — the generator's output", () => {
    it("the committed fixture is what the generator encodes from today's ABIs", () => {
        if (process.env.HARVEST_FUNDING_LEG_RECEIPTS === "1") writeHarvestedFixture(FIXTURE_PATH, GENERATED);
        expect(existsSync(FIXTURE_PATH), "fixture missing — harvest with HARVEST_FUNDING_LEG_RECEIPTS=1").toBe(true);
        expect(readFileSync(FIXTURE_PATH, "utf8")).toBe(GENERATED);
    });
});

interface FixtureReceipt {
    transactionHash: Hex;
    blockNumber: number;
    logs: ReceiptLogInput[];
}
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as { coordinator: Address; venue: Address; receipts: Record<string, FixtureReceipt> };
const COORDINATOR = fixture.coordinator;

function commitOf(receipt: FixtureReceipt) {
    const [committed] = parseOrderCommittedLogs(receipt.logs as unknown as Log[]);
    expect(committed, "the receipt carries its OrderCommitted").toBeTruthy();
    expect(committed.transactionHash).toBe(receipt.transactionHash);
    return committed;
}

const lower = (a: string) => a.toLowerCase();

describe("readFundingLegs — the generated receipts", () => {
    it("a plain commit carries no leg", () => {
        const receipt = fixture.receipts.plainCommit;
        expect(readFundingLegs(receipt.logs, commitOf(receipt), COORDINATOR)).toEqual([]);
    });

    it("the buyer's funding leg: its token out, the denomination in, the venue the coordinator paid", () => {
        const receipt = fixture.receipts.buyerFunded;
        const commit = commitOf(receipt);
        const legs = readFundingLegs(receipt.logs, commit, COORDINATOR);
        expect(legs).toHaveLength(1);
        const [leg] = legs;
        expect(lower(leg.venue)).toBe(lower(fixture.venue));
        expect(leg.blockNumber).toBe(receipt.blockNumber);
        expect(leg.transactionHash).toBe(receipt.transactionHash);
        expect(lower(leg.payload.party)).toBe(lower(commit.buyer));
        expect(lower(leg.payload.tokenOut)).toBe(lower(commit.token));
        expect(lower(leg.payload.tokenIn)).not.toBe(lower(commit.token));
        // The output covers the buyer's bond: twice the payment.
        expect(leg.payload.amountOut).toBe(commit.payment * 2n);
        expect(leg.payload.amountIn).toBe(2_000000000000000000n);
    });

    it("the seller's funding leg: the party is the seller, the output covers 2× the cumulative value", () => {
        const receipt = fixture.receipts.sellerFunded;
        const commit = commitOf(receipt);
        const legs = readFundingLegs(receipt.logs, commit, COORDINATOR);
        expect(legs).toHaveLength(1);
        const [leg] = legs;
        expect(lower(leg.venue)).toBe(lower(fixture.venue));
        expect(lower(leg.payload.party)).toBe(lower(commit.seller));
        expect(lower(leg.payload.tokenOut)).toBe(lower(commit.token));
        expect(leg.payload.amountOut).toBe(commit.runningTotal * 2n);
        // Three input pulled, one returned unspent: two spent.
        expect(leg.payload.amountIn).toBe(2_000000000000000000n);
    });

    it("the legs feed projectValueFlow as an edge between two denominations", () => {
        const receipt = fixture.receipts.sellerFunded;
        const commit = commitOf(receipt);
        const legs = readFundingLegs(receipt.logs, commit, COORDINATOR);
        const graph = projectValueFlow(
            projectResolutionGraph({ orderCommitted: [commit], orderResolved: [], processResolved: [] }),
            legs,
        );
        const edge = graph.edges.find((e) => e.basis === "composition-derived");
        expect(edge).toMatchObject({
            basis: "composition-derived",
            venue: legs[0].venue,
            tokenIn: legs[0].payload.tokenIn,
            tokenOut: legs[0].payload.tokenOut,
            legCount: 1,
            volumeIn: legs[0].payload.amountIn,
            volumeOut: legs[0].payload.amountOut,
        });
        expect(graph.nodes.map((n) => lower(n.token)).sort()).toEqual(
            [lower(legs[0].payload.tokenIn), lower(legs[0].payload.tokenOut)].sort(),
        );
    });

    it("a coordinator this reader is not told about yields no leg", () => {
        const receipt = fixture.receipts.buyerFunded;
        const other = OTHER;
        expect(readFundingLegs(receipt.logs, commitOf(receipt), other)).toEqual([]);
    });
});

// ── Topologies the devnet fixtures do not carry, in the same log shape ──────

const HUB = "0x00000000000000000000000000000000000000d1" as Address;
const VENUE = "0x00000000000000000000000000000000000000e1" as Address;
const DENOM = "0x0000000000000000000000000000000000000a01" as Address;
const IN_A = "0x0000000000000000000000000000000000000a02" as Address;
const IN_B = "0x0000000000000000000000000000000000000a03" as Address;
const TX = ("0x" + "77".repeat(32)) as Hex;

function transfer(token: Address, from: Address, to: Address, value: bigint): ReceiptLogInput {
    return {
        address: token,
        topics: encodeEventTopics({ abi: ERC20_ABI, eventName: "Transfer", args: { from, to } }) as Hex[],
        data: encodeAbiParameters([{ type: "uint256" }], [value]),
        blockNumber: 9n,
        transactionHash: TX,
    };
}

/** One funded party's transfers, in the coordinator's order: pull, hand to
 *  the venue, venue output, forward, unspent input returned, bond pull. */
function fundedLeg(party: Address, tokenIn: Address, pulled: bigint, spent: bigint, out: bigint, bond: bigint) {
    const logs = [
        transfer(tokenIn, party, HUB, pulled),
        transfer(tokenIn, HUB, VENUE, spent),
        transfer(DENOM, VENUE, HUB, out),
        transfer(DENOM, HUB, party, out),
    ];
    if (pulled > spent) logs.push(transfer(tokenIn, HUB, party, pulled - spent));
    return { logs, bondPull: transfer(DENOM, party, CORE, bond) };
}

describe("readFundingLegs — both parties, and an unspent input", () => {
    const commitment = { buyer: BUYER, seller: SELLER, token: DENOM };

    it("both parties funded: one leg each, in the order they ran, net of the unspent input", () => {
        const buyer = fundedLeg(BUYER, IN_A, 120n, 100n, 200n, 200n);
        const seller = fundedLeg(SELLER, IN_B, 50n, 50n, 400n, 400n);
        const legs = readFundingLegs(
            [...buyer.logs, ...seller.logs, buyer.bondPull, seller.bondPull],
            commitment,
            HUB,
        );
        expect(legs.map((l) => l.payload)).toEqual([
            { party: BUYER, tokenIn: IN_A, tokenOut: DENOM, amountIn: 100n, amountOut: 200n },
            { party: SELLER, tokenIn: IN_B, tokenOut: DENOM, amountIn: 50n, amountOut: 400n },
        ]);
        expect(legs.every((l) => l.venue === VENUE && l.blockNumber === 9 && l.transactionHash === TX)).toBe(true);
    });

    it("the denomination moving into the coordinator is no input", () => {
        const logs = [transfer(DENOM, BUYER, HUB, 10n), transfer(DENOM, HUB, BUYER, 10n)];
        expect(readFundingLegs(logs, commitment, HUB)).toEqual([]);
    });

    it("a stranger's transfer into the coordinator is no input", () => {
        const stranger = "0x0000000000000000000000000000000000000999" as Address;
        const { logs } = fundedLeg(stranger, IN_A, 10n, 10n, 20n, 20n);
        expect(readFundingLegs(logs, commitment, HUB)).toEqual([]);
    });
});

describe("readCommitFundingLegs — every commit's receipt, read once", () => {
    const { plainCommit, buyerFunded, sellerFunded } = fixture.receipts;
    const all = [plainCommit, buyerFunded, sellerFunded];
    const orders = all.map(commitOf);
    /** A node answering each receipt by its hash, counting the reads. */
    const node = (receipts: FixtureReceipt[], reads: string[]) => ({
        getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
            reads.push(hash);
            const hit = receipts.find((r) => r.transactionHash.toLowerCase() === hash.toLowerCase());
            if (!hit) throw new Error("receipt not found");
            return hit;
        },
    });

    it("yields each funded commit's leg, in commit order, and none for the plain one", async () => {
        const reads: string[] = [];
        const { legs, unreadReceipts } = await readCommitFundingLegs({ client: node(all, reads), orderCommitted: orders, coordinator: COORDINATOR });
        expect(unreadReceipts).toBe(0);
        expect(legs.map((l) => [lower(l.payload.party), l.transactionHash])).toEqual([
            [lower(orders[1]!.buyer), buyerFunded.transactionHash],
            [lower(orders[2]!.seller), sellerFunded.transactionHash],
        ]);
        expect(reads).toHaveLength(3);
    });

    it("reads a transaction's receipt once for its two orders and keeps one leg per party and input token", async () => {
        const reads: string[] = [];
        const twice = [orders[1]!, { ...orders[1]! }];
        const { legs } = await readCommitFundingLegs({ client: node(all, reads), orderCommitted: twice, coordinator: COORDINATOR });
        expect(legs).toHaveLength(1);
        expect(reads).toHaveLength(1);
    });

    it("counts an unreadable receipt, yields nothing for it, and reads it again on the next pass; a cached one is not read again", async () => {
        const reads: string[] = [];
        const cache = new Map();
        const first = await readCommitFundingLegs({ client: node([plainCommit, buyerFunded], reads), orderCommitted: orders, coordinator: COORDINATOR, cache });
        expect(first.unreadReceipts).toBe(1);
        expect(first.legs.map((l) => l.transactionHash)).toEqual([buyerFunded.transactionHash]);
        const second = await readCommitFundingLegs({ client: node(all, reads), orderCommitted: orders, coordinator: COORDINATOR, cache });
        expect(second.unreadReceipts).toBe(0);
        expect(second.legs).toHaveLength(2);
        expect(reads.filter((h) => h === sellerFunded.transactionHash)).toHaveLength(2);
        expect(reads.filter((h) => h === buyerFunded.transactionHash)).toHaveLength(1);
    });

    it("reads nothing with no coordinator", async () => {
        const reads: string[] = [];
        expect(await readCommitFundingLegs({ client: node(all, reads), orderCommitted: orders, coordinator: undefined }))
            .toEqual({ legs: [], unreadReceipts: 0 });
        expect(reads).toHaveLength(0);
    });
});

// ── The edges of each check ─────────────────────────────────────────────────

describe("readFundingLegs — the edges of each check", () => {
    const commitment = { buyer: BUYER, seller: SELLER, token: DENOM };
    const LOW = "0x0000000000000000000000000000000000000001" as Address;
    const HIGH = "0xffffffffffffffffffffffffffffffffffffffff" as Address;
    const ZERO = "0x0000000000000000000000000000000000000000" as Address;
    const LOW_TOKEN = "0x0000000000000000000000000000000000000900" as Address;
    const HIGH_TOKEN = "0x0000000000000000000000000000000000000a05" as Address;
    const PAYLOAD = { party: BUYER, tokenIn: IN_A, tokenOut: DENOM, amountIn: 100n, amountOut: 200n };
    /** The buyer's funded leg, with `extra` put before its log `at`: 0 the
     *  pull, 1 the handoff to the venue, 2 the venue's output, 3 the forward,
     *  4 the unspent input's return, 5 the end. */
    const withExtra = (at: number, ...extra: ReceiptLogInput[]) => {
        const { logs } = fundedLeg(BUYER, IN_A, 120n, 100n, 200n, 200n);
        return readFundingLegs([...logs.slice(0, at), ...extra, ...logs.slice(at)], commitment, HUB).map((l) => [l.venue, l.payload]);
    };

    it("reads the plain leg the cases below add one transfer to", () => {
        expect(withExtra(0)).toEqual([[VENUE, PAYLOAD]]);
    });

    it("a party's input token sent anywhere but the coordinator opens no leg", () => {
        expect(withExtra(1, transfer(IN_A, BUYER, LOW, 999n), transfer(IN_A, BUYER, HIGH, 999n))).toEqual([[VENUE, PAYLOAD]]);
    });

    it("an input token whose address sorts before the denomination's opens a leg", () => {
        const { logs } = fundedLeg(BUYER, LOW_TOKEN, 120n, 100n, 200n, 200n);
        expect(readFundingLegs(logs, commitment, HUB).map((l) => l.payload)).toEqual([{ ...PAYLOAD, tokenIn: LOW_TOKEN }]);
    });

    it("the denomination into the coordinator opens no leg, even where the coordinator then pays a venue", () => {
        const logs = [transfer(DENOM, BUYER, HUB, 10n), transfer(DENOM, HUB, VENUE, 10n), transfer(DENOM, HUB, BUYER, 10n)];
        expect(readFundingLegs(logs, commitment, HUB)).toEqual([]);
    });

    it("the denomination reaching the party from anyone but the coordinator is no output", () => {
        expect(withExtra(3, transfer(DENOM, LOW, BUYER, 7n))).toEqual([[VENUE, PAYLOAD]]);
        expect(withExtra(3, transfer(DENOM, HIGH, BUYER, 7n))).toEqual([[VENUE, PAYLOAD]]);
    });

    it("another token leaving the coordinator names no venue and returns no input", () => {
        expect(withExtra(1, transfer(LOW_TOKEN, HUB, LOW, 4n), transfer(HIGH_TOKEN, HUB, HIGH, 4n))).toEqual([[VENUE, PAYLOAD]]);
        expect(withExtra(3, transfer(LOW_TOKEN, HUB, BUYER, 5n), transfer(HIGH_TOKEN, HUB, BUYER, 5n))).toEqual([[VENUE, PAYLOAD]]);
    });

    it("the denomination the coordinator sends to anyone but the party is no output", () => {
        expect(withExtra(3, transfer(DENOM, HUB, LOW, 3n), transfer(DENOM, HUB, HIGH, 3n))).toEqual([[VENUE, PAYLOAD]]);
    });

    it("the first forward of the denomination is the output, and a later one changes neither it nor the venue", () => {
        expect(withExtra(4, transfer(DENOM, HUB, BUYER, 1n))).toEqual([[VENUE, PAYLOAD]]);
    });

    it("an output of zero is an output: the leg stands, and a later forward does not replace it", () => {
        const logs = [transfer(IN_A, BUYER, HUB, 100n), transfer(IN_A, HUB, VENUE, 100n), transfer(DENOM, HUB, BUYER, 0n), transfer(DENOM, HUB, BUYER, 5n)];
        expect(readFundingLegs(logs, commitment, HUB).map((l) => l.payload)).toEqual([{ ...PAYLOAD, amountOut: 0n }]);
    });

    it("the venue is the first address the coordinator hands the input to, the zero address too", () => {
        expect(withExtra(2, transfer(IN_A, HUB, HIGH, 1n))).toEqual([[VENUE, PAYLOAD]]);
        const logs = [transfer(IN_A, BUYER, HUB, 100n), transfer(IN_A, HUB, ZERO, 100n), transfer(IN_A, HUB, HIGH, 1n), transfer(DENOM, HUB, BUYER, 200n)];
        expect(readFundingLegs(logs, commitment, HUB).map((l) => [l.venue, l.payload])).toEqual([[ZERO, PAYLOAD]]);
    });

    it("a log of the transfer's signature with four topics or two is no ERC-20 transfer", () => {
        const pull = transfer(IN_A, BUYER, HUB, 120n);
        const word = (a: Address) => (`0x${"00".repeat(12)}${a.slice(2)}`) as Hex;
        const four: ReceiptLogInput = { ...pull, topics: [...pull.topics, word(VENUE)] };
        const two: ReceiptLogInput = {
            ...pull,
            topics: pull.topics.slice(0, 2),
            data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [HUB, 120n]),
        };
        const { logs } = fundedLeg(BUYER, IN_A, 120n, 100n, 200n, 200n);
        expect(readFundingLegs([four, ...logs.slice(1)], commitment, HUB)).toEqual([]);
        expect(readFundingLegs([two, ...logs.slice(1)], commitment, HUB)).toEqual([]);
    });
});

describe("readCommitFundingLegs — the edges of each check", () => {
    const SELLER2 = "0x00000000000000000000000000000000000000c2" as Address;
    const TX2 = ("0x" + "78".repeat(32)) as Hex;
    const buyerLeg = fundedLeg(BUYER, IN_A, 120n, 100n, 200n, 200n).logs;
    const seller2Leg = fundedLeg(SELLER2, IN_B, 50n, 50n, 400n, 400n).logs;
    const receipts: Record<string, ReceiptLogInput[]> = { [TX]: [...buyerLeg, ...seller2Leg], [TX2]: buyerLeg };

    it("passes over a commit with no transaction hash and reads the ones after it", async () => {
        const client = { getTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ logs: receipts[hash]! }) };
        const { legs, unreadReceipts } = await readCommitFundingLegs({
            client,
            orderCommitted: [
                { buyer: BUYER, seller: SELLER, token: DENOM, transactionHash: null },
                { buyer: BUYER, seller: SELLER, token: DENOM, transactionHash: TX2 },
            ],
            coordinator: HUB,
        });
        expect(unreadReceipts).toBe(0);
        expect(legs.map((l) => l.payload.party)).toEqual([BUYER]);
    });

    it("keeps a second order's own leg after one the first order already gave", async () => {
        const client = { getTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ logs: receipts[hash]! }) };
        const { legs } = await readCommitFundingLegs({
            client,
            orderCommitted: [
                { buyer: BUYER, seller: SELLER, token: DENOM, transactionHash: TX },
                { buyer: BUYER, seller: SELLER2, token: DENOM, transactionHash: TX },
            ],
            coordinator: HUB,
        });
        expect(legs.map((l) => l.payload.party)).toEqual([BUYER, SELLER2]);
    });

    it("a concurrency of zero reads one receipt at a time", async () => {
        let inFlight = 0;
        let most = 0;
        const client = {
            getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
                inFlight += 1;
                most = Math.max(most, inFlight);
                await new Promise((resolve) => setTimeout(resolve, 5));
                inFlight -= 1;
                return { logs: receipts[hash] ?? [] };
            },
        };
        const orderCommitted = [TX, TX2, ("0x" + "79".repeat(32)) as Hex, ("0x" + "7a".repeat(32)) as Hex]
            .map((transactionHash) => ({ buyer: BUYER, seller: SELLER, token: DENOM, transactionHash }));
        await readCommitFundingLegs({ client, orderCommitted, coordinator: HUB, concurrency: 0 });
        expect(most).toBe(1);
    });
});

describe("discoverCommitFundingLegs — the coordinator is read from each receipt, never from a list", () => {
    const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as Address;
    const ROUTER = "0x00000000000000000000000000000000000000a9" as Address;
    const OTHER_HUB = "0x00000000000000000000000000000000000000d2" as Address;
    const TX2 = ("0x" + "78".repeat(32)) as Hex;
    const TX3 = ("0x" + "79".repeat(32)) as Hex;
    const viaHub = fundedLeg(BUYER, IN_A, 120n, 100n, 200n, 200n).logs;
    /** The same leg through another deployer's coordinator. */
    const viaOther = viaHub.map((log) => ({
        ...log,
        topics: log.topics.map((t) => t.replace(lower(HUB).slice(2), lower(OTHER_HUB).slice(2)) as Hex),
        transactionHash: TX2,
    }));
    const commit = (transactionHash: Hex) => ({ buyer: BUYER, seller: SELLER, token: DENOM, transactionHash });

    /** A node holding `receipts`, on which each of `coordinators` answers
     *  `permit2()` and `router()` and every other address reverts. */
    function node(receipts: Record<string, ReceiptLogInput[]>, coordinators: Address[], seen: { receipts: string[]; asked: string[] }) {
        return {
            getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
                seen.receipts.push(hash);
                const logs = receipts[hash];
                if (!logs) throw new Error("receipt not found");
                return { logs };
            },
            readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
                seen.asked.push(`${lower(address)}.${functionName}`);
                if (!coordinators.some((c) => lower(c) === lower(address))) throw new Error("execution reverted");
                return functionName === "permit2" ? PERMIT2 : ROUTER;
            },
        } as unknown as FundingLegClient;
    }
    const fresh = () => ({ receipts: [] as string[], asked: [] as string[] });

    it("reads the legs through two coordinators no record names, each asked once", async () => {
        const seen = fresh();
        const client = node({ [TX]: viaHub, [TX2]: viaOther, [TX3]: viaHub.map((l) => ({ ...l, transactionHash: TX3 })) }, [HUB, OTHER_HUB], seen);
        const read = await discoverCommitFundingLegs({ client, orderCommitted: [commit(TX), commit(TX2), commit(TX3)], emitters: [CORE] });
        expect(read.unreadReceipts).toBe(0);
        expect(read.unreadTransactions).toBe(0);
        expect(read.legs.map((l) => l.transactionHash)).toEqual([TX, TX2, TX3]);
        expect(read.legs.every((l) => l.payload.party === BUYER && l.payload.amountOut === 200n)).toBe(true);
        expect(seen.receipts).toHaveLength(3);
        expect(seen.asked.sort()).toEqual([
            `${lower(HUB)}.permit2`, `${lower(HUB)}.router`, `${lower(OTHER_HUB)}.permit2`, `${lower(OTHER_HUB)}.router`,
        ]);
    });

    it("the generated receipts: the fixture's coordinator is found with no address given, and the plain commit asks no contract", async () => {
        const { plainCommit, buyerFunded, sellerFunded } = fixture.receipts;
        const all = [plainCommit, buyerFunded, sellerFunded];
        const seen = fresh();
        const client = node(Object.fromEntries(all.map((r) => [r.transactionHash, r.logs])), [COORDINATOR], seen);
        const read = await discoverCommitFundingLegs({ client, orderCommitted: all.map(commitOf), emitters: [] });
        expect(read).toMatchObject({ unreadReceipts: 0, unreadTransactions: 0 });
        expect(read.legs.map((l) => l.transactionHash)).toEqual([buyerFunded.transactionHash, sellerFunded.transactionHash]);
        expect(new Set(seen.asked)).toEqual(new Set([`${lower(COORDINATOR)}.permit2`, `${lower(COORDINATOR)}.router`]));
    });

    it("counts a transaction whose receiving contract does not answer as a coordinator, and reads it again on the next pass", async () => {
        const seen = fresh();
        const cache = new Map();
        const receipts = { [TX]: viaHub, [TX2]: viaOther };
        const first = await discoverCommitFundingLegs({ client: node(receipts, [HUB], seen), orderCommitted: [commit(TX), commit(TX2)], emitters: [CORE], cache });
        expect(first.unreadTransactions).toBe(1);
        expect(first.legs.map((l) => l.transactionHash)).toEqual([TX]);
        expect([...cache.keys()]).toEqual([TX]);
        const second = await discoverCommitFundingLegs({ client: node(receipts, [HUB, OTHER_HUB], seen), orderCommitted: [commit(TX), commit(TX2)], emitters: [CORE], cache });
        expect(second.unreadTransactions).toBe(0);
        expect(second.legs.map((l) => l.transactionHash)).toEqual([TX, TX2]);
        expect(seen.receipts.filter((h) => h === TX)).toHaveLength(1);
        expect(seen.receipts.filter((h) => h === TX2)).toHaveLength(2);
    });

    it("counts an unreadable receipt and does not cache it", async () => {
        const cache = new Map();
        const read = await discoverCommitFundingLegs({ client: node({ [TX]: viaHub }, [HUB], fresh()), orderCommitted: [commit(TX), commit(TX2)], emitters: [CORE], cache });
        expect(read).toMatchObject({ unreadReceipts: 1, unreadTransactions: 0 });
        expect(read.legs).toHaveLength(1);
        expect(cache.has(TX2)).toBe(false);
    });

    it("a party's other token pulled by a commit emitter is a bond of another process: no candidate, nothing unread", async () => {
        const seen = fresh();
        const logs = [transfer(IN_A, BUYER, CORE, 40n)];
        const read = await discoverCommitFundingLegs({ client: node({ [TX]: logs }, [], seen), orderCommitted: [commit(TX)], emitters: [CORE] });
        expect(read).toEqual({ legs: [], unreadReceipts: 0, unreadTransactions: 0 });
        expect(seen.asked).toEqual([]);
        const unnamed = await discoverCommitFundingLegs({ client: node({ [TX]: logs }, [], seen), orderCommitted: [commit(TX)], emitters: [] });
        expect(unnamed.unreadTransactions).toBe(1);
    });

    it("a commit with no transaction hash is passed over, and a stranger's transfer names no candidate", async () => {
        const seen = fresh();
        const stranger = "0x0000000000000000000000000000000000000999" as Address;
        const read = await discoverCommitFundingLegs({
            client: node({ [TX]: [transfer(IN_A, stranger, HUB, 5n)] }, [HUB], seen),
            orderCommitted: [{ ...commit(TX), transactionHash: null }, commit(TX)],
            emitters: [CORE],
        });
        expect(read).toEqual({ legs: [], unreadReceipts: 0, unreadTransactions: 0 });
        expect(seen.asked).toEqual([]);
    });
});
