import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { concatHex, decodeErrorResult, encodeAbiParameters, encodeErrorResult, encodeEventTopics, encodePacked, getAddress, keccak256, type Address, type Hex, type Log, type PublicClient } from "viem";
import {
    computeRpgfAllocations,
    computeUsageAccruals,
    finalizeRpgfPeriods,
    releaseRpgfPeriod,
    usageDeferral,
    recordUseArgs,
    RPGF_RELEASE_DIVISOR,
    type UsagePeriodAccrual,
    type ProcessDesignAccrual,
    type UsageRecord,
    type UsageSeasoning,
    buildUsageClaim,
    buildProcessUsageClaims,
    fetchUsageRecords,
    fetchProcessAttributions,
    fetchPeriodFinalizations,
    fetchSkippedBatchUses,
    fetchUsageSeasoning,
} from "../src/rpgf/index.js";
import { BATCH_VERIFIER_ABI, PROCESS_DESIGN_KIND, RPGF_MINTER_ABI, USAGE_COUNTER_ABI } from "../src/abis.js";
import {
    PROVENANCE_LEAF_KEY,
    computeCheckoutHash,
    computeProvenanceLeaf,
    verifyInclusionProof,
    type Agreement,
} from "../src/agreement.js";
import type { Commitment } from "../src/types.js";
import type { SequencerUsageClaim } from "../src/agent/sequencer.js";
import { computeCommitmentProcessId } from "../src/commitments.js";
import { FIRST, PROCESS, SECOND, attestEntry, claimEntry, commitEntry, rep, resolveEntry } from "./operationStreamWriter.js";
import { keyOf } from "./specFixtures.js";

const ZERO: Hex = `0x${"00".repeat(32)}`;

// ── The counter's counting rules ─────────────────────────────────────
//
// One count is one seller of one resolved process, under the one process
// design its first order names (src/rewards/UsageCounter.sol `_count`).

const DESIGN_A = "0x00000000000000000000000000000000000000000000000000000000000000a1" as Hex;
const DESIGN_B = "0x00000000000000000000000000000000000000000000000000000000000000b2" as Hex;

const DESIGNER_A = "0x1000000000000000000000000000000000000001" as Address;
const DESIGNER_B = "0x2000000000000000000000000000000000000002" as Address;

const seed = (s: string): Hex => `0x${Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64)}` as Hex;
/** A deterministic seller address from a label. */
const sellerOf = (s: string): Address => `0x${keccak256(encodePacked(["string"], [s])).slice(26)}` as Address;
/** The mirror's map key of a process design: its lowercased hash. */
const id = (design: Hex): string => design.toLowerCase();

let logCounter = 0;
function record(
    processDesignHash: Hex,
    processId: string,
    seller: Address,
    overrides: Partial<UsageRecord> = {},
): UsageRecord {
    // The tally on the event is the chain's own running value; the mirror
    // recomputes it, so the fixtures leave it at zero unless a test cares.
    return {
        blockNumber: 100n,
        logIndex: logCounter++,
        processDesignHash,
        period: 0,
        processId: seed(processId),
        seller,
        tally: 0n,
        ...overrides,
    };
}

const tallyOf = (accruals: Map<number, UsagePeriodAccrual>, period: number, design: Hex) =>
    accruals.get(period)?.byProcessDesign.get(id(design))?.tally ?? 0n;

describe("computeUsageAccruals", () => {
    it("counts every seller of a process as one count of its process design", () => {
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pd-1", sellerOf("seller1")),
            record(DESIGN_A, "pd-1", sellerOf("seller2")),
            record(DESIGN_A, "pd-1", sellerOf("seller3")),
        ]);
        expect(accruals.get(0)!.byProcessDesign.get(id(DESIGN_A))!).toEqual({ processDesignHash: DESIGN_A, tally: 3n });
        expect(accruals.get(0)!.totalTally).toBe(3n);
    });

    it("one seller in several processes is one count for each", () => {
        const s1 = sellerOf("seller1");
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "q1", s1),
            record(DESIGN_A, "q2", s1),
            record(DESIGN_A, "q3", s1),
        ]);
        expect(tallyOf(accruals, 0, DESIGN_A)).toBe(3n);
    });

    it("counts a log read twice once: overlapping reads of the same UsageRecorded add nothing", () => {
        // The counter emits one UsageRecorded for a (process, seller) pair
        // ever (UsageCounter.sol, `sellerCounted`). A reader that fetches
        // overlapping block ranges sees that one log twice, with the same
        // block and log index: that is the input this case gives.
        const s1 = sellerOf("seller1");
        const log = record(DESIGN_A, "p1", s1);
        const once = computeUsageAccruals([log]);
        const twice = computeUsageAccruals([log, { ...log }]);
        expect(twice.get(0)!.byProcessDesign.get(id(DESIGN_A))).toEqual(once.get(0)!.byProcessDesign.get(id(DESIGN_A)));
        expect(twice.get(0)!.totalTally).toBe(1n);
    });

    // The counter never emits this input: it refuses a later-period count
    // of a process already counted (UsageCounter.sol `_refusal`,
    // AlreadyCounted). The mirror re-checks the rule for logs that did not
    // come from one counter, and this case is the only one that reaches that
    // check (src/rpgf/index.ts, the `usedIn` skip).
    it("keeps a process whole in the period of its first counted seller, for logs no single counter emits", () => {
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pd-4", sellerOf("seller1")),
            record(DESIGN_A, "pd-4", sellerOf("seller2"), { period: 1, blockNumber: 200n }),
        ]);
        expect(tallyOf(accruals, 0, DESIGN_A)).toBe(1n);
        expect(accruals.get(1)).toBeUndefined();
    });

    it("a new process in a later period counts there", () => {
        const s1 = sellerOf("seller1");
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pf-0", s1, { period: 0 }),
            record(DESIGN_A, "pf-1", s1, { period: 1, blockNumber: 200n }),
        ]);
        expect(tallyOf(accruals, 0, DESIGN_A)).toBe(1n);
        expect(tallyOf(accruals, 1, DESIGN_A)).toBe(1n);
    });

    it("keeps each process design's tally apart, and sums the period total over them", () => {
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pa-1", sellerOf("s1")),
            record(DESIGN_A, "pa-2", sellerOf("s2")),
            record(DESIGN_B, "pb-1", sellerOf("s1")),
        ]);
        expect(tallyOf(accruals, 0, DESIGN_A)).toBe(2n);
        expect(tallyOf(accruals, 0, DESIGN_B)).toBe(1n);
        expect(accruals.get(0)!.totalTally).toBe(3n);
    });

    it("the same pairs give the same total however they are split among process designs", () => {
        const pairs: Array<[string, string]> = [["p1", "s1"], ["p1", "s2"], ["p2", "s1"], ["p3", "s3"]];
        const whole = computeUsageAccruals(pairs.map(([p, s]) => record(DESIGN_A, p, sellerOf(s))));
        // The counter attributes each process to one design, once
        // (UsageCounter.sol `_attribute`), so the split is by process: p1
        // and p3 under A, p2 under B.
        const designOf = (p: string) => (p === "p2" ? DESIGN_B : DESIGN_A);
        const split = computeUsageAccruals(pairs.map(([p, s]) => record(designOf(p), p, sellerOf(s))));
        expect(split.get(0)!.totalTally).toBe(whole.get(0)!.totalTally);
        expect(tallyOf(split, 0, DESIGN_A) + tallyOf(split, 0, DESIGN_B)).toBe(tallyOf(whole, 0, DESIGN_A));
        expect([tallyOf(split, 0, DESIGN_A), tallyOf(split, 0, DESIGN_B)]).toEqual([3n, 1n]);
    });

    it("reproduces the running tally the chain emitted", () => {
        const emitted = [
            record(DESIGN_A, "ph-0", sellerOf("s1"), { tally: 1n }),
            record(DESIGN_A, "ph-0", sellerOf("s2"), { tally: 2n }),
        ];
        const accrual = computeUsageAccruals(emitted).get(0)!.byProcessDesign.get(id(DESIGN_A))!;
        expect(accrual.tally).toBe(emitted[emitted.length - 1]!.tally);
    });

    it("gives the same tally whatever order the logs arrive in, replayed in (blockNumber, logIndex) order", () => {
        const s1 = sellerOf("seller1");
        const records = Array.from({ length: 5 }, (_, i) => record(DESIGN_A, `pi-${i}`, s1, { blockNumber: BigInt(100 + i) }));
        const forward = computeUsageAccruals(records).get(0)!;
        const reversed = computeUsageAccruals([...records].reverse()).get(0)!;
        expect(forward.byProcessDesign.get(id(DESIGN_A))).toMatchObject({ tally: 5n });
        expect(reversed.byProcessDesign.get(id(DESIGN_A))).toEqual(forward.byProcessDesign.get(id(DESIGN_A)));
        expect(reversed.totalTally).toBe(forward.totalTally);
    });
});

// ── How much a period releases (RpgfMinter._finalizeThrough, mirrored) ──

const FLORIN = 10n ** 18n;
const RESERVE = 600_000_000n * FLORIN;
const RULE = { reserve: RESERVE, divisor: 32n };

describe("finalizeRpgfPeriods — a thirty-second of the reserve left, from each period with use", () => {
    it("the reference divisor is the one the deploy scripts' one base passes the minter", () => {
        const deploy = readFileSync(path.resolve(__dirname, "../../script/DeployBase.s.sol"), "utf8");
        const deployed = /uint256 internal constant RELEASE_DIVISOR = (\d+);/.exec(deploy);
        expect(deployed, "the deploy scripts' base states the divisor it passes to RpgfMinter").not.toBeNull();
        expect(RPGF_RELEASE_DIVISOR).toBe(BigInt(deployed![1]!));
    });

    it("the first period with use releases 18,750,000 florins, and each later one a thirty-second of what is left", () => {
        const [p0, p1, p2] = finalizeRpgfPeriods({ finalizedThrough: 0, released: 0n }, RULE, [
            { totalTally: 1n },
            { totalTally: 10n ** 9n },
            { totalTally: 3n },
        ]);
        expect(p0).toEqual({ periodId: 0, alloc: 18_750_000n * FLORIN, totalTally: 1n, released: 18_750_000n * FLORIN });
        expect(p1.alloc).toBe((RESERVE - p0.released) / 32n);
        expect(p2.alloc).toBe((RESERVE - p1.released) / 32n);
        expect(p2.released).toBe(p0.alloc + p1.alloc + p2.alloc);
    });

    it("a period with no counted use releases nothing and leaves the reserve as it was", () => {
        const [empty, next] = finalizeRpgfPeriods({ finalizedThrough: 0, released: 0n }, RULE, [
            { totalTally: 0n },
            { totalTally: 5n },
        ]);
        expect(empty).toEqual({ periodId: 0, alloc: 0n, totalTally: 0n, released: 0n });
        expect(next.alloc).toBe(18_750_000n * FLORIN);
    });

    it("the release never depends on how much use the period counted", () => {
        for (const totalTally of [1n, 7n, 10n ** 30n]) {
            expect(releaseRpgfPeriod(RESERVE, 32n, totalTally)).toBe(RESERVE / 32n);
        }
        expect(releaseRpgfPeriod(RESERVE, 32n, 0n)).toBe(0n);
    });

    it("starts from the minter's state: period ids count from finalizedThrough", () => {
        const [p] = finalizeRpgfPeriods({ finalizedThrough: 7, released: 600n }, { reserve: 1000n, divisor: 4n }, [{ totalTally: 1n }]);
        expect(p).toEqual({ periodId: 7, alloc: 100n, totalTally: 1n, released: 700n });
    });

    it("never releases past the reserve, and never the whole of it, over all 256 periods with use", () => {
        const [last] = finalizeRpgfPeriods({ finalizedThrough: 0, released: 0n }, RULE, Array.from({ length: 256 }, () => ({ totalTally: 1n }))).slice(-1);
        expect(last!.released < RESERVE).toBe(true);
        expect(last!.released > (RESERVE * 99n) / 100n).toBe(true);
    });

    it("refuses a divisor below one and a reserve already passed", () => {
        expect(() => releaseRpgfPeriod(RESERVE, 0n, 1n)).toThrow(/divisor/);
        expect(() => releaseRpgfPeriod(-1n, 32n, 1n)).toThrow(/reserve/);
    });
});

// ── The payout (RpgfMinter.claim, mirrored) ──────────────────────────

function periodOf(entries: Array<[Hex, bigint]>): UsagePeriodAccrual {
    const byProcessDesign = new Map<string, ProcessDesignAccrual>();
    let totalTally = 0n;
    for (const [processDesignHash, tally] of entries) {
        byProcessDesign.set(id(processDesignHash), { processDesignHash, tally });
        totalTally += tally;
    }
    return { byProcessDesign, totalTally };
}

describe("computeRpgfAllocations", () => {
    it("pays tally × allocation / total, summed over a designer's process designs", () => {
        const DESIGN_C = `0x${"c3".repeat(32)}` as Hex;
        const period = periodOf([[DESIGN_A, 50n], [DESIGN_C, 50n], [DESIGN_B, 900n]]);
        const out = computeRpgfAllocations(period, new Map([
            [id(DESIGN_A), DESIGNER_A], [id(DESIGN_C), DESIGNER_A], [id(DESIGN_B), DESIGNER_B],
        ]), 1_000_000n);
        expect(out).toEqual([
            { account: DESIGNER_A.toLowerCase(), amount: 100_000n, tally: 100n, processDesigns: [DESIGN_A, DESIGN_C] },
            { account: DESIGNER_B.toLowerCase(), amount: 900_000n, tally: 900n, processDesigns: [DESIGN_B] },
        ]);
    });

    it("a process design with no live designer stays in the denominator", () => {
        const out = computeRpgfAllocations(periodOf([[DESIGN_A, 100n], [DESIGN_B, 900n]]), new Map([[id(DESIGN_A), DESIGNER_A]]), 1_000_000n);
        expect(out.map((a) => a.amount)).toEqual([100_000n]);
    });

    it("returns nothing for a period with no count, and floors dust", () => {
        expect(computeRpgfAllocations({ byProcessDesign: new Map(), totalTally: 0n }, new Map(), 1_000n)).toEqual([]);
        const out = computeRpgfAllocations(periodOf([[DESIGN_A, 1n], [DESIGN_B, 2n]]), new Map([[id(DESIGN_A), DESIGNER_A], [id(DESIGN_B), DESIGNER_B]]), 100n);
        // ⌊100·1/3⌋ = 33 and ⌊100·2/3⌋ = 66: the one unit of dust is never paid.
        expect(out.map((x) => [x.account, x.amount, x.tally]).sort((a, b) => Number(a[1] as bigint) - Number(b[1] as bigint)))
            .toEqual([[DESIGNER_A, 33n, 1n], [DESIGNER_B, 66n, 2n]]);
    });
});

// ── Usage claims: the first order names the process design ───────────

describe("buildUsageClaim and buildProcessUsageClaims", () => {
    const CONTEXT = { provenanceLeaf: PROVENANCE_LEAF_KEY };
    const AGREEMENT_HASH = keccak256(encodePacked(["string"], ["an-agreement"]));
    const DESIGN = keccak256(encodePacked(["string"], ["a-process-design"]));
    const PROVENANCE = { agreementHash: AGREEMENT_HASH, processDesignHash: DESIGN };
    const SELLER = "0x0000000000000000000000000000000000005E11" as Address;
    const SECOND_SELLER = "0x0000000000000000000000000000000000005E12" as Address;
    const NAMED_PROCESS = `0x${"ab".repeat(32)}` as Hex;

    const order = (over: Partial<Commitment> = {}): Commitment => ({
        processId: ZERO,
        buyer: "0x0000000000000000000000000000000000000B0B" as Address,
        seller: SELLER,
        token: "0x00000000000000000000000000000000000007ED" as Address,
        payment: 100n,
        runningTotal: 100n,
        checkoutHash: `0x${"a".repeat(64)}` as Hex,
        salt: 1n,
        commitDeadline: 2n,
        ...over,
    });
    const agreementWith = (provenance?: Agreement["provenance"], seller: Address = SELLER): Agreement => ({
        version: "a1", buyer: order().buyer, seller,
        clauses: [{ clause: keyOf("figaro-modalities"), data: { modality: "pickup" } }],
        ...(provenance ? { provenance } : {}),
    });

    it("the first order's claim names its process design, with the provenance leaf's proof under the signed fingerprint", () => {
        const agreement = agreementWith(PROVENANCE);
        const root = computeCheckoutHash(agreement);
        const claim = buildUsageClaim(order({ checkoutHash: root }), agreement, CONTEXT);
        expect(claim.provenance).not.toBeNull();
        expect(claim.provenance!.agreement_hash).toBe(AGREEMENT_HASH);
        expect(claim.provenance!.process_design_hash).toBe(DESIGN);
        expect(verifyInclusionProof(root, computeProvenanceLeaf(AGREEMENT_HASH, DESIGN), claim.provenance!.inclusion_proof)).toBe(true);
        // Wire shape: snake_case, string-encoded bigints, what the relay deserializes.
        expect(claim.order.running_total).toBe("100");
        expect(Object.keys(claim).sort()).toEqual(["order", "provenance"]);
    });

    it("any other order names no process design and carries no proof", () => {
        expect(buildUsageClaim(order({ processId: NAMED_PROCESS }), agreementWith(PROVENANCE), CONTEXT).provenance).toBeNull();
        expect(buildUsageClaim(order(), agreementWith(), CONTEXT).provenance).toBeNull();
    });

    it("refuses a counter whose provenance leaf is not the format's, whatever its case", () => {
        expect(() => buildUsageClaim(order(), agreementWith(PROVENANCE), { provenanceLeaf: keyOf("figaro-modalities") })).toThrow(/provenance leaf/);
        const upper = PROVENANCE_LEAF_KEY.toUpperCase().replace("0X", "0x") as Hex;
        expect(buildUsageClaim(order(), agreementWith(PROVENANCE), { provenanceLeaf: upper }).provenance).not.toBeNull();
    });

    it("one claim for each seller: the first order's goes first, and a seller's second order adds none", () => {
        const orders = [
            { name: "second-seller", commitment: order({ processId: NAMED_PROCESS, seller: SECOND_SELLER, salt: 2n }), agreement: agreementWith(undefined, SECOND_SELLER), context: CONTEXT },
            { name: "again", commitment: order({ processId: NAMED_PROCESS, salt: 3n }), agreement: agreementWith(), context: CONTEXT },
            { name: "root", commitment: order(), agreement: agreementWith(PROVENANCE), context: CONTEXT },
            { name: "second-seller-again", commitment: order({ processId: NAMED_PROCESS, seller: SECOND_SELLER, salt: 4n }), agreement: agreementWith(undefined, SECOND_SELLER), context: CONTEXT },
        ];
        const claims = buildProcessUsageClaims(orders, () => { throw new Error("no order is refused"); });
        expect(claims.map(({ order: o }) => o.name)).toEqual(["root", "second-seller"]);
        expect(claims[0].claim.provenance?.process_design_hash).toBe(DESIGN);
        expect(claims[1].claim.provenance).toBeNull();
    });

    it("an order whose provenance does not build is refused alone, and the other sellers go on", () => {
        const orders = [
            { name: "root", commitment: order(), agreement: agreementWith({ agreementHash: AGREEMENT_HASH, processDesignHash: "0x12" as Hex }), context: CONTEXT },
            { name: "second", commitment: order({ processId: NAMED_PROCESS, seller: SECOND_SELLER }), agreement: agreementWith(undefined, SECOND_SELLER), context: CONTEXT },
        ];
        const refused: string[] = [];
        const claims = buildProcessUsageClaims(orders, (o, reason) => refused.push(`${o.name}: ${reason}`));
        expect(refused).toHaveLength(1);
        expect(refused[0]).toMatch(/^root: .*0x12/);
        expect(claims.map(({ order: o }) => o.name)).toEqual(["second"]);
    });

    it("recordUseArgs is UsageCounter.recordUse's arguments: the provenance's keys and proof, or zero and none", () => {
        const agreement = agreementWith(PROVENANCE);
        const root = order({ checkoutHash: computeCheckoutHash(agreement) });
        const attributing = buildUsageClaim(root, agreement, CONTEXT);
        expect(recordUseArgs(root, attributing)).toEqual([root, AGREEMENT_HASH, DESIGN, attributing.provenance!.inclusion_proof]);
        const other = order({ processId: NAMED_PROCESS, seller: SECOND_SELLER });
        expect(recordUseArgs(other, buildUsageClaim(other, agreementWith(), CONTEXT))).toEqual([other, ZERO, ZERO, []]);
    });
});

// ── Seasoning: a use not yet countable is deferred, never failed ─────

describe("usageDeferral", () => {
    const SELLER = getAddress("0x00000000000000000000000000000000000005e1");
    const base: UsageSeasoning = { now: 100_000_000n, seasoning: 90n * 86_400n, liveSince: new Map() };
    const at = (liveSince: bigint, extra: Partial<UsageSeasoning> = {}): UsageSeasoning =>
        ({ ...base, liveSince: new Map([[SELLER.toLowerCase(), liveSince]]), ...extra });

    it("a seller whose stake has stood the seasoning time is countable", () => {
        expect(usageDeferral(SELLER, at(base.now - base.seasoning))).toBeUndefined();
    });

    it("a seller one second short is deferred until its stake has stood the whole time", () => {
        const since = base.now - base.seasoning + 1n;
        expect(usageDeferral(SELLER, at(since))).toEqual({ seller: SELLER, reason: "seller-not-seasoned", countableAt: since + base.seasoning });
    });

    it("a seller with no live member stake is deferred with no time: a stake not yet made starts its own wait", () => {
        expect(usageDeferral(SELLER, at(0n))).toEqual({ seller: SELLER, reason: "seller-not-staked" });
        expect(usageDeferral(SELLER, base)).toEqual({ seller: SELLER, reason: "seller-not-staked" });
    });

    it("a process design registered less than the seasoning time ago defers every seller, as the counter checks it first", () => {
        const registeredAt = base.now - 10n;
        expect(usageDeferral(SELLER, at(1n, { processDesignRegisteredAt: registeredAt }))).toEqual({
            seller: SELLER, reason: "process-design-not-seasoned", countableAt: registeredAt + base.seasoning,
        });
        const sellerLater = base.now - 5n;
        expect(usageDeferral(SELLER, at(sellerLater, { processDesignRegisteredAt: registeredAt }))?.countableAt).toBe(sellerLater + base.seasoning);
    });
});

describe("fetchUsageSeasoning — the facts the counter's seasoning gate reads", () => {
    it("reads the process design's registration through the list of keys' `standing`, the counter's own read, under the process design kind", async () => {
        const COUNTER = getAddress("0x00000000000000000000000000000000000c0047");
        const MEMBERS = getAddress("0x000000000000000000000000000000000000beef");
        const KEYS = getAddress("0x000000000000000000000000000000000000cafe");
        const SELLER = getAddress("0x00000000000000000000000000000000000005e1");
        const DESIGN = keccak256(concatHex(["0x01"]));
        const calls: { address: Address; functionName: string; args?: readonly unknown[] }[] = [];
        const client = {
            readContract: vi.fn(async (call: { address: Address; functionName: string; args?: readonly unknown[] }) => {
                calls.push(call);
                switch (call.functionName) {
                    case "seasoning": return 90n;
                    case "members": return MEMBERS;
                    case "processDesigns": return KEYS;
                    case "liveSince": return 7n;
                    case "standing": return [SELLER, 42n, false] as const;
                    default: throw new Error(`unexpected read ${call.functionName}`);
                }
            }),
            getBlock: vi.fn(async () => ({ timestamp: 1_000n })),
        } as unknown as PublicClient;

        const s = await fetchUsageSeasoning(client, COUNTER, [SELLER], DESIGN);
        expect(s.processDesignRegisteredAt).toBe(42n);
        expect(s.seasoning).toBe(90n);
        expect(s.liveSince.get(SELLER.toLowerCase())).toBe(7n);
        const read = calls.find((c) => c.address === KEYS);
        expect(read).toMatchObject({ functionName: "standing", args: [PROCESS_DESIGN_KIND, DESIGN] });
    });
});

// ── Chain readers ────────────────────────────────────────────────────

describe("fetchUsageRecords and fetchProcessAttributions — the counter's events", () => {
    const USAGE_COUNTER = "0x000000000000000000000000000000000000f00d" as Address;
    const seller = getAddress("0x00000000000000000000000000000000000005e1");
    const processId = `0x${"9a".repeat(32)}` as Hex;

    const used = (design: Hex, period: number, tally: bigint, blockNumber: bigint, logIndex: number): Log => ({
        address: USAGE_COUNTER,
        topics: encodeEventTopics({ abi: USAGE_COUNTER_ABI, eventName: "UsageRecorded", args: { processDesignHash: design, period, processId } }) as [Hex, ...Hex[]],
        data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [seller, tally]),
        blockNumber, logIndex, blockHash: null, transactionHash: null, transactionIndex: null, removed: false,
    });
    const attributed = (design: Hex, blockNumber: bigint, logIndex: number): Log => ({
        address: USAGE_COUNTER,
        topics: encodeEventTopics({ abi: USAGE_COUNTER_ABI, eventName: "ProcessAttributed", args: { processId, processDesignHash: design } }) as [Hex, ...Hex[]],
        data: "0x",
        blockNumber, logIndex, blockHash: null, transactionHash: null, transactionIndex: null, removed: false,
    });

    it("threads a custom chunkSize through to getLogs", async () => {
        const client = { getLogs: vi.fn(async () => [] as Log[]) } as unknown as PublicClient;
        await fetchUsageRecords(client, USAGE_COUNTER, 25n, 10n);
        expect(client.getLogs).toHaveBeenCalledTimes(3);
        expect(client.getLogs).toHaveBeenNthCalledWith(3, { address: USAGE_COUNTER, fromBlock: 20n, toBlock: 25n });
    });

    it("decodes UsageRecorded and ProcessAttributed, each in chain order, and passes over the other's logs", async () => {
        const logs = [used(DESIGN_B, 1, 4n, 7n, 0), attributed(DESIGN_A, 5n, 2), used(DESIGN_A, 0, 1n, 5n, 3)];
        const client = { getLogs: vi.fn(async () => logs) } as unknown as PublicClient;
        expect(await fetchUsageRecords(client, USAGE_COUNTER, 10n)).toEqual([
            { blockNumber: 5n, logIndex: 3, processDesignHash: DESIGN_A, period: 0, processId, seller, tally: 1n },
            { blockNumber: 7n, logIndex: 0, processDesignHash: DESIGN_B, period: 1, processId, seller, tally: 4n },
        ]);
        expect(await fetchProcessAttributions(client, USAGE_COUNTER, 10n)).toEqual([
            { blockNumber: 5n, logIndex: 2, processId, processDesignHash: DESIGN_A },
        ]);
    });
});

describe("fetchPeriodFinalizations — each period's release, read from the minter's events", () => {
    const MINTER = "0x000000000000000000000000000000000000beef" as Address;
    const finalized = (periodId: number, fields: [bigint, bigint, bigint], blockNumber: bigint, logIndex: number): Log => ({
        address: MINTER,
        topics: encodeEventTopics({ abi: RPGF_MINTER_ABI, eventName: "PeriodFinalized", args: { periodId } }) as [Hex, ...Hex[]],
        data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }], fields),
        blockNumber, logIndex, blockHash: null, transactionHash: null, transactionIndex: null, removed: false,
    });

    it("decodes every PeriodFinalized in period order, with its allocation, its total tally and the sum released", async () => {
        const first = 18_750_000n * FLORIN;
        const second = (RESERVE - first) / 32n;
        const client = {
            getLogs: vi.fn(async () => [
                finalized(1, [second, 9n, first + second], 9n, 0),
                finalized(0, [first, 3n, first], 8n, 1),
            ]),
        } as unknown as PublicClient;
        expect(await fetchPeriodFinalizations(client, MINTER, { fromBlock: 0n, toBlock: 10n })).toEqual([
            { periodId: 0, alloc: first, totalTally: 3n, released: first },
            { periodId: 1, alloc: second, totalTally: 9n, released: first + second },
        ]);
    });

    it("requires a start block", async () => {
        const params = { toBlock: 10n } as unknown as Parameters<typeof fetchPeriodFinalizations>[2];
        await expect(fetchPeriodFinalizations({ getLogs: vi.fn() } as unknown as PublicClient, MINTER, params)).rejects.toThrow(/fromBlock/);
    });
});

describe("fetchSkippedBatchUses — the uses a batch carried and the counter counted none of", () => {
    const VERIFIER = getAddress("0x000000000000000000000000000000000000b47c");
    const CHAIN_ID = 11155111;
    const SKIP_TX = `0x${"11".repeat(32)}` as Hex;
    const ROUTED_TX = `0x${"22".repeat(32)}` as Hex;
    const LANDED_TX = `0x${"33".repeat(32)}` as Hex;
    /** Revert data as the verifier catches it; the reader passes it through unread. */
    const REASON = `0x5f5b1b0c${"00".repeat(31)}01${"00".repeat(32)}` as Hex;
    const PLAIN_CLAIM: SequencerUsageClaim = { order: FIRST, provenance: null };
    const ROOT = { ...FIRST, process_id: ZERO };
    const ATTRIBUTING_CLAIM: SequencerUsageClaim = {
        order: ROOT,
        provenance: { agreement_hash: rep("91", 32), process_design_hash: rep("92", 32), inclusion_proof: [rep("93", 32)] },
    };
    /** Commits, a resolve, a wallet-code attestation, then the claims: the
     *  order the guest writes them in (operation_stream.rs:62). */
    const STREAM = concatHex([
        commitEntry(FIRST), commitEntry(SECOND), resolveEntry(PROCESS, [FIRST, SECOND]),
        attestEntry(0, FIRST, "0x"), claimEntry(PLAIN_CLAIM), claimEntry(ATTRIBUTING_CLAIM),
    ]);
    const rootProcess = computeCommitmentProcessId(
        {
            processId: ROOT.process_id, buyer: ROOT.buyer, seller: ROOT.seller, token: ROOT.token,
            payment: BigInt(ROOT.payment), runningTotal: BigInt(ROOT.running_total),
            checkoutHash: ROOT.checkout_hash, salt: BigInt(ROOT.salt), commitDeadline: BigInt(ROOT.commit_deadline),
        },
        CHAIN_ID,
        VERIFIER,
    );

    function skippedLog(batchId: bigint, tx: Hex, block: bigint, logIndex = 0, reason: Hex = REASON): Log {
        return {
            address: VERIFIER,
            topics: encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "BatchAccrualSkipped", args: { batchId } }),
            data: encodeAbiParameters([{ type: "bytes" }], [reason]),
            blockNumber: block,
            transactionHash: tx,
            logIndex,
        } as unknown as Log;
    }
    function operationsLog(batchId: bigint, tx: Hex, block: bigint, operations: Hex, period = 3, logIndex = 1): Log {
        return {
            address: VERIFIER,
            topics: encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "BatchOperations", args: { batchId } }),
            data: encodeAbiParameters(
                [{ type: "uint64" }, { type: "uint8" }, { type: "bytes32" }, { type: "bytes" }],
                [1_700_000_000n, period, PROVENANCE_LEAF_KEY, operations],
            ),
            blockNumber: block,
            transactionHash: tx,
            logIndex,
        } as unknown as Log;
    }
    function stubClient(logs: Log[]): PublicClient {
        return {
            getLogs: vi.fn(async () => logs),
            getChainId: vi.fn(async () => CHAIN_ID),
            getTransaction: vi.fn(async () => { throw new Error("no transaction read is expected"); }),
        } as unknown as PublicClient;
    }

    it("reads each skipped batch's period, claims and uses from the BatchOperations log of its transaction, the attributing use first", async () => {
        const client = stubClient([
            operationsLog(1n, LANDED_TX, 5n, STREAM, 2),
            skippedLog(2n, SKIP_TX, 7n, 0),
            operationsLog(2n, SKIP_TX, 7n, STREAM, 3, 1),
        ]);
        const skipped = await fetchSkippedBatchUses(client, VERIFIER, { fromBlock: 0n, toBlock: 10n });
        expect(skipped).toHaveLength(1);
        expect(skipped[0]).toMatchObject({ batchId: 2n, transactionHash: SKIP_TX, blockNumber: 7n, reason: REASON });
        expect(skipped[0].carried).toEqual({
            period: 3,
            provenanceLeaf: PROVENANCE_LEAF_KEY,
            claims: [PLAIN_CLAIM, ATTRIBUTING_CLAIM],
            // prover/lib/src/kernel.rs apply_usage_claims: the uses naming a process design come first.
            uses: [
                { processDesignHash: rep("92", 32), processId: rootProcess, seller: ROOT.seller },
                { processDesignHash: ZERO, processId: PROCESS, seller: FIRST.seller },
            ],
        });
        expect(client.getTransaction).not.toHaveBeenCalled();
    });

    // No batch this build's relay and proof program send carries a provenance
    // leaf other than the counter's, so no chain test reaches this reason; the
    // log is built here in the verifier's ABI encoding of
    // `BatchAccrualSkipped(batchId, reason)` with the counter's own error bytes.
    it("hands back a ProvenanceLeafMismatch reason whole, decodable with the counter's ABI", async () => {
        const expected = keccak256(encodePacked(["string"], ["figaro-agreement-provenance"]));
        const claimed = rep("77", 32);
        const reason = encodeErrorResult({ abi: USAGE_COUNTER_ABI, errorName: "ProvenanceLeafMismatch", args: [expected, claimed] });
        const client = stubClient([skippedLog(4n, SKIP_TX, 7n, 0, reason), operationsLog(4n, SKIP_TX, 7n, STREAM, 3, 1)]);
        const [skip] = await fetchSkippedBatchUses(client, VERIFIER, { fromBlock: 0n, toBlock: 10n });
        expect(skip.reason).toBe(reason);
        expect(decodeErrorResult({ abi: USAGE_COUNTER_ABI, data: skip.reason })).toEqual({
            abiItem: expect.anything(),
            errorName: "ProvenanceLeafMismatch",
            args: [expected, claimed],
        });
        expect(skip.carried.claims).toEqual([PLAIN_CLAIM, ATTRIBUTING_CLAIM]);
    });

    it("one use per (process, seller): a claim naming the process design replaces one naming none, and a repeat adds nothing", async () => {
        const otherSeller: SequencerUsageClaim = { order: SECOND, provenance: null };
        const sameSeller: SequencerUsageClaim = { order: { ...FIRST, salt: "9", running_total: "700" }, provenance: null };
        const rootPlain: SequencerUsageClaim = { order: ROOT, provenance: null };
        const client = stubClient([
            skippedLog(5n, SKIP_TX, 7n),
            operationsLog(5n, SKIP_TX, 7n, concatHex([
                claimEntry(rootPlain), claimEntry(PLAIN_CLAIM), claimEntry(otherSeller), claimEntry(sameSeller), claimEntry(ATTRIBUTING_CLAIM), claimEntry(ATTRIBUTING_CLAIM),
            ])),
        ]);
        const [skip] = await fetchSkippedBatchUses(client, VERIFIER, { fromBlock: 0n, toBlock: 10n });
        expect(skip.carried.claims).toHaveLength(6);
        expect(skip.carried.uses).toEqual([
            { processDesignHash: rep("92", 32), processId: rootProcess, seller: ROOT.seller },
            { processDesignHash: ZERO, processId: PROCESS, seller: FIRST.seller },
            { processDesignHash: ZERO, processId: PROCESS, seller: SECOND.seller },
        ]);
    });

    it("two batches landed in one transaction: each skipped batch is paired with the BatchOperations log of its own batch id", async () => {
        const OTHER = concatHex([commitEntry(FIRST), claimEntry(PLAIN_CLAIM)]);
        const client = stubClient([
            skippedLog(8n, ROUTED_TX, 9n, 0),
            skippedLog(9n, ROUTED_TX, 9n, 2),
            operationsLog(9n, ROUTED_TX, 9n, OTHER, 4, 3),
            operationsLog(8n, ROUTED_TX, 9n, STREAM, 3, 1),
        ]);
        const skipped = await fetchSkippedBatchUses(client, VERIFIER, { fromBlock: 0n, toBlock: 10n });
        expect(skipped.map((s) => [s.batchId, s.carried.period, s.carried.claims.length])).toEqual([[8n, 3, 2], [9n, 4, 1]]);
    });

    it("a skipped batch that carried no usage claim gives an empty list, never an absent one", async () => {
        const client = stubClient([skippedLog(4n, SKIP_TX, 7n), operationsLog(4n, SKIP_TX, 7n, concatHex([commitEntry(FIRST)]))]);
        const [skip] = await fetchSkippedBatchUses(client, VERIFIER, { fromBlock: 0n, toBlock: 10n });
        expect(skip.carried).toEqual({ period: 3, provenanceLeaf: PROVENANCE_LEAF_KEY, claims: [], uses: [] });
    });

    it("refuses a skipped batch whose stream does not decode, and one whose BatchOperations log the node did not return", async () => {
        await expect(
            fetchSkippedBatchUses(stubClient([skippedLog(6n, SKIP_TX, 7n), operationsLog(6n, SKIP_TX, 7n, "0x06")]), VERIFIER, { fromBlock: 0n, toBlock: 10n }),
        ).rejects.toThrow(/unknown stream tag 0x06/);
        await expect(
            fetchSkippedBatchUses(stubClient([skippedLog(7n, SKIP_TX, 7n), operationsLog(7n, LANDED_TX, 7n, STREAM)]), VERIFIER, { fromBlock: 0n, toBlock: 10n }),
        ).rejects.toThrow(/no BatchOperations log/);
    });

    it("asks the node for the two events only, from the block it is given, and requires a start block", async () => {
        const client = stubClient([]);
        await fetchSkippedBatchUses(client, VERIFIER, { fromBlock: 100n, toBlock: 125n, chunkSize: 10n });
        expect(client.getLogs).toHaveBeenCalledTimes(3);
        const first = (client.getLogs as ReturnType<typeof vi.fn>).mock.calls[0][0] as { fromBlock: bigint; toBlock: bigint; events: { name: string }[] };
        expect([first.fromBlock, first.toBlock]).toEqual([100n, 109n]);
        expect(first.events.map((e) => e.name).sort()).toEqual(["BatchAccrualSkipped", "BatchOperations"]);
        const params = { toBlock: 10n } as unknown as Parameters<typeof fetchSkippedBatchUses>[2];
        await expect(fetchSkippedBatchUses(stubClient([]), VERIFIER, params)).rejects.toThrow(/fromBlock/);
    });
});
