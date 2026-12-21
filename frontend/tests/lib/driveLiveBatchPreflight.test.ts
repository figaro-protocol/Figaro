import { describe, expect, it } from "vitest";
import { preflightFindings } from "@/scripts/drive-live-batch-preflight.mjs";

// The batch driver's preflight stops a run only on what the trade needs: the
// chain the deployment record names, and the relay's state behind the
// verifier's root.

const ROOT = `0x${"ab".repeat(32)}`;

function reads(over: Partial<Parameters<typeof preflightFindings>[0]> = {}): Parameters<typeof preflightFindings>[0] {
    return { chainId: 11155111, recordChainId: 11155111, relayStateRoot: ROOT, stateRoot: ROOT, ...over };
}

describe("preflightFindings", () => {
    it("finds nothing when the trade's reads hold", () => {
        expect(preflightFindings(reads())).toEqual({ gaps: [] });
    });

    it("stops on what the trade needs: the chain id and the relay's state root", () => {
        const f = preflightFindings(reads({ chainId: 1, relayStateRoot: `0x${"cd".repeat(32)}` }));
        expect(f.gaps).toHaveLength(2);
        expect(f.gaps[0]).toMatch(/chain id mismatch/);
        expect(f.gaps[1]).toMatch(/state-root mirror/);
    });
});
