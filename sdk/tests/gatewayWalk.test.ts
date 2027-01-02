/**
 * The walk over the IPFS gateways, and the attestation content read through
 * it. What matters to whoever reads the answer: content that is absent is told
 * apart from a gateway that did not answer, and neither is ever bytes nobody
 * verified.
 */
import { describe, expect, it } from "vitest";
import { keccak256, toHex } from "viem";
import { fetchIpfsBytes, readDocumentAt, walkDocumentAddresses } from "../src/cappedRead.js";
import { readAttestationContent, witnessContentCid } from "../src/derive/witnessContent.js";

const [A, B] = ["https://a.example", "https://b.example"];
const BYTES = new TextEncoder().encode("what the attester filed");
const REF = keccak256(BYTES);

/** A `fetch` answering each gateway from `answers`, by origin: a status, bytes, or an error to throw. */
function gateways(answers: Record<string, number | Uint8Array | Error>) {
    const asked: string[] = [];
    const fetch = async (url: string): Promise<Response> => {
        asked.push(url);
        const answer = answers[new URL(url).origin];
        if (answer instanceof Error) throw answer;
        return typeof answer === "number" ? new Response("", { status: answer }) : new Response(answer as BodyInit);
    };
    return { asked, options: { gateways: Object.keys(answers), fetch } };
}

describe("fetchIpfsBytes", () => {
    it("asks each gateway in turn and returns what the first one serves", async () => {
        const { asked, options } = gateways({ [A]: 504, [B]: BYTES });
        expect(await fetchIpfsBytes("cid", options)).toEqual(BYTES);
        expect(asked).toEqual([`${A}/ipfs/cid`, `${B}/ipfs/cid`]);
    });

    it.each([404, 408, 410, 451, 504, 524])("is absence when every gateway answers %d", async (status) => {
        expect(await fetchIpfsBytes("cid", gateways({ [A]: status, [B]: 404 }).options)).toBeNull();
    });

    it("throws, naming the gateway that failed, when one could not resolve the address and the other failed", async () => {
        await expect(fetchIpfsBytes("cid", gateways({ [A]: 404, [B]: 500 }).options)).rejects.toThrow("content cid unreachable: https://b.example answered 500");
        await expect(fetchIpfsBytes("cid", gateways({ [A]: new TypeError("refused"), [B]: 404 }).options))
            .rejects.toThrow("content cid unreachable: https://a.example gave no answer (TypeError)");
    });

    it("stops at a document over the cap, which is over it on every gateway", async () => {
        const { asked, options } = gateways({ [A]: BYTES, [B]: BYTES });
        await expect(fetchIpfsBytes("cid", { ...options, maxBytes: BYTES.length - 1 })).rejects.toThrow(`served more than the ${BYTES.length - 1}-byte cap`);
        expect(asked).toHaveLength(1);
        expect(await fetchIpfsBytes("cid", { ...options, maxBytes: BYTES.length })).toEqual(BYTES);
    });

    it("refuses to read with no gateway given", async () => {
        await expect(fetchIpfsBytes("cid", gateways({}).options)).rejects.toThrow("no IPFS gateway configured");
    });
});

describe("walkDocumentAddresses and readDocumentAt", () => {
    it("returns every answer in order, the last being the one that settled it", async () => {
        const { options } = gateways({ [A]: 404, [B]: BYTES });
        const answers = await walkDocumentAddresses([A, B], options);
        expect(answers.map((answer) => answer.kind)).toEqual(["unresolved", "served"]);
    });

    it("gives up on an address that does not answer within the time it is given, and sets no limit otherwise", async () => {
        const signals: (AbortSignal | null | undefined)[] = [];
        const silent = (_url: string, init?: RequestInit) => {
            signals.push(init?.signal);
            return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
        };
        const answer = await readDocumentAt(A, { fetch: silent, timeoutMs: 5 });
        expect(answer.kind === "unreachable" && (answer.error as Error).name).toBe("TimeoutError");
        await readDocumentAt(A, { fetch: async (_url, init) => { signals.push(init?.signal); return new Response(""); } });
        expect(signals[1]).toBeUndefined();
    });
});

describe("readAttestationContent", () => {
    it("reads the address the fingerprint names, and returns the bytes that hash to it", async () => {
        const asked: string[] = [];
        const read = await readAttestationContent(REF.toUpperCase().replace("0X", "0x"), async (cid) => { asked.push(cid); return BYTES; });
        expect(read).toEqual({ contentRef: REF, cid: witnessContentCid(REF), content: toHex(BYTES) });
        expect(asked).toEqual([witnessContentCid(REF)]);
    });

    it("is absence when nothing is there, when other bytes are served, and when the reference is no fingerprint", async () => {
        expect(await readAttestationContent(REF, async () => null)).toBeNull();
        expect(await readAttestationContent(REF, async () => new Uint8Array([1]))).toBeNull();
        expect(await readAttestationContent(REF, async () => new Uint8Array())).toBeNull();
        expect(await readAttestationContent("0x1234", async () => { throw new Error("nothing to ask for"); })).toBeNull();
    });

    it("returns content of no bytes as content, since the attester filed exactly that", async () => {
        expect((await readAttestationContent(keccak256("0x"), async () => new Uint8Array()))?.content).toBe("0x");
    });

    it("throws a failed read, never absence", async () => {
        await expect(readAttestationContent(REF, async () => { throw new Error("no gateway answered"); })).rejects.toThrow("no gateway answered");
    });
});
