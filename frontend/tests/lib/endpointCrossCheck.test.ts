/**
 * The endpoint cross-check in the browser: two endpoints asked for the same
 * emitters' logs over one pinned range.
 *
 * Mutations caught: "agree" where one endpoint returns a log the other lacks;
 * a verdict where an endpoint failed to answer; a verdict of "agree" with one
 * endpoint only.
 */
import { describe, expect, it } from "vitest";
import type { Address, PublicClient } from "viem";
import type { ReadScope } from "@figaro-protocol/sdk/derive";
import { word, type FixtureLog } from "./__fixtures__/coreLogs";
import { endpointClient, nodeAnswer } from "../support/scanEndpoint";
import { compareWithSecondEndpoint, crossCheckEmitters } from "@/lib/data/endpointCrossCheck";

const CORE = "0x1111111111111111111111111111111111111111" as Address;
const BATCH = "0x2222222222222222222222222222222222222222" as Address;

/** A log of no named event, at `block` and `index`. */
function rpcLog(address: Address, block: number, index: number): FixtureLog {
    return {
        address, topics: [`0x${"cd".repeat(32)}`], data: "0x", blockNumber: BigInt(block), logIndex: index,
        transactionHash: word(block), blockHash: `0x${"ab".repeat(32)}`,
    };
}

/** An endpoint that answers `eth_getLogs` from its own list of logs, on the
 *  chain `chainId` names. */
function endpoint(logs: FixtureLog[], fail = false, chainId?: number): PublicClient {
    const answer = nodeAnswer({ head: () => RANGE.toBlock, logs: () => logs, chainId });
    return endpointClient("https://endpoint.example/rpc", async (method, params) => {
        if (fail) throw new Error("endpoint down");
        return answer(method, params);
    });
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

describe("compareWithSecondEndpoint", () => {
    const SCOPE: ReadScope = { chainId: 31337, endpoint: "page.example", fromBlock: 0n, toBlock: 20n, contracts: [CORE, BATCH] };

    it("two endpoints that disagree over the scope's range give a diverge verdict, under each endpoint's host", async () => {
        const short = FULL.filter((l) => l.address !== BATCH);
        const out = await compareWithSecondEndpoint(SCOPE, endpoint(FULL), { host: "second.example", client: endpoint(short) });
        expect(out.state).toBe("compared");
        if (out.state !== "compared" || !("verdict" in out.check)) throw new Error("no verdict");
        expect(out.check.verdict).toBe("diverge");
        const batch = out.check.reports.find((r) => r.emitter === BATCH)!.report;
        expect(batch.endpoints.map((e) => e.endpoint)).toEqual(["page.example", "second.example"]);
        expect(batch.fromBlock).toBe(0n);
        expect(batch.toBlock).toBe(20n);
    });

    it("two endpoints that return the same logs agree", async () => {
        const out = await compareWithSecondEndpoint(SCOPE, endpoint(FULL), { host: "second.example", client: endpoint([...FULL]) });
        expect(out).toMatchObject({ state: "compared", check: { verdict: "agree" } });
    });

    it("a second endpoint on another chain is not compared", async () => {
        const out = await compareWithSecondEndpoint(SCOPE, endpoint(FULL), { host: "other.example", client: endpoint(FULL, false, 1) });
        expect(out).toEqual({ state: "other-chain", host: "other.example", chainId: 1 });
    });

    it("a second endpoint that does not answer gives a failure and no verdict", async () => {
        const out = await compareWithSecondEndpoint(SCOPE, endpoint(FULL), { host: "down.example", client: endpoint(FULL, true) });
        expect(out.state === "compared" && "failure" in out.check).toBe(true);
    });
});
