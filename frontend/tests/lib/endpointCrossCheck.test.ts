/**
 * The endpoint cross-check in the browser: two endpoints asked for the same
 * emitters' logs over one pinned range.
 *
 * Mutations caught: "agree" where one endpoint returns a log the other lacks;
 * a verdict where an endpoint failed to answer; a verdict of "agree" with one
 * endpoint only.
 */
import { describe, expect, it } from "vitest";
import { createPublicClient, custom, type Address, type PublicClient } from "viem";
import { crossCheckEmitters } from "@/lib/data/endpointCrossCheck";

const CORE = "0x1111111111111111111111111111111111111111" as Address;
const BATCH = "0x2222222222222222222222222222222222222222" as Address;

function rpcLog(address: Address, block: number, index: number) {
    return {
        address,
        blockHash: `0x${"ab".repeat(32)}`,
        blockNumber: `0x${block.toString(16)}`,
        data: "0x",
        logIndex: `0x${index.toString(16)}`,
        removed: false,
        topics: [`0x${"cd".repeat(32)}`],
        transactionHash: `0x${block.toString(16).padStart(64, "0")}`,
        transactionIndex: "0x0",
    };
}

/** An endpoint that answers `eth_getLogs` from its own list of logs. */
function endpoint(logs: ReturnType<typeof rpcLog>[], fail = false): PublicClient {
    return createPublicClient({
        transport: custom({
            async request({ method, params }: { method: string; params?: unknown }) {
                if (fail) throw new Error("endpoint down");
                if (method === "eth_chainId") return "0x7a69";
                if (method === "eth_getLogs") {
                    const [filter] = params as [{ address: string; fromBlock: string; toBlock: string }];
                    const from = BigInt(filter.fromBlock);
                    const to = BigInt(filter.toBlock);
                    return logs.filter((l) => l.address.toLowerCase() === filter.address.toLowerCase() && BigInt(l.blockNumber) >= from && BigInt(l.blockNumber) <= to);
                }
                throw new Error(`unexpected ${method}`);
            },
        }),
    }) as PublicClient;
}

const RANGE = { fromBlock: 0n, toBlock: 20n };
const FULL = [rpcLog(CORE, 3, 0), rpcLog(CORE, 7, 1), rpcLog(BATCH, 9, 0)];

describe("crossCheckEmitters", () => {
    it("says diverge when one endpoint lacks a log of one emitter", async () => {
        const short = FULL.filter((l) => !(l.address === BATCH));
        const out = await crossCheckEmitters(
            [{ endpoint: "mine", client: endpoint(FULL) }, { endpoint: "second", client: endpoint(short) }],
            [CORE, BATCH],
            RANGE,
        );
        expect("verdict" in out && out.verdict).toBe("diverge");
        if (!("verdict" in out)) throw new Error("no verdict");
        expect(out.reports.find((r) => r.emitter === BATCH)!.report.endpoints.find((e) => e.endpoint === "second")!.missing).toHaveLength(1);
        expect(out.reports.find((r) => r.emitter === CORE)!.report.verdict).toBe("agree");
    });

    it("says agree when both endpoints return the same logs of every emitter", async () => {
        const out = await crossCheckEmitters(
            [{ endpoint: "mine", client: endpoint(FULL) }, { endpoint: "second", client: endpoint([...FULL]) }],
            [CORE, BATCH],
            RANGE,
        );
        expect(out).toMatchObject({ verdict: "agree" });
    });

    it("says unchecked with one endpoint", async () => {
        const out = await crossCheckEmitters([{ endpoint: "mine", client: endpoint(FULL) }], [CORE, BATCH], RANGE);
        expect(out).toMatchObject({ verdict: "unchecked" });
    });

    it("gives a failure and no verdict where an endpoint does not answer", async () => {
        const out = await crossCheckEmitters(
            [{ endpoint: "mine", client: endpoint(FULL) }, { endpoint: "second", client: endpoint(FULL, true) }],
            [CORE, BATCH],
            RANGE,
        );
        expect(out).toEqual({ failure: expect.stringContaining("did not answer") });
    });
});
