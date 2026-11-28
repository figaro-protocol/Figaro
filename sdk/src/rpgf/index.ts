/**
 * The designer rewards, mirrored off chain — the reference implementation of
 * `sdk/src/rpgf/formula.json`.
 *
 * There is NOTHING TO POST here. `UsageCounter` counts each resolved process
 * on chain as one use of the one process design its first order names, and
 * `RpgfMinter` pays each closed period from those already-final numbers. This
 * module MIRRORS that arithmetic so a reader can display it, predict a claim,
 * or verify that what the chain holds is exactly what the rules produce —
 * never so that an answer can be asserted to the chain. Deterministic integer
 * arithmetic (no floats anywhere); `icbrt` matches `UsageCounter.icbrt` value
 * for value.
 *
 * Counting: `fetchUsageRecords` (`UsageRecorded` logs) → `computeUsageAccruals`
 * (pure). Paying: `finalizeRpgfPeriods` (pure, `RpgfMinter._finalizeThrough`:
 * the ceiling, the maximum release and the carry) → `computeRpgfAllocations`
 * (pure, `RpgfMinter._entitlement`). Recording: `buildUsageClaim` /
 * `buildProcessUsageClaims` build what a direct `recordUse` and the batch
 * path's relay take; `usageDeferral` says which seller the counter's
 * seasoning gate refuses today.
 */

import type { Address, Hex, PublicClient } from "viem";
import { BATCH_VERIFIER_ABI, MEMBERS_REGISTRY_ABI, PROCESS_REGISTRY_ABI, RPGF_MINTER_ABI, USAGE_COUNTER_ABI } from "../abis.js";
import type { Agreement } from "../agreement.js";
import { PROVENANCE_LEAF_KEY, buildProvenanceInclusionProof } from "../agreement.js";
import { decodeLogs, fetchLogsChunked } from "../events.js";
import { computeCommitmentProcessId } from "../commitments.js";
import { usageClaimsOfOperationStream } from "../operationStream.js";
import type { SequencerUsageClaim } from "../agent/sequencer.js";
import { toSequencerCommitment } from "../agent/sequencer.js";
import type { Commitment } from "../types.js";
import formula from "./formula.json" with { type: "json" };

// ── Formula constants — derived from the canonical spec, never
//    restated in code. ─────────────────────────────────────────────────

export const RPGF_FORMULA = formula;
/** The fixed-point scale inside the cube root (10^18). */
export const RPGF_SCORE_SCALE = BigInt(formula.parameters.scoreScale);
/** `UsageCounter.PERIOD_COUNT`: the period index is one byte, so 256
 *  periods. How long each lasts and when the first opens are the
 *  deployment's (`genesis()`, `periodLength()`), read from the chain. */
export const RPGF_PERIOD_COUNT: number = formula.parameters.periodCount;
/** `UsageCounter.minSellers` — the minimum-support floor: a process design
 *  scores zero in a period until this many DISTINCT STAKED, SEASONED SELLERS
 *  were counted under it there. Reference value; the live one is on chain. */
export const RPGF_MIN_SELLERS = BigInt(formula.parameters.minSellers);

const ZERO_HASH: Hex = `0x${"00".repeat(32)}`;

// ── Integer math ─────────────────────────────────────────────────────

/** Floor cube root over non-negative bigints (binary search). Mirrors
 *  `UsageCounter.icbrt` exactly. The Solidity side clamps its search ceiling to
 *  floor(cbrt(2^256 - 1)) so its cube cannot overflow; bigints have no such
 *  limit, so the two agree for every input the chain can represent. (The
 *  Solidity ceiling was once floor(cbrt(2^64 - 1)) and the two
 *  DISAGREED for every score above `c * d^2 >= 19` — the on-chain value
 *  saturated. If you are changing either side, the invariant is that both are
 *  the true floor cube root; test the property, never a bounded domain.) */
export function icbrt(n: bigint): bigint {
    if (n < 0n) throw new Error("icbrt: negative input");
    if (n < 8n) return n > 0n ? 1n : 0n;
    let lo = 1n;
    let hi = 1n << (BigInt(n.toString(2).length) / 3n + 1n);
    while (lo < hi) {
        const mid = (lo + hi + 1n) >> 1n;
        if (mid * mid * mid <= n) lo = mid;
        else hi = mid - 1n;
    }
    return lo;
}

/** `icbrt(c * d^2 * 10^18)` above the minimum-support floor, else 0 —
 *  `UsageCounter._score`. Breadth (distinct staked sellers) weighs twice as
 *  heavily as volume (processes); below `minSellers` distinct sellers nothing
 *  scores (counting still accrues — the score springs whole at the floor).
 *  `minSellers` is the deployment's floor, `UsageCounter.minSellers()` read
 *  from the chain: an immutable each deployment sets, so no default stands
 *  in for it. */
export function usageScore(c: bigint, d: bigint, minSellers: bigint): bigint {
    if (typeof minSellers !== "bigint") {
        throw new Error("usageScore: minSellers is required; read UsageCounter.minSellers() from the chain");
    }
    if (c === 0n || d < minSellers || d === 0n) return 0n;
    return icbrt(c * d * d * RPGF_SCORE_SCALE);
}

// ── Usage records (the counter's event stream) ───────────────────────

/** One `UsageCounter.UsageRecorded` log, from either path — a direct
 *  `recordUse` or a proved batch emits the same event: one seller of one
 *  process counted under the process design the process is attributed to.
 *  `c`, `d` and `score` are the process design's running values AFTER the
 *  count; the mirror recomputes them, so a divergence is visible without a
 *  second data source. */
export interface UsageRecord {
    blockNumber: bigint;
    logIndex: number;
    processDesignHash: Hex;
    period: number;
    processId: Hex;
    /** The counted order's seller (live-staked and seasoned when counted). */
    seller: Address;
    c: bigint;
    d: bigint;
    score: bigint;
}

/** A process design's tally in one period — `UsageCounter.accrualOf`. */
export interface UsageAccrual {
    c: bigint;
    d: bigint;
    score: bigint;
}

/** A process design's ONE tally in a period, path-blind: a use counts the
 *  same whether its process resolved through `FigaroCore` or in a proved
 *  batch. `score` is what `UsageCounter.scoreOf` returns — the only figure a
 *  reward calculation may divide by. */
export interface ProcessDesignAccrual extends UsageAccrual {
    processDesignHash: Hex;
}

/** One period's accrual state — every process design's tally, filed under
 *  its lowercased hash, plus the period total, mirroring `totalScoreIn`. */
export interface UsagePeriodAccrual {
    byProcessDesign: Map<string, ProcessDesignAccrual>;
    totalScore: bigint;
}

/** Replay the counter's counting rules over a record stream
 *  (`UsageCounter._refusal`, `_count`): a seller of a process counts ONCE
 *  EVER (`sellerCounted`); a process is ONE use of its process design,
 *  counted in the period its first seller is counted in, and belongs to that
 *  period whole, so a seller of it met in a later period adds nothing
 *  (`processUse`); breadth is the distinct sellers counted under the process
 *  design in the period (`sellerSeen`); the score is `usageScore`. Records are
 *  replayed in (blockNumber, logIndex) order, the order the chain applied
 *  them in. The chain's own stream never carries a refused count, so the
 *  replay refuses only what a repeated or reordered input would add.
 *  `minSellers` is the deployment's `UsageCounter.minSellers()`. */
export function computeUsageAccruals(
    records: readonly UsageRecord[],
    minSellers: bigint,
): Map<number, UsagePeriodAccrual> {
    if (typeof minSellers !== "bigint") {
        throw new Error("computeUsageAccruals: minSellers is required; read UsageCounter.minSellers() from the chain");
    }
    const sorted = [...records].sort((a, b) =>
        a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
    );

    const periods = new Map<number, UsagePeriodAccrual>();
    const sellerCounted = new Set<string>(); // processId|seller (GLOBAL)
    const processPeriod = new Map<string, number>(); // processId → the period of its use (GLOBAL)
    const sellerSeen = new Set<string>(); // design|period|seller

    for (const record of sorted) {
        const design = record.processDesignHash.toLowerCase() as Hex;
        const processId = record.processId.toLowerCase();
        const seller = record.seller.toLowerCase();

        const usedIn = processPeriod.get(processId);
        if (usedIn !== undefined && usedIn !== record.period) continue; // AlreadyCounted
        const counted = `${processId}|${seller}`;
        if (sellerCounted.has(counted)) continue; // AlreadyCounted
        sellerCounted.add(counted);

        const seen = `${design}|${record.period}|${seller}`;
        const firstSeller = !sellerSeen.has(seen);
        sellerSeen.add(seen);
        const newUse = usedIn === undefined;
        if (newUse) processPeriod.set(processId, record.period);

        const period = periods.get(record.period) ?? { byProcessDesign: new Map<string, ProcessDesignAccrual>(), totalScore: 0n };
        const entry = period.byProcessDesign.get(design) ?? { processDesignHash: record.processDesignHash, c: 0n, d: 0n, score: 0n };
        if (newUse) entry.c += 1n;
        if (firstSeller) entry.d += 1n;
        const updated = usageScore(entry.c, entry.d, minSellers);
        period.totalScore = period.totalScore + updated - entry.score;
        entry.score = updated;
        period.byProcessDesign.set(design, entry);
        periods.set(record.period, period);
    }
    return periods;
}

// ── How much a period releases (RpgfMinter._finalizeThrough, mirrored) ──

/** `RpgfMinter._allocate`: `min(budget, maxRelease, ceiling · totalScore)`,
 *  zero when either factor is zero. */
export function allocateRpgfPeriod(budget: bigint, ceiling: bigint, totalScore: bigint, maxRelease: bigint): bigint {
    const cap = budget < maxRelease ? budget : maxRelease;
    if (ceiling === 0n || totalScore === 0n) return 0n;
    const ask = ceiling * totalScore;
    return ask > cap ? cap : ask;
}

/** `RpgfMinter._nextCeiling`: the ceiling after a period that allocated
 *  `allocated` of a total score `totalScore` under `present` —
 *  `max(present / stepDivisor, min(present, ⌊allocated / totalScore⌋))`,
 *  never below one, and `present` unchanged when `totalScore` is zero.
 *  `stepDivisor` is the minter's `CEILING_STEP_DIVISOR()`, read from the
 *  chain. */
export function nextRpgfCeiling(present: bigint, allocated: bigint, totalScore: bigint, stepDivisor: bigint): bigint {
    if (totalScore === 0n) return present;
    const realized = allocated / totalScore;
    let next = realized < present ? realized : present;
    const floor = present / stepDivisor;
    if (next < floor) next = floor;
    return next === 0n ? 1n : next;
}

/** Where a walk of the minter starts: periods `0 … finalizedThrough − 1`
 *  are final, and the next is allocated from `carry` under `ceiling`
 *  (`RpgfMinter.finalizedThrough()`, `carry()`, `ceiling()`). */
export interface RpgfFinalizationStart {
    finalizedThrough: number;
    carry: bigint;
    ceiling: bigint;
}

/** The minter's fixed rule: `maxRelease()` and `CEILING_STEP_DIVISOR()`. */
export interface RpgfReleaseRule {
    maxRelease: bigint;
    ceilingStepDivisor: bigint;
}

/** One period as it is finalized — the fields of `RpgfMinter.PeriodFinalized`:
 *  the allocation, the total score it divides, what rolls on, the ceiling
 *  the period was allocated under and the ceiling the next period gets. */
export interface RpgfPeriodFinalization {
    periodId: number;
    alloc: bigint;
    totalScore: bigint;
    carry: bigint;
    periodCeiling: bigint;
    nextCeiling: bigint;
}

/**
 * Walk the minter's rule over periods not yet final, as
 * `RpgfMinter._finalizeThrough` writes them and `allocation` simulates them:
 * each period's budget is its own scheduled amount (`amountOf`) plus the
 * carry; it allocates `allocateRpgfPeriod` under the present ceiling, what it
 * does not allocate rolls on, and the ceiling steps by `nextRpgfCeiling`.
 * `periods[i]` is period `start.finalizedThrough + i`: its `amount` is the
 * minter's `amountOf`, its `totalScore` the counter's `totalScoreIn`. Pure.
 */
export function finalizeRpgfPeriods(
    start: RpgfFinalizationStart,
    rule: RpgfReleaseRule,
    periods: readonly { amount: bigint; totalScore: bigint }[],
): RpgfPeriodFinalization[] {
    let carry = start.carry;
    let ceiling = start.ceiling;
    return periods.map(({ amount, totalScore }, i) => {
        const budget = amount + carry;
        const alloc = allocateRpgfPeriod(budget, ceiling, totalScore, rule.maxRelease);
        carry = budget - alloc;
        const nextCeiling = nextRpgfCeiling(ceiling, alloc, totalScore, rule.ceilingStepDivisor);
        const out = { periodId: start.finalizedThrough + i, alloc, totalScore, carry, periodCeiling: ceiling, nextCeiling };
        ceiling = nextCeiling;
        return out;
    });
}

// ── The payout (RpgfMinter.claim, mirrored) ──────────────────────────

/** What one designer can claim from a period — mirrors `Claimed`. */
export interface RpgfAllocation {
    account: Address;
    amount: bigint;
    /** The designer's summed score for the period. */
    score: bigint;
    /** The process designs the score sums: the list `RpgfMinter.claim`
     *  names, duplicate-free. */
    processDesigns: Hex[];
}

/** Every designer's share of a period: `⌊allocated · score / total⌋` over
 *  the process designs it is designer of record of, as one `claim` call
 *  naming them all pays (`RpgfMinter._entitlement`). `allocated` is the
 *  period's allocation — `RpgfMinter.alloc(p)` once final, else the walk of
 *  `finalizeRpgfPeriods`. `designerOf` maps a process design's lowercased
 *  hash to its designer of record with a LIVE stake (`ProcessRegistry`'s
 *  `registeredBy`, its deposit not withdrawn; the claimant's member stake is
 *  read on chain too); a process design with none stays in the denominator,
 *  exactly as on chain. */
export function computeRpgfAllocations(
    period: UsagePeriodAccrual,
    designerOf: ReadonlyMap<string, Address>,
    allocated: bigint,
): RpgfAllocation[] {
    if (period.totalScore === 0n) return [];
    const wallets = new Map<Address, { score: bigint; processDesigns: Hex[] }>();
    for (const [key, accrual] of period.byProcessDesign) {
        const designer = designerOf.get(key);
        if (!designer || accrual.score === 0n) continue;
        const account = designer.toLowerCase() as Address;
        const wallet = wallets.get(account) ?? { score: 0n, processDesigns: [] };
        wallet.score += accrual.score;
        wallet.processDesigns.push(accrual.processDesignHash);
        wallets.set(account, wallet);
    }
    const allocations: RpgfAllocation[] = [];
    for (const [account, { score, processDesigns }] of wallets) {
        const amount = (allocated * score) / period.totalScore;
        if (amount === 0n) continue;
        allocations.push({ account, amount, score, processDesigns });
    }
    return allocations.sort((a, b) => (a.account < b.account ? -1 : 1));
}

// ── Chain fetchers ───────────────────────────────────────────────────

const byChainOrder = <T extends { blockNumber: bigint; logIndex: number }>(a: T, b: T) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1;

/** Fetch the counter's `UsageRecorded` stream over `[0, toBlock]`, in
 *  (blockNumber, logIndex) order. `chunkSize` overrides
 *  `DEFAULT_LOG_CHUNK_SIZE` for providers with a different (or no)
 *  block-range cap — see `fetchLogsChunked` (../events.ts). */
export async function fetchUsageRecords(
    client: PublicClient,
    usageCounter: Address,
    toBlock: bigint,
    chunkSize?: bigint,
): Promise<UsageRecord[]> {
    const logs = await fetchLogsChunked(client, { address: usageCounter, fromBlock: 0n, toBlock, chunkSize });
    return decodeLogs(logs, USAGE_COUNTER_ABI)
        .filter((d) => d.eventName === "UsageRecorded")
        .map(({ args: a, log, at }) => ({
            blockNumber: log.blockNumber ?? 0n,
            logIndex: at.logIndex,
            processDesignHash: a.processDesignHash as Hex,
            period: Number(a.period),
            processId: a.processId as Hex,
            seller: a.seller as Address,
            c: a.c as bigint,
            d: a.d as bigint,
            score: a.score as bigint,
        }))
        .sort(byChainOrder);
}

/** One `UsageCounter.ProcessAttributed` log: the process design a process's
 *  first order named, proved through its provenance leaf, on either path.
 *  It is written once and never changes, and it stands even when the count
 *  of that order's seller was refused (a seller or a process design not yet
 *  seasoned), so it names processes no `UsageRecorded` names yet. */
export interface ProcessAttribution {
    blockNumber: bigint;
    logIndex: number;
    processId: Hex;
    processDesignHash: Hex;
}

/** Fetch the counter's `ProcessAttributed` stream over `[0, toBlock]`, in
 *  chain order. */
export async function fetchProcessAttributions(
    client: PublicClient,
    usageCounter: Address,
    toBlock: bigint,
    chunkSize?: bigint,
): Promise<ProcessAttribution[]> {
    const logs = await fetchLogsChunked(client, { address: usageCounter, fromBlock: 0n, toBlock, chunkSize });
    return decodeLogs(logs, USAGE_COUNTER_ABI)
        .filter((d) => d.eventName === "ProcessAttributed")
        .map(({ args: a, log, at }) => ({
            blockNumber: log.blockNumber ?? 0n,
            logIndex: at.logIndex,
            processId: a.processId as Hex,
            processDesignHash: a.processDesignHash as Hex,
        }))
        .sort(byChainOrder);
}

const PERIOD_FINALIZED_EVENT = RPGF_MINTER_ABI.find(
    (i): i is Extract<(typeof RPGF_MINTER_ABI)[number], { type: "event"; name: "PeriodFinalized" }> =>
        i.type === "event" && i.name === "PeriodFinalized",
)!;

/** Every period the minter has finalized, in period order, each with the
 *  ceiling it was allocated under and the next one — read from its
 *  `PeriodFinalized` events, the only place a past period's ceiling is held
 *  (the minter stores the present `ceiling()` alone). `fromBlock` is required:
 *  a scan starts at the deployment's `deploymentBlock`. A failed read throws. */
export async function fetchPeriodFinalizations(
    client: PublicClient,
    rpgfMinter: Address,
    params: { fromBlock: bigint; toBlock: bigint | "latest"; chunkSize?: bigint },
): Promise<RpgfPeriodFinalization[]> {
    if (typeof params.fromBlock !== "bigint") {
        throw new Error("fetchPeriodFinalizations: fromBlock is required; start at the deployment's deploymentBlock");
    }
    const logs = await fetchLogsChunked(client, {
        address: rpgfMinter,
        events: [PERIOD_FINALIZED_EVENT],
        fromBlock: params.fromBlock,
        toBlock: params.toBlock,
        chunkSize: params.chunkSize,
    });
    return decodeLogs(logs, RPGF_MINTER_ABI)
        .filter((d) => d.eventName === "PeriodFinalized")
        .map(({ args: a }) => ({
            periodId: Number(a.periodId),
            alloc: a.alloc as bigint,
            totalScore: a.totalScore as bigint,
            carry: a.carry as bigint,
            periodCeiling: a.periodCeiling as bigint,
            nextCeiling: a.nextCeiling as bigint,
        }))
        .sort((x, y) => x.periodId - y.periodId);
}

// ── Uses a batch carried and the counter counted none of ─────────────

/** One use a batch handed to the counter: the verifier's `settleBatch`
 *  argument `usage.uses[i]`, as `UsageCounter.BatchUse` holds it. */
export interface BatchUse {
    /** The process design the process's first order names, on the use proved
     *  through that order; zero on every other use. */
    processDesignHash: Hex;
    processId: Hex;
    seller: Address;
}

/** A batch whose whole call to the counter reverted (`BatchAccrualSkipped`). */
export interface SkippedBatch {
    batchId: bigint;
    /** The `settleBatch` transaction, and the block it landed in. */
    transactionHash: Hex;
    blockNumber: bigint;
    /** The counter's revert data, as the verifier caught it. */
    reason: Hex;
    /** What the batch carried, read from the `BatchOperations` log of the
     *  same transaction and batch id: the period and provenance leaf the
     *  claims were applied under, every usage claim whole, in the wire form
     *  `SequencerClient.submitUsageClaim` sends, and the uses the guest
     *  derived from them. Always present: a batch with no claim carries
     *  empty lists. */
    carried: { period: number; provenanceLeaf: Hex; claims: SequencerUsageClaim[]; uses: BatchUse[] };
}

const BATCH_ACCRUAL_SKIPPED_EVENT = BATCH_VERIFIER_ABI.find(
    (i): i is Extract<(typeof BATCH_VERIFIER_ABI)[number], { type: "event"; name: "BatchAccrualSkipped" }> =>
        i.type === "event" && i.name === "BatchAccrualSkipped",
)!;
const BATCH_OPERATIONS_EVENT = BATCH_VERIFIER_ABI.find(
    (i): i is Extract<(typeof BATCH_VERIFIER_ABI)[number], { type: "event"; name: "BatchOperations" }> =>
        i.type === "event" && i.name === "BatchOperations",
)!;

/**
 * Find every batch the verifier landed with no use counted, and the claims
 * and uses it carried. The verifier resolves a batch whose call to
 * `UsageCounter` reverts whole (a period boundary crossed in flight, no
 * period open yet (`AccrualNotOpen`) or the last one closed (`AccrualClosed`),
 * a provenance leaf mismatch) and emits `BatchAccrualSkipped(batchId,
 * reason)` (`docs/DESIGN_DECISIONS.md` § 19). A call its submitter starved
 * of gas is never among them: the verifier reverts that batch whole
 * (`AccrualStarvedOfGas`), so it lands nothing and no log of it exists. In
 * the same transaction it logs the batch's operation stream in
 * `BatchOperations(batchId, …)`, however the call reached it, and the stream
 * carries each usage claim whole (`usageClaimsOfOperationStream`). So the
 * answer is read from the verifier's logs alone: no transaction is read, and
 * a `settleBatch` call made through another contract is read as a direct one
 * is.
 *
 * Each use stays uncounted and a later batch may prove it again while a
 * period is open; `reason` tells the caller whether sending again can work
 * (`AccrualClosed` is final). Anyone can send each claim in `carried.claims`
 * again with `SequencerClient.submitUsageClaim`, without the agreement.
 * `carried.uses` are the uses the guest derives from those claims
 * (`batchUsesOf`). A use the counter skips one by one inside a call that does
 * not revert (a seller or a process design not live or not yet seasoned, a
 * seller of a process already counted, a process already a use in an earlier
 * period, a process not yet attributed) emits no event, and this reader does
 * not see it; `UsageCounter.sellerCounted` and `processUse` answer for it.
 *
 * `fromBlock` is required: a scan of a deployment starts at its
 * `FigaroDeploymentRecord.deploymentBlock`. The node is asked for the two
 * events only. A failed read throws, as every bulk reader of this SDK does
 * (`fetchLogsChunked`): a partial scan would answer "nothing skipped" for
 * the blocks it lost. A skipped batch whose `BatchOperations` log is absent
 * from the node's answer, or whose stream does not decode, also throws: the
 * verifier emits both in one transaction, so either is the node's error or a
 * stream layout this SDK does not read, never a batch that carried nothing.
 */
export async function fetchSkippedBatchUses(
    client: PublicClient,
    batchVerifier: Address,
    params: { fromBlock: bigint; toBlock: bigint | "latest"; chunkSize?: bigint },
): Promise<SkippedBatch[]> {
    if (typeof params.fromBlock !== "bigint") {
        throw new Error("fetchSkippedBatchUses: fromBlock is required; start at the deployment's deploymentBlock");
    }
    const logs = await fetchLogsChunked(client, {
        address: batchVerifier,
        events: [BATCH_ACCRUAL_SKIPPED_EVENT, BATCH_OPERATIONS_EVENT],
        fromBlock: params.fromBlock,
        toBlock: params.toBlock,
        chunkSize: params.chunkSize,
    });
    const skips: Omit<SkippedBatch, "carried">[] = [];
    const operations = new Map<string, { period: number; provenanceLeaf: Hex; operations: Hex }>();
    const pairKey = (tx: Hex, batchId: bigint) => `${tx.toLowerCase()}:${batchId}`;
    for (const { eventName, args: a, log } of decodeLogs(logs, BATCH_VERIFIER_ABI)) {
        if (!log.transactionHash) continue;
        if (eventName === "BatchAccrualSkipped") {
            skips.push({ batchId: a.batchId as bigint, transactionHash: log.transactionHash, blockNumber: log.blockNumber ?? 0n, reason: a.reason as Hex });
        } else if (eventName === "BatchOperations") {
            operations.set(pairKey(log.transactionHash, a.batchId as bigint), {
                period: a.usagePeriod as number,
                provenanceLeaf: a.provenanceLeaf as Hex,
                operations: a.operations as Hex,
            });
        }
    }
    if (skips.length === 0) return [];
    const chainId = await client.getChainId();
    return skips.map((skip) => {
        const ops = operations.get(pairKey(skip.transactionHash, skip.batchId));
        if (!ops) {
            throw new Error(
                `batch ${skip.batchId} skipped its accrual in ${skip.transactionHash}, and the node returned no BatchOperations log ` +
                    "of that batch in that transaction",
            );
        }
        const claims = usageClaimsOfOperationStream(ops.operations);
        return {
            ...skip,
            carried: { period: ops.period, provenanceLeaf: ops.provenanceLeaf, claims, uses: batchUsesOf(claims, chainId, batchVerifier) },
        };
    });
}

/** The uses the guest derives from `claims` (prover/lib/src/kernel.rs
 *  `apply_usage_claims`): one per (process, seller); a claim naming a process
 *  design takes the place of one naming none for the same pair, and a later
 *  claim for a pair already held adds nothing; the uses naming a process
 *  design come first, then the others, each group in claim order. A first
 *  order's process id is its EIP-712 digest under the verifier's domain. */
function batchUsesOf(claims: SequencerUsageClaim[], chainId: number, batchVerifier: Address): BatchUse[] {
    const attributing: BatchUse[] = [];
    const plain: BatchUse[] = [];
    const seen = new Set<string>();
    for (const claim of claims) {
        const o = claim.order;
        const processId = computeCommitmentProcessId(
            {
                processId: o.process_id,
                buyer: o.buyer,
                seller: o.seller,
                token: o.token,
                payment: BigInt(o.payment),
                runningTotal: BigInt(o.running_total),
                checkoutHash: o.checkout_hash,
                salt: BigInt(o.salt),
                commitDeadline: BigInt(o.commit_deadline),
            },
            chainId,
            batchVerifier,
        );
        const use: BatchUse = { processDesignHash: claim.provenance?.process_design_hash ?? ZERO_HASH, processId, seller: o.seller };
        const key = `${processId.toLowerCase()}|${o.seller.toLowerCase()}`;
        const names = use.processDesignHash.toLowerCase() !== ZERO_HASH;
        if (!seen.has(key)) {
            seen.add(key);
            (names ? attributing : plain).push(use);
        } else if (names) {
            const i = plain.findIndex((u) => `${u.processId.toLowerCase()}|${u.seller.toLowerCase()}` === key);
            if (i >= 0) {
                plain.splice(i, 1);
                attributing.push(use);
            }
        }
    }
    return [...attributing, ...plain];
}

// ── Usage claims: the first order names the process design ───────────

/** What the pure builder needs from chain. Fetch with `fetchUsageClaimContext`. */
export interface UsageClaimContext {
    /** `UsageCounter.provenanceLeaf()` — the reserved leaf key the counter
     *  reproduces a first order's provenance under. The agreement format
     *  fixes it (`PROVENANCE_LEAF_KEY`); it is read from the deployment being
     *  called so a counter that disagrees is refused before anything is
     *  sent. */
    provenanceLeaf: Hex;
}

/** True for an order that is its process's first: its SIGNED `processId` is
 *  zero, and the process's id is derived from it. */
function isFirstOrder(order: Commitment): boolean {
    return order.processId.toLowerCase() === ZERO_HASH;
}

/**
 * The usage claim of one resolved order, in the wire form both paths take
 * (`recordUseArgs` gives the direct call's arguments). PURE.
 *
 * A process's FIRST order (signed `processId` zero) whose agreement names a
 * provenance (`Agreement.provenance`: the registered agreement it
 * instantiated and the process design) carries that provenance and the
 * provenance leaf's proof under the signed `checkoutHash`: its record
 * attributes the process to the process design, once. Every other order
 * carries none, and is counted under the attribution the counter stored.
 *
 * Throws when the counter's provenance leaf is not the format's (every
 * attribution against it would fail), and when the first order's provenance
 * does not build.
 */
export function buildUsageClaim(order: Commitment, agreement: Agreement, context: UsageClaimContext): SequencerUsageClaim {
    if (context.provenanceLeaf.toLowerCase() !== PROVENANCE_LEAF_KEY.toLowerCase()) {
        throw new Error(
            `the counter's provenance leaf ${context.provenanceLeaf} is not the agreement format's ` +
            `${PROVENANCE_LEAF_KEY}: every attribution against it would fail`,
        );
    }
    const wireOrder = toSequencerCommitment(order);
    if (!isFirstOrder(order) || agreement.provenance === undefined) return { order: wireOrder, provenance: null };
    const { agreementHash, processDesignHash } = agreement.provenance;
    const { proof } = buildProvenanceInclusionProof(agreement);
    return {
        order: wireOrder,
        provenance: { agreement_hash: agreementHash, process_design_hash: processDesignHash, inclusion_proof: proof },
    };
}

/** One order of a resolved process, as {@link buildUsageClaim} reads it. */
export interface UsageClaimOrder {
    commitment: Commitment;
    agreement: Agreement;
    context: UsageClaimContext;
}

/**
 * The usage claims of a resolved process's orders: ONE for each seller, since
 * the counter counts a seller of a process once ever. The first order's claim
 * comes first, so the process is attributed before any other seller is
 * counted under it; a seller's claim goes through the first order when it is
 * that seller's, else through its first order given. An order whose claim
 * does not build contributes none, and `refuse` is told why; the other orders
 * go on.
 */
export function buildProcessUsageClaims<O extends UsageClaimOrder>(
    orders: readonly O[],
    refuse: (order: O, reason: string) => void,
): { order: O; claim: SequencerUsageClaim }[] {
    const sorted = [...orders.filter((o) => isFirstOrder(o.commitment)), ...orders.filter((o) => !isFirstOrder(o.commitment))];
    const seen = new Set<string>();
    const out: { order: O; claim: SequencerUsageClaim }[] = [];
    for (const order of sorted) {
        const seller = order.commitment.seller.toLowerCase();
        if (seen.has(seller)) continue;
        let claim: SequencerUsageClaim;
        try {
            claim = buildUsageClaim(order.commitment, order.agreement, order.context);
        } catch (error) {
            refuse(order, error instanceof Error ? error.message : String(error));
            continue;
        }
        seen.add(seller);
        out.push({ order, claim });
    }
    return out;
}

/** `UsageCounter.recordUse`'s arguments for `claim`, sent with the SIGNED
 *  commitment `order` (the counter re-hashes it): the provenance's agreement,
 *  process design and proof, or zero, zero and an empty proof. */
export function recordUseArgs(order: Commitment, claim: SequencerUsageClaim): readonly [Commitment, Hex, Hex, Hex[]] {
    const p = claim.provenance;
    return p === null ? [order, ZERO_HASH, ZERO_HASH, []] : [order, p.agreement_hash, p.process_design_hash, p.inclusion_proof];
}

/**
 * Read the chain fact `buildUsageClaim` needs: the counter's provenance leaf
 * key. One read per counter serves every order resolved against it.
 */
export async function fetchUsageClaimContext(
    client: PublicClient,
    usageCounter: Address,
): Promise<UsageClaimContext> {
    const provenanceLeaf = await client.readContract({ address: usageCounter, abi: USAGE_COUNTER_ABI, functionName: "provenanceLeaf" }) as Hex;
    return { provenanceLeaf };
}

// ── Seasoning: a use not yet countable is deferred ───────────────────

/** The chain facts the counter's seasoning gate reads at a count
 *  (`UsageCounter._refusal`): the chain's time, its `seasoning()`, each
 *  seller's `MembersRegistry.liveSince` (filed under the lowercased address;
 *  zero or absent is no live stake), and the process design's
 *  `ProcessRegistry.bindings(..).registeredAt` when the process design is
 *  known. */
export interface UsageSeasoning {
    now: bigint;
    seasoning: bigint;
    liveSince: ReadonlyMap<string, bigint>;
    processDesignRegisteredAt?: bigint;
}

/** Why a seller's count is refused today and may be accepted later. */
export type UsageDeferralReason = "process-design-not-seasoned" | "seller-not-seasoned" | "seller-not-staked";

/** A seller whose count the counter refuses today. `countableAt` is the
 *  chain time from which the gate lets it through, when one is known; a
 *  seller with no live stake has none, since a stake made later starts its
 *  own wait. */
export interface UsageDeferral {
    seller: Address;
    reason: UsageDeferralReason;
    countableAt?: bigint;
}

/** Whether the counter's seasoning gates refuse `seller`'s count today, read
 *  in the counter's own order: the process design's registration first, then
 *  the seller's member stake. Undefined when both have stood the seasoning
 *  time. Pure. */
export function usageDeferral(seller: Address, s: UsageSeasoning): UsageDeferral | undefined {
    const since = s.liveSince.get(seller.toLowerCase()) ?? 0n;
    const designAt = s.processDesignRegisteredAt !== undefined && s.processDesignRegisteredAt !== 0n
        ? s.processDesignRegisteredAt + s.seasoning
        : undefined;
    const sellerAt = since !== 0n ? since + s.seasoning : undefined;
    if (designAt !== undefined && designAt > s.now) {
        if (since === 0n) return { seller, reason: "process-design-not-seasoned" };
        return { seller, reason: "process-design-not-seasoned", countableAt: sellerAt! > designAt ? sellerAt : designAt };
    }
    if (sellerAt === undefined) return { seller, reason: "seller-not-staked" };
    if (sellerAt > s.now) return { seller, reason: "seller-not-seasoned", countableAt: sellerAt };
    return undefined;
}

/** Read the facts `usageDeferral` takes, from the counter a use would be
 *  counted by: its `seasoning()`, the members registry and process registry
 *  it names, each seller's `liveSince`, the process design's `registeredAt`
 *  when `processDesignHash` is given and not zero, and the latest block's
 *  time. */
export async function fetchUsageSeasoning(
    client: PublicClient,
    usageCounter: Address,
    sellers: readonly Address[],
    processDesignHash?: Hex,
): Promise<UsageSeasoning> {
    const [seasoning, members, processDesigns, block] = await Promise.all([
        client.readContract({ address: usageCounter, abi: USAGE_COUNTER_ABI, functionName: "seasoning" }) as Promise<bigint>,
        client.readContract({ address: usageCounter, abi: USAGE_COUNTER_ABI, functionName: "members" }) as Promise<Address>,
        client.readContract({ address: usageCounter, abi: USAGE_COUNTER_ABI, functionName: "processDesigns" }) as Promise<Address>,
        client.getBlock({ blockTag: "latest" }),
    ]);
    const unique = [...new Set(sellers.map((s) => s.toLowerCase()))] as Address[];
    const since = await Promise.all(unique.map((seller) =>
        client.readContract({ address: members, abi: MEMBERS_REGISTRY_ABI, functionName: "liveSince", args: [seller] }) as Promise<bigint>));
    let processDesignRegisteredAt: bigint | undefined;
    if (processDesignHash !== undefined && processDesignHash.toLowerCase() !== ZERO_HASH) {
        const binding = await client.readContract({ address: processDesigns, abi: PROCESS_REGISTRY_ABI, functionName: "bindings", args: [processDesignHash] }) as readonly [Address, bigint, boolean, string];
        processDesignRegisteredAt = BigInt(binding[1]);
    }
    return {
        now: block.timestamp,
        seasoning: BigInt(seasoning),
        liveSince: new Map(unique.map((seller, i) => [seller, BigInt(since[i])])),
        ...(processDesignRegisteredAt !== undefined ? { processDesignRegisteredAt } : {}),
    };
}
