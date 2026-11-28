import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { concatHex, encodeAbiParameters, encodeEventTopics, encodePacked, getAddress, keccak256, type Address, type Hex, type Log, type PublicClient } from "viem";
import {
    computeRpgfAllocations,
    computeUsageAccruals,
    finalizeRpgfPeriods,
    allocateRpgfPeriod,
    nextRpgfCeiling,
    icbrt,
    usageScore,
    usageDeferral,
    recordUseArgs,
    RPGF_SCORE_SCALE,
    RPGF_MIN_SELLERS,
    RPGF_PERIOD_COUNT,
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
} from "../src/rpgf/index.js";
import { BATCH_VERIFIER_ABI, RPGF_MINTER_ABI, USAGE_COUNTER_ABI } from "../src/abis.js";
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

// ── Integer math ─────────────────────────────────────────────────────

describe("icbrt", () => {
    it("floors exactly around perfect cubes", () => {
        expect(icbrt(0n)).toBe(0n);
        expect(icbrt(1n)).toBe(1n);
        expect(icbrt(7n)).toBe(1n);
        expect(icbrt(8n)).toBe(2n);
        expect(icbrt(26n)).toBe(2n);
        expect(icbrt(27n)).toBe(3n);
        expect(icbrt(10n ** 18n)).toBe(10n ** 6n);
        const big = 123456789n;
        expect(icbrt(big * big * big)).toBe(big);
        expect(icbrt(big * big * big - 1n)).toBe(big - 1n);
    });

    it("agrees with UsageCounter.icbrt on the values the Solidity suite pins", () => {
        // test/rewards/UsageCounterTest.t.sol `test_icbrtMatchesCubes`:
        // icbrt(type(uint256).max) == 48740834812604276470692694. (A prior
        // revision clamped its search at floor(cbrt(2^64-1)) = 2642245, which
        // saturated every score above c * d^2 >= 19; this is the regression.)
        expect(icbrt(2n ** 256n - 1n)).toBe(48740834812604276470692694n);
        expect(icbrt(10n ** 18n)).toBe(10n ** 6n);
        // `test_scoreDoesNotSaturateAtRealUsage`: _score(c, d) = icbrt(c * d^2 * 1e18).
        expect(icbrt(20n * RPGF_SCORE_SCALE)).toBe(2714417n); // _score(5, 2)
        expect(icbrt(10000n * RPGF_SCORE_SCALE)).toBe(21544346n); // _score(100, 10)
    });
});

// The floor a test passes as the deployment's UsageCounter.minSellers(): the
// SDK's reference value, held below to the value the mainnet deploy passes.
const FLOOR = RPGF_MIN_SELLERS;

describe("usageScore", () => {
    it("is zero without both a process and a seller", () => {
        expect(usageScore(0n, 3n, FLOOR)).toBe(0n);
        expect(usageScore(3n, 0n, 1n)).toBe(0n);
    });

    it("weights breadth twice as heavily as volume", () => {
        // c^(1/3) * d^(2/3): doubling d must beat doubling c.
        const moreProcesses = usageScore(6n, 3n, FLOOR);
        const moreSellers = usageScore(3n, 6n, FLOOR);
        expect(moreSellers).toBeGreaterThan(moreProcesses);
    });

    it("is the counter's score on every (c, d) the Solidity suite pins, with the floor off", () => {
        // test/rewards/UsageCounterTest.t.sol: `test_scoreDoesNotSaturateAtRealUsage`
        // pins _score(4, 2), _score(5, 2), _score(100, 10), _score(1000, 50) and
        // _score(10000, 1000); the clause-usage test pins the score of (1, 1) at 1e6.
        const pinned: [bigint, bigint, bigint][] = [
            [1n, 1n, 1_000_000n],
            [4n, 2n, 2_519_842n],
            [5n, 2n, 2_714_417n],
            [100n, 10n, 21_544_346n],
            [1000n, 50n, 135_720_880n],
            [10000n, 1000n, 2_154_434_690n],
        ];
        for (const [c, d, score] of pinned) expect(usageScore(c, d, 1n), `(${c}, ${d})`).toBe(score);
    });

    it("takes the floor from the caller (the chain's UsageCounter.minSellers), never a bundled default", () => {
        const noFloor = undefined as unknown as bigint;
        expect(() => usageScore(10n, 2n, noFloor)).toThrow(/minSellers/);
        expect(() => computeUsageAccruals([record(DESIGN_A, "p1", sellerOf("seller1"))], noFloor)).toThrow(/minSellers/);
    });

    it("floors below minSellers — the minimum-support floor", () => {
        // Below the floor nothing scores; at it the FULL score springs —
        // deferred, never lost. The SDK's reference floor is the one the
        // deploy scripts' one base hands the counter (script/DeployBase.s.sol).
        const deploy = readFileSync(path.resolve(__dirname, "../../script/DeployBase.s.sol"), "utf8");
        const deployed = /uint64 internal constant MIN_SELLERS = (\d+);/.exec(deploy);
        expect(deployed, "the deploy scripts' base states the floor it passes to UsageCounter").not.toBeNull();
        expect(RPGF_MIN_SELLERS).toBe(BigInt(deployed![1]!));
        // UsageCounterTest pins _score(4, 2) = 2519842: under a floor of 3
        // the two sellers score nothing; under a floor of 2 they score it whole.
        expect(usageScore(4n, 2n, 3n)).toBe(0n);
        expect(usageScore(4n, 2n, 2n)).toBe(2_519_842n);
    });
});


// ── The counter's counting rules ─────────────────────────────────────
//
// One kind: a use is a resolved process, counted under the one process
// design its first order names (src/rewards/UsageCounter.sol `_count`).

const DESIGN_A = "0x00000000000000000000000000000000000000000000000000000000000000a1" as Hex;
const DESIGN_B = "0x00000000000000000000000000000000000000000000000000000000000000b2" as Hex;

const DESIGNER_A = "0x1000000000000000000000000000000000000001" as Address;
const DESIGNER_B = "0x2000000000000000000000000000000000000002" as Address;

const seed = (s: string): Hex => `0x${Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64)}` as Hex;
/** A deterministic seller address from a label — the priced identity breadth counts. */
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
    // c/d/score on the event are the chain's own running values; the mirror
    // recomputes them, so the fixtures leave them at zero unless a test cares.
    return {
        blockNumber: 100n,
        logIndex: logCounter++,
        processDesignHash,
        period: 0,
        processId: seed(processId),
        seller,
        c: 0n,
        d: 0n,
        score: 0n,
        ...overrides,
    };
}

describe("computeUsageAccruals", () => {
    it("counts a process as ONE use of its process design, and every seller of it in the breadth", () => {
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pd-1", sellerOf("seller1")),
            record(DESIGN_A, "pd-1", sellerOf("seller2")),
            record(DESIGN_A, "pd-1", sellerOf("seller3")),
        ], 1n);
        expect(accruals.get(0)!.byProcessDesign.get(id(DESIGN_A))!).toEqual({
            processDesignHash: DESIGN_A, c: 1n, d: 3n, score: usageScore(1n, 3n, 1n),
        });
    });

    it("counts a second process as a second use; a seller already seen in the period adds no breadth", () => {
        const s1 = sellerOf("seller1");
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pd-2", s1),
            record(DESIGN_A, "pd-2", sellerOf("seller2")),
            record(DESIGN_A, "pd-3", s1),
            record(DESIGN_A, "pd-3", sellerOf("seller4")),
        ], 1n);
        expect(accruals.get(0)!.byProcessDesign.get(id(DESIGN_A))!).toMatchObject({ c: 2n, d: 3n });
    });

    it("many buyers through one seller are volume, never breadth", () => {
        const s1 = sellerOf("seller1");
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "q1", s1),
            record(DESIGN_A, "q2", s1),
            record(DESIGN_A, "q3", s1),
        ], 1n);
        expect(accruals.get(0)!.byProcessDesign.get(id(DESIGN_A))!).toMatchObject({ c: 3n, d: 1n });
    });

    it("counts a seller of a process once ever: a replay, and a second order of the same seller, add nothing", () => {
        const s1 = sellerOf("seller1");
        const once = computeUsageAccruals([record(DESIGN_A, "p1", s1)], 1n);
        const twice = computeUsageAccruals([record(DESIGN_A, "p1", s1), record(DESIGN_A, "p1", s1)], 1n);
        expect(twice.get(0)!.byProcessDesign.get(id(DESIGN_A))).toEqual(once.get(0)!.byProcessDesign.get(id(DESIGN_A)));
    });

    it("keeps a process whole in the period of its first counted seller: a seller of it in a later period adds nothing", () => {
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pd-4", sellerOf("seller1")),
            record(DESIGN_A, "pd-4", sellerOf("seller2"), { period: 1, blockNumber: 200n }),
        ], 1n);
        expect(accruals.get(0)!.byProcessDesign.get(id(DESIGN_A))!).toMatchObject({ c: 1n, d: 1n });
        expect(accruals.get(1)).toBeUndefined();
    });

    it("a new process in a later period is a use there, and the same seller starts over in its breadth", () => {
        const s1 = sellerOf("seller1");
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pf-0", s1, { period: 0 }),
            record(DESIGN_A, "pf-1", s1, { period: 1, blockNumber: 200n }),
        ], 1n);
        expect(accruals.get(0)!.byProcessDesign.get(id(DESIGN_A))!).toMatchObject({ c: 1n, d: 1n });
        expect(accruals.get(1)!.byProcessDesign.get(id(DESIGN_A))!).toMatchObject({ c: 1n, d: 1n });
    });

    it("keeps each process design's tally apart, and sums the period total over them", () => {
        const accruals = computeUsageAccruals([
            record(DESIGN_A, "pa-1", sellerOf("s1")),
            record(DESIGN_A, "pa-2", sellerOf("s2")),
            record(DESIGN_B, "pb-1", sellerOf("s1")),
        ], 1n);
        const period = accruals.get(0)!;
        expect(period.byProcessDesign.get(id(DESIGN_A))!).toMatchObject({ c: 2n, d: 2n });
        expect(period.byProcessDesign.get(id(DESIGN_B))!).toMatchObject({ c: 1n, d: 1n });
        expect(period.totalScore).toBe(usageScore(2n, 2n, 1n) + usageScore(1n, 1n, 1n));
    });

    it("reproduces the running score the chain emitted", () => {
        // icbrt(1e18) = 1e6 and icbrt(8e18) = 2e6, both exact cubes.
        const emitted = [
            record(DESIGN_A, "ph-0", sellerOf("s1"), { c: 1n, d: 1n, score: 1_000_000n }),
            record(DESIGN_A, "ph-1", sellerOf("s2"), { c: 2n, d: 2n, score: 2_000_000n }),
        ];
        const accrual = computeUsageAccruals(emitted, 1n).get(0)!.byProcessDesign.get(id(DESIGN_A))!;
        expect(accrual).toMatchObject({ c: 2n, d: 2n, score: 2_000_000n });
    });

    it("folds a use from either path into one tally, replayed in (blockNumber, logIndex) order", () => {
        const s1 = sellerOf("seller1");
        const records = Array.from({ length: 5 }, (_, i) => record(DESIGN_A, `pi-${i}`, s1, { blockNumber: BigInt(100 + i) }));
        const forward = computeUsageAccruals(records, 1n).get(0)!;
        const reversed = computeUsageAccruals([...records].reverse(), 1n).get(0)!;
        expect(forward.byProcessDesign.get(id(DESIGN_A))).toMatchObject({ c: 5n, d: 1n, score: usageScore(5n, 1n, 1n) });
        expect(reversed.byProcessDesign.get(id(DESIGN_A))).toEqual(forward.byProcessDesign.get(id(DESIGN_A)));
        expect(reversed.totalScore).toBe(forward.totalScore);
    });

    it("scores nothing below the floor, and the full score springs when it is crossed", () => {
        const below = computeUsageAccruals([
            record(DESIGN_A, "pf-a", sellerOf("s1")),
            record(DESIGN_A, "pf-b", sellerOf("s2")),
        ], FLOOR);
        expect(below.get(0)!.byProcessDesign.get(id(DESIGN_A))!).toMatchObject({ c: 2n, d: 2n, score: 0n });
        expect(below.get(0)!.totalScore).toBe(0n);
        const crossed = computeUsageAccruals([
            record(DESIGN_A, "pf-a", sellerOf("s1")),
            record(DESIGN_A, "pf-b", sellerOf("s2")),
            record(DESIGN_A, "pf-c", sellerOf("s3")),
        ], FLOOR);
        expect(crossed.get(0)!.totalScore).toBe(usageScore(3n, 3n, FLOOR));
    });

    it("the period count is the counter's (src/rewards/UsageCounter.sol PERIOD_COUNT)", () => {
        const counter = readFileSync(path.resolve(__dirname, "../../src/rewards/UsageCounter.sol"), "utf8");
        const declared = /uint256 public constant PERIOD_COUNT = (\d+);/.exec(counter);
        expect(declared, "the counter declares its period count").not.toBeNull();
        expect(RPGF_PERIOD_COUNT).toBe(Number(declared![1]));
    });
});

// ── How much a period releases (RpgfMinter._finalizeThrough, mirrored) ──

const FLORIN = 10n ** 18n;
const RULE = { maxRelease: 100_000_000n * FLORIN, ceilingStepDivisor: 2n };
const R0 = 10n ** 16n;

describe("finalizeRpgfPeriods — the ceiling that sets itself, the maximum release and the carry", () => {
    it("the plan's worked number, to the wei (test/rewards/RpgfMinterTest.t.sol test_theWorkedNumber)", () => {
        const [p0, p1, p2] = finalizeRpgfPeriods({ finalizedThrough: 0, carry: 0n, ceiling: R0 }, RULE, [
            { amount: 45_000_000n * FLORIN, totalScore: 2_080_083n },
            { amount: 45_000_000n * FLORIN, totalScore: 10n ** 10n },
            { amount: 0n, totalScore: 0n },
        ]);
        // Period 0: the ceiling binds, so 20,800.83 florins are paid and the rest rolls over.
        expect(p0).toEqual({
            periodId: 0, alloc: 20_800_830_000_000_000_000_000n, totalScore: 2_080_083n,
            carry: 44_979_199_170_000_000_000_000_000n, periodCeiling: R0, nextCeiling: R0,
        });
        // Period 1: 10,000 units ask 100M, above the effective budget: the budget is shared.
        expect(p1.alloc).toBe(89_979_199_170_000_000_000_000_000n);
        expect(p1.carry).toBe(0n);
        expect(p1.periodCeiling).toBe(R0);
        // The realized rate, 8,997.919917 florins per unit, is period 2's ceiling.
        expect(p1.nextCeiling).toBe(8_997_919_917_000_000n);
        expect(p2.periodCeiling).toBe(8_997_919_917_000_000n);
        // One unit of score (a raw score of 1e6) in period 1 is paid 8,997.919917 florins.
        const accrual: UsagePeriodAccrual = {
            byProcessDesign: new Map([
                [id(DESIGN_A), { processDesignHash: DESIGN_A, c: 1n, d: 3n, score: 1_000_000n }],
                [id(DESIGN_B), { processDesignHash: DESIGN_B, c: 1n, d: 3n, score: 10n ** 10n - 1_000_000n }],
            ]),
            totalScore: 10n ** 10n,
        };
        const [a] = computeRpgfAllocations(accrual, new Map([[id(DESIGN_A), DESIGNER_A]]), p1.alloc);
        expect(a.amount).toBe(8_997_919_917_000_000_000_000n);
    });

    it("the ceiling falls to the realized rate when a period shares its budget", () => {
        const [p] = finalizeRpgfPeriods({ finalizedThrough: 0, carry: 0n, ceiling: R0 }, { maxRelease: 82_500_000n * FLORIN, ceilingStepDivisor: 2n }, [
            { amount: 45_000_000n * FLORIN, totalScore: 6n * 10n ** 9n },
        ]);
        expect(p.alloc).toBe(45_000_000n * FLORIN);
        expect(p.nextCeiling).toBe(7_500_000_000_000_000n);
    });

    it("never falls by more than half in one step, and never rises", () => {
        const [busy, thin] = finalizeRpgfPeriods({ finalizedThrough: 0, carry: 0n, ceiling: R0 }, { maxRelease: 82_500_000n * FLORIN, ceilingStepDivisor: 2n }, [
            { amount: 45_000_000n * FLORIN, totalScore: 10n ** 12n },
            { amount: 60_000_000n * FLORIN, totalScore: 1n },
        ]);
        expect(busy.nextCeiling).toBe(R0 / 2n);
        expect(thin.periodCeiling).toBe(R0 / 2n);
        expect(thin.nextCeiling).toBe(R0 / 2n);
        expect(thin.alloc).toBe(R0 / 2n);
    });

    it("an empty period allocates nothing, rolls its whole budget and leaves the ceiling unchanged", () => {
        const [empty, next] = finalizeRpgfPeriods({ finalizedThrough: 0, carry: 0n, ceiling: R0 }, RULE, [
            { amount: 45_000_000n * FLORIN, totalScore: 0n },
            { amount: 45_000_000n * FLORIN, totalScore: 0n },
        ]);
        expect(empty).toMatchObject({ alloc: 0n, carry: 45_000_000n * FLORIN, periodCeiling: R0, nextCeiling: R0 });
        expect(next.carry).toBe(90_000_000n * FLORIN);
    });

    it("the maximum release binds a period whose budget and ask exceed it", () => {
        const [p] = finalizeRpgfPeriods({ finalizedThrough: 0, carry: 50_000_000n * FLORIN, ceiling: R0 }, { maxRelease: 41_250_000n * FLORIN, ceilingStepDivisor: 2n }, [
            { amount: 45_000_000n * FLORIN, totalScore: 10n ** 13n },
        ]);
        expect(p.alloc).toBe(41_250_000n * FLORIN);
        expect(p.carry).toBe(53_750_000n * FLORIN);
    });

    it("starts from the minter's state: period ids count from finalizedThrough", () => {
        const [p] = finalizeRpgfPeriods({ finalizedThrough: 7, carry: 3n, ceiling: 5n }, RULE, [{ amount: 0n, totalScore: 1n }]);
        expect(p).toEqual({ periodId: 7, alloc: 3n, totalScore: 1n, carry: 0n, periodCeiling: 5n, nextCeiling: 3n });
    });

    it("the ceiling never reaches zero", () => {
        expect(nextRpgfCeiling(1n, 0n, 10n, 2n)).toBe(1n);
        expect(nextRpgfCeiling(3n, 0n, 10n, 2n)).toBe(1n);
        expect(nextRpgfCeiling(R0, 0n, 0n, 2n)).toBe(R0);
    });

    it("allocates min(budget, maxRelease, ceiling × score), never forming a product above the cap", () => {
        expect(allocateRpgfPeriod(10n, 2n ** 255n, 2n ** 255n, 100n)).toBe(10n);
        expect(allocateRpgfPeriod(1000n, 3n, 7n, 100n)).toBe(21n);
        expect(allocateRpgfPeriod(1000n, 3n, 7n, 20n)).toBe(20n);
        expect(allocateRpgfPeriod(1000n, 0n, 7n, 100n)).toBe(0n);
    });

    it("conserves the budget: what is allocated plus what rolls over is what came in", () => {
        let state = { finalizedThrough: 0, carry: 0n, ceiling: R0 };
        let paid = 0n;
        let scheduled = 0n;
        const scores = [0n, 2_080_083n, 10n ** 10n, 3n, 10n ** 14n, 0n, 999_999n];
        for (const [i, totalScore] of scores.entries()) {
            const amount = BigInt(i + 1) * 7_000_000n * FLORIN;
            scheduled += amount;
            const [p] = finalizeRpgfPeriods(state, RULE, [{ amount, totalScore }]);
            expect(p.alloc <= RULE.maxRelease).toBe(true);
            expect(p.alloc <= p.periodCeiling * totalScore).toBe(true);
            expect(p.nextCeiling <= p.periodCeiling && p.nextCeiling >= 1n).toBe(true);
            paid += p.alloc;
            state = { finalizedThrough: p.periodId + 1, carry: p.carry, ceiling: p.nextCeiling };
        }
        expect(paid + state.carry).toBe(scheduled);
    });
});

// ── The payout (RpgfMinter.claim, mirrored) ──────────────────────────

function periodOf(entries: Array<[Hex, bigint]>): UsagePeriodAccrual {
    const byProcessDesign = new Map<string, ProcessDesignAccrual>();
    let totalScore = 0n;
    for (const [processDesignHash, score] of entries) {
        byProcessDesign.set(id(processDesignHash), { processDesignHash, c: 1n, d: 1n, score });
        totalScore += score;
    }
    return { byProcessDesign, totalScore };
}

describe("computeRpgfAllocations", () => {
    it("pays score × allocation / total, summed over a designer's process designs", () => {
        const DESIGN_C = `0x${"c3".repeat(32)}` as Hex;
        const period = periodOf([[DESIGN_A, 50n], [DESIGN_C, 50n], [DESIGN_B, 900n]]);
        const out = computeRpgfAllocations(period, new Map([
            [id(DESIGN_A), DESIGNER_A], [id(DESIGN_C), DESIGNER_A], [id(DESIGN_B), DESIGNER_B],
        ]), 1_000_000n);
        expect(out).toEqual([
            { account: DESIGNER_A.toLowerCase(), amount: 100_000n, score: 100n, processDesigns: [DESIGN_A, DESIGN_C] },
            { account: DESIGNER_B.toLowerCase(), amount: 900_000n, score: 900n, processDesigns: [DESIGN_B] },
        ]);
    });

    it("a process design with no live designer stays in the denominator", () => {
        const out = computeRpgfAllocations(periodOf([[DESIGN_A, 100n], [DESIGN_B, 900n]]), new Map([[id(DESIGN_A), DESIGNER_A]]), 1_000_000n);
        expect(out.map((a) => a.amount)).toEqual([100_000n]);
    });

    it("returns nothing for a period with no score, and floors dust", () => {
        expect(computeRpgfAllocations({ byProcessDesign: new Map(), totalScore: 0n }, new Map(), 1_000n)).toEqual([]);
        const out = computeRpgfAllocations(periodOf([[DESIGN_A, 1n], [DESIGN_B, 2n]]), new Map([[id(DESIGN_A), DESIGNER_A], [id(DESIGN_B), DESIGNER_B]]), 100n);
        expect(out.reduce((sum, x) => sum + x.amount, 0n)).toBeLessThanOrEqual(100n);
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

// ── Chain readers ────────────────────────────────────────────────────

describe("fetchUsageRecords and fetchProcessAttributions — the counter's events", () => {
    const USAGE_COUNTER = "0x000000000000000000000000000000000000f00d" as Address;
    const seller = getAddress("0x00000000000000000000000000000000000005e1");
    const processId = `0x${"9a".repeat(32)}` as Hex;

    const used = (design: Hex, period: number, c: bigint, d: bigint, score: bigint, blockNumber: bigint, logIndex: number): Log => ({
        address: USAGE_COUNTER,
        topics: encodeEventTopics({ abi: USAGE_COUNTER_ABI, eventName: "UsageRecorded", args: { processDesignHash: design, period, processId } }) as [Hex, ...Hex[]],
        data: encodeAbiParameters([{ type: "address" }, { type: "uint64" }, { type: "uint64" }, { type: "uint256" }], [seller, c, d, score]),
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
        const logs = [used(DESIGN_B, 1, 4n, 2n, 2_519_842n, 7n, 0), attributed(DESIGN_A, 5n, 2), used(DESIGN_A, 0, 1n, 1n, 1_000_000n, 5n, 3)];
        const client = { getLogs: vi.fn(async () => logs) } as unknown as PublicClient;
        expect(await fetchUsageRecords(client, USAGE_COUNTER, 10n)).toEqual([
            { blockNumber: 5n, logIndex: 3, processDesignHash: DESIGN_A, period: 0, processId, seller, c: 1n, d: 1n, score: 1_000_000n },
            { blockNumber: 7n, logIndex: 0, processDesignHash: DESIGN_B, period: 1, processId, seller, c: 4n, d: 2n, score: 2_519_842n },
        ]);
        expect(await fetchProcessAttributions(client, USAGE_COUNTER, 10n)).toEqual([
            { blockNumber: 5n, logIndex: 2, processId, processDesignHash: DESIGN_A },
        ]);
    });
});

describe("fetchPeriodFinalizations — each period's ceiling, read from the minter's events", () => {
    const MINTER = "0x000000000000000000000000000000000000beef" as Address;
    const finalized = (periodId: number, fields: [bigint, bigint, bigint, bigint, bigint], blockNumber: bigint, logIndex: number): Log => ({
        address: MINTER,
        topics: encodeEventTopics({ abi: RPGF_MINTER_ABI, eventName: "PeriodFinalized", args: { periodId } }) as [Hex, ...Hex[]],
        data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], fields),
        blockNumber, logIndex, blockHash: null, transactionHash: null, transactionIndex: null, removed: false,
    });

    it("decodes every PeriodFinalized in period order, with the ceiling each period used and the next", async () => {
        const client = {
            getLogs: vi.fn(async () => [
                finalized(1, [89_979_199_170_000_000_000_000_000n, 10n ** 10n, 0n, R0, 8_997_919_917_000_000n], 9n, 0),
                finalized(0, [20_800_830_000_000_000_000_000n, 2_080_083n, 44_979_199_170_000_000_000_000_000n, R0, R0], 8n, 1),
            ]),
        } as unknown as PublicClient;
        expect(await fetchPeriodFinalizations(client, MINTER, { fromBlock: 0n, toBlock: 10n })).toEqual([
            { periodId: 0, alloc: 20_800_830_000_000_000_000_000n, totalScore: 2_080_083n, carry: 44_979_199_170_000_000_000_000_000n, periodCeiling: R0, nextCeiling: R0 },
            { periodId: 1, alloc: 89_979_199_170_000_000_000_000_000n, totalScore: 10n ** 10n, carry: 0n, periodCeiling: R0, nextCeiling: 8_997_919_917_000_000n },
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

    function skippedLog(batchId: bigint, tx: Hex, block: bigint, logIndex = 0): Log {
        return {
            address: VERIFIER,
            topics: encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "BatchAccrualSkipped", args: { batchId } }),
            data: encodeAbiParameters([{ type: "bytes" }], [REASON]),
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
