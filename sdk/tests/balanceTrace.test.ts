// The balance trace alone, with no node and no chain: each answer a node can
// give to the one `eth_simulateV1` request, and what the trace makes of it.
// The signer's refusal on a trace is tested through the daemon in
// `signer.test.ts`; this file holds the edges of each check of the trace.

import { describe, expect, it } from "vitest";
import { traceBalanceDelta, type BalanceTraceClient, type BalanceTraceStep } from "../src/balanceTrace.js";
import { word } from "./hex.js";

const TOKEN = "0x00000000000000000000000000000000000000aa" as const;
const MEASURED = "0x00000000000000000000000000000000000000bb" as const;
const STEP: BalanceTraceStep = { from: MEASURED, to: TOKEN, data: "0x1234", label: "the transaction" };

const balance = (n: bigint) => ({ status: "0x1", returnData: word(n) });
const ok = { status: "0x1", returnData: "0x" };

/** A client that answers the one request with `answer`, and keeps what it was sent. */
function answering(answer: unknown): { client: BalanceTraceClient; sent: unknown[] } {
    const sent: unknown[] = [];
    const client = { request: async (args: unknown) => { sent.push(args); return answer; } } as unknown as BalanceTraceClient;
    return { client, sent };
}

const trace = (calls: unknown[], steps: readonly BalanceTraceStep[] = [STEP]) =>
    traceBalanceDelta(answering([{ calls }]).client, TOKEN, MEASURED, steps);

const NO_BALANCE = { kind: "failed", reason: "eth_simulateV1 returned no balance of the token before and after the transaction", readFailed: false };
const REVERTED = { kind: "failed", reason: "the transaction reverted in eth_simulateV1", readFailed: false };
const shape = (n: number) => ({ kind: "failed", reason: `eth_simulateV1 answered with a shape other than one block of ${n} calls`, readFailed: true });

describe("traceBalanceDelta — the edges of each check", () => {
    it("returns the balance after less the balance before, and a balance of zero is a balance", async () => {
        expect(await trace([balance(10n), ok, balance(7n)])).toEqual({ kind: "delta", delta: -3n });
        expect(await trace([balance(10n), ok, balance(0n)])).toEqual({ kind: "delta", delta: -10n });
        expect(await trace([balance(0n), ok, balance(4n)])).toEqual({ kind: "delta", delta: 4n });
    });

    it("sends a block number as hex, and the word latest as itself", async () => {
        const numbered = answering([{ calls: [balance(1n), ok, balance(1n)] }]);
        await traceBalanceDelta(numbered.client, TOKEN, MEASURED, [STEP], 255n);
        expect((numbered.sent[0] as { params: unknown[] }).params[1]).toBe("0xff");
        const latest = answering([{ calls: [balance(1n), ok, balance(1n)] }]);
        await traceBalanceDelta(latest.client, TOKEN, MEASURED, [STEP]);
        expect((latest.sent[0] as { params: unknown[] }).params[1]).toBe("latest");
    });

    it("a failure that is no viem error is a failed trace, whatever code it carries", async () => {
        const failing = (e: unknown) => ({ request: async () => { throw e; } }) as unknown as BalanceTraceClient;
        expect(await traceBalanceDelta(failing(new Error("boom")), TOKEN, MEASURED, [STEP]))
            .toEqual({ kind: "failed", reason: "eth_simulateV1 failed: boom", readFailed: true });
        expect(await traceBalanceDelta(failing(Object.assign(new Error("no such method"), { code: -32601 })), TOKEN, MEASURED, [STEP]))
            .toEqual({ kind: "failed", reason: "eth_simulateV1 failed: no such method", readFailed: true });
    });

    it("refuses a block with one call too many or one too few, by its shape", async () => {
        expect(await trace([balance(10n), ok, ok, balance(7n)])).toEqual(shape(3));
        expect(await trace([balance(10n), ok])).toEqual(shape(3));
        expect(await trace([balance(10n), balance(7n)], [])).toEqual({ kind: "delta", delta: -3n });
    });

    it("a step succeeded only with the status 0x1 as a string", async () => {
        for (const status of [1, "0x2", "0x0", undefined]) {
            expect(await trace([balance(10n), { status, returnData: "0x" }, balance(7n)]), String(status)).toEqual(REVERTED);
        }
    });

    it("names a reverted step's reason only when the node gave one as a string", async () => {
        expect(await trace([balance(10n), { status: "0x0", error: { message: "TransferFailed" } }, balance(7n)]))
            .toEqual({ kind: "failed", reason: "the transaction reverted in eth_simulateV1: TransferFailed", readFailed: false });
        expect(await trace([balance(10n), { status: "0x0", error: { message: 7 } }, balance(7n)])).toEqual(REVERTED);
        expect(await trace([balance(10n), { status: "0x0" }, balance(7n)])).toEqual(REVERTED);
    });

    it("a balance is one 32-byte word from a read whose status is 0x1 as a string", async () => {
        const bad = [
            { status: 1, returnData: word(7n) },
            { status: "0x2", returnData: word(7n) },
            { status: "0x0", returnData: word(7n) },
            { returnData: word(7n) },
            { status: "0x1", returnData: [word(7n)] },
            { status: "0x1", returnData: 7 },
            { status: "0x1", returnData: "0x07" },
            { status: "0x1" },
        ];
        for (const read of bad) {
            expect(await trace([read, ok, balance(7n)]), `before ${JSON.stringify(read)}`).toEqual(NO_BALANCE);
            expect(await trace([balance(7n), ok, read]), `after ${JSON.stringify(read)}`).toEqual(NO_BALANCE);
        }
    });
});
