import { describe, it, expect } from "vitest";
import type { Log } from "viem";
import { fetchProcessesResolved } from "../src/events.js";
import type { Address } from "../src/types.js";
import { logClient, processResolvedLog } from "./coreLogs.js";
import { word } from "./hex.js";
import { BUYER, CORE, RETIRED_VERIFIER, TOKEN, VERIFIER } from "./parties.js";

/** A `ProcessResolved` log of process `processN` under `address`. */
const resolvedAt = (address: Address, processN: number, blockNumber: bigint): Log =>
    processResolvedLog({ address, blockNumber }, { processId: word(processN) });

describe("fetchProcessesResolved", () => {
    // word(1): resolved on the Core at block 8. word(2): open on the Core.
    // word(3): unknown to the Core, resolved on the batch path at block 9.
    // word(4): unknown everywhere.
    const STATE = {
        [word(1)]: [BUYER, TOKEN, 10n, 0n] as const,
        [word(2)]: [BUYER, TOKEN, 10n, 2n] as const,
    };
    const LOGS = [resolvedAt(CORE, 1, 8n), resolvedAt(VERIFIER, 3, 9n)];

    it("reads resolution from the Core's getter and the block from ProcessResolved, both paths", async () => {
        const client = logClient({ processes: STATE, logs: LOGS });
        const out = await fetchProcessesResolved(client, { core: CORE, batchVerifier: VERIFIER }, [word(1), word(2), word(3), word(4)], 0n);
        expect(out).toEqual([
            { processId: word(1), resolved: true, resolvedBlock: 8 },
            { processId: word(2), resolved: false, resolvedBlock: null },
            { processId: word(3), resolved: true, resolvedBlock: 9 },
            { processId: word(4), resolved: false, resolvedBlock: null },
        ]);
        expect(client.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: CORE, functionName: "processes", args: [word(1)] }));
    });

    it("reads no log past the toBlock given", async () => {
        const client = logClient({ processes: STATE, logs: LOGS });
        const [r] = await fetchProcessesResolved(client, { core: CORE, batchVerifier: VERIFIER }, [word(3)], 0n, 8n);
        expect(r).toEqual({ processId: word(3), resolved: false, resolvedBlock: null });
    });

    it('resolves toBlock "latest" once for both emitters', async () => {
        const client = logClient({ processes: STATE, logs: LOGS });
        await fetchProcessesResolved(client, { core: CORE, batchVerifier: VERIFIER }, [word(3)]);
        expect(client.getBlockNumber).toHaveBeenCalledTimes(1);
    });

    it("a process the getter shows open is not resolved, whatever a log says", async () => {
        // A node that answers with a ProcessResolved for an open process is
        // outvoted by the Core's own state.
        const client = logClient({ processes: STATE, logs: [resolvedAt(CORE, 2, 7n)] });
        const [r] = await fetchProcessesResolved(client, { core: CORE }, [word(2)], 0n);
        expect(r).toEqual({ processId: word(2), resolved: false, resolvedBlock: null });
    });

    it("without a batch verifier, a process unknown to the Core is not resolved", async () => {
        const client = logClient({ processes: STATE, logs: LOGS });
        const out = await fetchProcessesResolved(client, { core: CORE }, [word(3)], 0n);
        expect(out).toEqual([{ processId: word(3), resolved: false, resolvedBlock: null }]);
        expect(client.getLogs).toHaveBeenCalledWith({ address: CORE, fromBlock: 0n, toBlock: 50n });
        expect(client.getLogs).not.toHaveBeenCalledWith(expect.objectContaining({ address: VERIFIER }));
    });

    it("a process resolved on a verifier the deployment replaced is resolved, at its block", async () => {
        // word(5) was committed and resolved through the earlier verifier.
        const client = logClient({ processes: STATE, logs: [...LOGS, resolvedAt(RETIRED_VERIFIER, 5, 6n)] });
        const addresses = { core: CORE, batchVerifier: VERIFIER, retiredBatchVerifiers: [RETIRED_VERIFIER] };
        const out = await fetchProcessesResolved(client, addresses, [word(3), word(5)], 0n);
        expect(out).toEqual([
            { processId: word(3), resolved: true, resolvedBlock: 9 },
            { processId: word(5), resolved: true, resolvedBlock: 6 },
        ]);
        // Without the replaced verifier named, the same process is lost from sight.
        const [lost] = await fetchProcessesResolved(client, { core: CORE, batchVerifier: VERIFIER }, [word(5)], 0n);
        expect(lost).toEqual({ processId: word(5), resolved: false, resolvedBlock: null });
    });

    it("resolved on the Core but outside the scanned range: resolved, block unknown", async () => {
        const client = logClient({ processes: STATE, logs: LOGS });
        const [r] = await fetchProcessesResolved(client, { core: CORE }, [word(1)], 20n);
        expect(r).toEqual({ processId: word(1), resolved: true, resolvedBlock: null });
    });

    it("matches process ids in any letter case", async () => {
        const upper = word(0xab).toUpperCase().replace("0X", "0x") as `0x${string}`;
        const state = { [word(0xab)]: [BUYER, TOKEN, 1n, 0n] as const };
        const c2 = logClient({ processes: state, logs: [resolvedAt(CORE, 0xab, 4n)] });
        const [r] = await fetchProcessesResolved(c2, { core: CORE }, [upper], 0n);
        expect(r).toEqual({ processId: upper, resolved: true, resolvedBlock: 4 });
    });
});
