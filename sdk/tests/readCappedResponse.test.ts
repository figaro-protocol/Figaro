import { describe, it, expect } from "vitest";
import { readCappedResponseText } from "../src/agent/httpChannel.js";
import { MAX_OFFER_WIRE_BYTES } from "../src/agent/sealedOffer.js";
import { readCappedBytes } from "../src/cappedRead.js";
import { slowly } from "./slowRelease.js";

/** A response's headers: its declared length, or none. */
const headers = (length?: number) => ({ get: (name: string) => (name.toLowerCase() === "content-length" && length !== undefined ? String(length) : null) });

/**
 * Regression for the unbounded offer-endpoint read (frontend security audit
 * finding 6). The endpoint is a counterparty's advertised URL, so a
 * hostile candidate could stream an unbounded body and OOM the reader before any
 * verification runs. The cap must reject both an over-declared Content-Length and
 * a body that streams past the ceiling.
 */
describe("readCappedResponseText", () => {
    it("reads a normal small body", async () => {
        const res = new Response("hello world");
        expect(await readCappedResponseText(res)).toBe("hello world");
    });

    it("rejects an over-declared Content-Length up front", async () => {
        const res = {
            headers: headers(MAX_OFFER_WIRE_BYTES + 1),
            text: async () => "should not be read",
        } as unknown as Response;
        await expect(readCappedResponseText(res)).rejects.toThrow(/cap/);
    });

    it("aborts a body that streams past the cap", async () => {
        // A stream that keeps emitting 1 MB chunks well past the ceiling.
        let emitted = 0;
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (emitted > MAX_OFFER_WIRE_BYTES + 4 * 1024 * 1024) {
                    controller.close();
                    return;
                }
                const chunk = new Uint8Array(1024 * 1024); // 1 MB
                emitted += chunk.byteLength;
                controller.enqueue(chunk);
            },
        });
        const res = { headers: headers(), body: stream } as unknown as Response;
        await expect(readCappedResponseText(res)).rejects.toThrow(/cap/);
    });

    it("caps a non-stream fallback body too", async () => {
        const big = "x".repeat(10);
        const res = { headers: headers(), text: async () => big } as unknown as Response;
        await expect(readCappedResponseText(res, 5)).rejects.toThrow(/cap/);
    });
});

describe("readCappedBytes — the one capped read the SDK, frontend and runtime share", () => {
    it("returns the body's bytes exactly, binary included", async () => {
        const raw = new Uint8Array([0, 255, 128, 7]);
        expect(await readCappedBytes(new Response(raw), 4)).toEqual(raw);
    });

    it("returns null for a declared Content-Length over the cap, before reading", async () => {
        // The body itself is 3 bytes, under the cap of 5: only the declared
        // length, 10, is over it. A read of the body would return its three
        // bytes, so a null proves the declared length was checked.
        const res = new Response("xxx", { headers: { "content-length": "10" } });
        expect(await readCappedBytes(res, 5)).toBeNull();
    });

    it("returns null and cancels a stream that runs past the cap", async () => {
        let canceled = false;
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) { controller.enqueue(new Uint8Array(4)); },
            cancel() { canceled = true; },
        });
        const res = { headers: headers(), body: stream } as unknown as Response;
        expect(await readCappedBytes(res, 10)).toBeNull();
        expect(canceled).toBe(true);
    });

    it("reads an empty body as zero bytes", async () => {
        expect(await readCappedBytes(new Response(null), 5)).toEqual(new Uint8Array(0));
    });
});

describe("readCappedResponseText — a body under the cap, however short", () => {
    it("reads an empty body as the empty text, and a body of one digit as that digit", async () => {
        expect(await readCappedResponseText(new Response(""))).toBe("");
        expect(await readCappedResponseText(new Response("5"))).toBe("5");
    });
});

describe("readCappedBytes — the edges of each check", () => {
    it("reads a body of exactly the cap, declared or not, streamed or buffered", async () => {
        const body = new Uint8Array(8).fill(7);
        expect(await readCappedBytes(new Response(body, { headers: { "content-length": "8" } }), 8)).toEqual(body);
        expect(await readCappedBytes({ headers: headers(), arrayBuffer: async () => body.buffer } as never, 8)).toEqual(body);
    });

    it("waits for a body declared over the cap to be let go", async () => {
        let released = false;
        const res = { headers: headers(9), body: { cancel: slowly(() => { released = true; }) } };
        expect(await readCappedBytes(res as never, 8)).toBeNull();
        expect(released).toBe(true);
    });

    it("with no stream, takes the bytes of arrayBuffer before the text, and the text where there is no arrayBuffer", async () => {
        const binary = new Uint8Array([0xff, 0x00, 0x80]);
        const both = { headers: headers(), arrayBuffer: async () => binary.buffer, text: async () => "zz" };
        expect(await readCappedBytes(both as never, 8)).toEqual(binary);
        const textOnly = { headers: headers(), text: async () => "hello" };
        expect(await readCappedBytes(textOnly as never, 8)).toEqual(new TextEncoder().encode("hello"));
    });

    it("reads past a read that carries no bytes, and gives the lock back", async () => {
        const reads = [{ done: false, value: new Uint8Array([1]) }, { done: false, value: undefined }, { done: false, value: new Uint8Array([2]) }, { done: true, value: undefined }];
        let lockReturned = false;
        const reader = { read: async () => reads.shift()!, cancel: async () => {}, releaseLock: () => { lockReturned = true; } };
        const res = { headers: headers(), body: { getReader: () => reader } };
        expect(await readCappedBytes(res as never, 8)).toEqual(new Uint8Array([1, 2]));
        expect(lockReturned).toBe(true);
    });

    it("waits for a stream past the cap to be canceled before it answers", async () => {
        let canceled = false;
        const reader = { read: async () => ({ done: false, value: new Uint8Array(9) }), cancel: slowly(() => { canceled = true; }), releaseLock: () => {} };
        expect(await readCappedBytes({ headers: headers(), body: { getReader: () => reader } } as never, 8)).toBeNull();
        expect(canceled).toBe(true);
    });

    it("still refuses a body over the cap, declared or streamed, when the host's stream cannot be canceled", async () => {
        const cancel = async () => { throw new Error("connection reset"); };
        expect(await readCappedBytes({ headers: headers(9), body: { cancel } } as never, 8)).toBeNull();
        const reader = { read: async () => ({ done: false, value: new Uint8Array(9) }), cancel, releaseLock: () => {} };
        expect(await readCappedBytes({ headers: headers(), body: { getReader: () => reader } } as never, 8)).toBeNull();
    });
});
