import { describe, expect, it } from "vitest";
import { preflightFindings } from "@/scripts/drive-live-batch-preflight.mjs";
import { ZERO_ADDRESS } from "@/lib/shared/evm";

// The batch driver's preflight stops a run only on what the trade needs. The
// usage counter's gates (a live, seasoned member stake for the seller; a live,
// seasoned registration for the process design) bear on the count of a use
// alone, never on the trade: on the batch path a count the counter refuses is
// skipped and the batch lands (src/rewards/UsageCounter.sol, applyBatchAccrual;
// src/core/verifier/FigaroBatchVerifier.sol, _applyAccrual).

const ZERO = ZERO_ADDRESS;
const DESIGN = `0x${"d1".repeat(32)}`;
const ROOT = `0x${"ab".repeat(32)}`;
const SEASONING = 90n * 24n * 3600n;
const NOW = 1_000_000_000n;
const SELLER = "0x00000000000000000000000000000000000000a5";

/** A run whose every chain read is as the trade needs it, and whose seller and
 *  process design have both stood the seasoning time. */
function reads(over: Partial<Parameters<typeof preflightFindings>[0]> = {}): Parameters<typeof preflightFindings>[0] {
    return {
        walkaway: false,
        chainId: 11155111,
        recordChainId: 11155111,
        relayStateRoot: ROOT,
        stateRoot: ROOT,
        processDesign: DESIGN,
        designBinding: [SELLER, NOW - SEASONING - 1n, false] as const,
        seller: SELLER,
        sellerLiveSince: NOW - SEASONING - 1n,
        seasoning: SEASONING,
        now: NOW,
        zeroAddress: ZERO,
        ...over,
    };
}

describe("preflightFindings", () => {
    it("finds nothing when the trade's reads hold and the use will count", () => {
        expect(preflightFindings(reads())).toEqual({ gaps: [], notices: [], countExpected: true });
    });

    it("does not stop a run whose seller's member stake has not stood the seasoning time; it notes the use will not count", () => {
        const f = preflightFindings(reads({ sellerLiveSince: NOW - 10n }));
        expect(f.gaps).toEqual([]);
        expect(f.countExpected).toBe(false);
        expect(f.notices).toHaveLength(1);
        expect(f.notices[0]).toMatch(/seasoning time/);
    });

    it("does not stop a run whose seller holds no member stake", () => {
        const f = preflightFindings(reads({ sellerLiveSince: 0n }));
        expect(f.gaps).toEqual([]);
        expect(f.countExpected).toBe(false);
        expect(f.notices[0]).toMatch(/no live member stake/);
    });

    it("does not stop a run whose process design is unseasoned, unregistered or withdrawn", () => {
        for (const designBinding of [
            [SELLER, NOW - 10n, false],
            [ZERO, 0n, false],
            [SELLER, NOW - SEASONING - 1n, true],
        ] as const) {
            const f = preflightFindings(reads({ designBinding }));
            expect(f.gaps).toEqual([]);
            expect(f.countExpected).toBe(false);
            expect(f.notices).toHaveLength(1);
        }
    });

    it("reads no gate of the count in the walkaway, which sends no usage claim", () => {
        const f = preflightFindings(reads({ walkaway: true, sellerLiveSince: 0n, designBinding: null, processDesign: undefined }));
        expect(f).toEqual({ gaps: [], notices: [], countExpected: false });
    });

    it("still stops on what the trade needs: the chain id and the relay's state root", () => {
        const f = preflightFindings(reads({ chainId: 1, relayStateRoot: `0x${"cd".repeat(32)}`, sellerLiveSince: NOW - 10n }));
        expect(f.gaps).toHaveLength(2);
        expect(f.gaps[0]).toMatch(/chain id mismatch/);
        expect(f.gaps[1]).toMatch(/state-root mirror/);
    });
});
