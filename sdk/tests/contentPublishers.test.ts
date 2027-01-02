/**
 * The publishers' requests and answers, against a stand-in `fetch`: a node of
 * one's own, a service that takes uploads and a service that pins an address.
 * The site's choice between them and its check of each reported address are
 * `frontend/tests/lib/ipfsService.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    DEFAULT_PIN_SERVICE_INTERFACE, PIN_STATUS_INTERVAL_MS, PIN_STATUS_READS, nodePublisher, pinServiceInterface, pinServiceInterfaces,
    registerPinServiceInterface, type AddressPinner, type ContentPublisher, type PinServiceInterface,
} from "../src/index.js";

const ACCESS = { api: "https://pins.example", token: "t" };
const BYTES = new Blob(["x"]);

interface Answer { body?: unknown; status?: number }

/** A body whose connection breaks while it is read. */
const broken = () => new ReadableStream({ start: (stream) => stream.error(new Error("connection reset")) });

/** `fetch` answers each request in turn, the last one for good; an Error is a
 *  node that does not answer. Returns the requests as `METHOD url`. */
function answers(...list: (Answer | Error)[]): string[] {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        const answer = list[Math.min(asked.length, list.length - 1)];
        asked.push(`${init?.method} ${url}`);
        if (answer instanceof Error) throw answer;
        const { body = {}, status = 200 } = answer;
        return new Response(typeof body === "string" || body instanceof ReadableStream ? body : JSON.stringify(body), { status, statusText: `S${status}` });
    });
    return asked;
}

const uploads = (): ContentPublisher =>
    (pinServiceInterface(DEFAULT_PIN_SERVICE_INTERFACE) as Extract<PinServiceInterface, { takes: "upload" }>).publisher(ACCESS);
const pinner = (): AddressPinner =>
    (pinServiceInterface("pinning-service-api") as Extract<PinServiceInterface, { takes: "address" }>).pinner(ACCESS);

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("a node of one's own", () => {
    const node = nodePublisher("http://node:5001");

    it("reports the address of an add, no address when the node names none, and a refusal with its status", async () => {
        const asked = answers({ body: { Hash: "Qm1" } }, { body: { Hash: "" } }, { status: 500 });
        expect(await node.add(BYTES, 1000)).toEqual({ ok: true, cid: "Qm1" });
        expect(await node.add(BYTES, 1000)).toEqual({ ok: true, cid: null });
        expect(await node.add(BYTES, 1000)).toEqual({ ok: false, status: 500, statusText: "S500", detail: "" });
        expect(asked[0]).toBe("POST http://node:5001/api/v0/add?pin=true");
    });

    it("puts a raw block under its keccak address, and refuses an answer that is none", async () => {
        answers({ body: { Key: "bafkblock" } }, { body: {} }, { status: 400 });
        expect(await node.putKeccakRawBlock(new Uint8Array([1]), 1000)).toBe("bafkblock");
        await expect(node.putKeccakRawBlock(new Uint8Array([1]), 1000)).rejects.toThrow("returned no CID");
        await expect(node.putKeccakRawBlock(new Uint8Array([1]), 1000)).rejects.toThrow("IPFS block put failed: 400 S400");
    });

    it("takes a pin already absent as removed, and any other refusal as a failure", async () => {
        answers({}, { status: 500, body: { Message: "not pinned or pinned indirectly" } }, { status: 500, body: { Message: "locked" } }, { status: 502, body: "no JSON" }, { status: 500, body: broken() });
        await expect(node.unpin("Qm1")).resolves.toBeUndefined();
        await expect(node.unpin("Qm1")).resolves.toBeUndefined();
        await expect(node.unpin("Qm1")).rejects.toThrow("IPFS unpin failed: 500 S500 — locked");
        await expect(node.unpin("Qm1")).rejects.toThrow(/^IPFS unpin failed: 502 S502$/);
        // An answer that breaks off says nothing of an absent pin, so it is no removal.
        await expect(node.unpin("Qm1")).rejects.toThrow(/^IPFS unpin failed: 500 S500$/);
    });

    it("names the addresses another machine can dial, and none when the node does not say", async () => {
        const open = "/ip4/203.0.113.9/tcp/4001/p2p/12D3Peer";
        answers(
            { body: { Addresses: [open, "/ip4/192.168.1.2/tcp/4001/p2p/12D3Peer", "/ip4/203.0.113.9/tcp/4001", 7] } },
            { body: {} }, { status: 500 }, new Error("refused"),
        );
        expect(await node.origins()).toEqual([open]);
        expect(await node.origins()).toEqual([]);
        expect(await node.origins()).toEqual([]);
        expect(await node.origins()).toEqual([]);
    });
});

describe("a service that takes uploads", () => {
    it("reports the address of an add, none when it names none, and a refusal", async () => {
        const asked = answers({ body: { IpfsHash: "Qm2" } }, { body: {} }, { status: 401 });
        expect(await uploads().add(BYTES, 1000)).toEqual({ ok: true, cid: "Qm2" });
        expect(await uploads().add(BYTES, 1000)).toEqual({ ok: true, cid: null });
        expect(await uploads().add(BYTES, 1000)).toMatchObject({ ok: false, status: 401 });
        expect(asked[0]).toBe("POST https://pins.example/pinning/pinFileToIPFS");
    });

    it("removes a pin, takes an absent one as removed, and says that a refused one stays", async () => {
        answers({}, { status: 404 }, { status: 403, body: "no scope" }, { status: 403, body: broken() });
        await expect(uploads().unpin("Qm2")).resolves.toBeUndefined();
        await expect(uploads().unpin("Qm2")).resolves.toBeUndefined();
        await expect(uploads().unpin("Qm2")).rejects.toThrow("403 S403 — no scope. The content stays pinned.");
        // The refusal is told by its status when its reason cannot be read.
        await expect(uploads().unpin("Qm2")).rejects.toThrow("refused to unpin Qm2: 403 S403. The content stays pinned.");
    });

    it("takes no raw block and has no addresses of its own", async () => {
        await expect(uploads().putKeccakRawBlock(new Uint8Array([1]), 1000)).rejects.toThrow("does not take keccak raw blocks");
        expect(await uploads().origins()).toEqual([]);
    });
});

describe("a service that pins an address", () => {
    it("ends once the pin reads pinned, waiting between two reads", async () => {
        vi.useFakeTimers();
        const asked = answers(
            { body: { requestid: "r", status: "queued" } }, { body: { requestid: "r", status: "pinning" } }, { body: { requestid: "r", status: "pinned" } },
        );
        const pinned = pinner().pin("Qm3", []);
        await vi.advanceTimersByTimeAsync(PIN_STATUS_INTERVAL_MS);
        await pinned;
        expect(asked).toEqual(["POST https://pins.example/pins", "GET https://pins.example/pins/r", "GET https://pins.example/pins/r"]);
    });

    it.each([
        ["the request is refused", [{ status: 401 }], /refused to pin Qm3: 401/],
        ["the pin fails with no reason", [{ body: { requestid: "r", status: "failed" } }], /could not pin Qm3$/],
        ["the status is none the API defines", [{ body: { status: "done" } }], /a status the Pinning Service API does not define \(done\)/],
        ["it names no request to read again", [{ body: { status: "queued" } }], /it named no request to read again/],
        ["a later read is refused", [{ body: { requestid: "r", status: "queued" } }, { status: 500 }], /did not answer for the pin of Qm3: 500/],
    ])("fails when %s", async (_case, list: Answer[], said) => {
        answers(...list);
        await expect(pinner().pin("Qm3", [])).rejects.toThrow(said);
    });

    it("stops after its bounded number of reads, and says the content is not published", async () => {
        vi.useFakeTimers();
        const asked = answers({ body: { requestid: "r", status: "pinning" } });
        const ended = pinner().pin("Qm3", []).catch((refusal: Error) => refusal.message);
        await vi.advanceTimersByTimeAsync(PIN_STATUS_READS * PIN_STATUS_INTERVAL_MS);
        expect(await ended).toContain(`still reads "pinning" after ${PIN_STATUS_READS} reads`);
        expect(asked).toHaveLength(PIN_STATUS_READS + 1);
    });

    it("removes every pin of the address, and says when a pin could not be listed or removed", async () => {
        const listed = { body: { results: [{ requestid: "a" }, {}, { requestid: "b" }] } };
        const asked = answers(listed, {}, { status: 404 });
        await pinner().unpin("Qm3");
        expect(asked.slice(1)).toEqual(["DELETE https://pins.example/pins/a", "DELETE https://pins.example/pins/b"]);
        answers({ body: {} });
        await expect(pinner().unpin("Qm3")).resolves.toBeUndefined();
        answers({ status: 500 });
        await expect(pinner().unpin("Qm3")).rejects.toThrow("did not list the pins of Qm3");
        answers(listed, { status: 403 });
        await expect(pinner().unpin("Qm3")).rejects.toThrow("refused to unpin Qm3: 403");
    });
});

describe("the interfaces a service may speak", () => {
    it("are an open register: a builder's own stands beside the two registered here", () => {
        const own: PinServiceInterface = { takes: "upload", label: "A test interface.", publisher: () => nodePublisher("http://own") };
        registerPinServiceInterface("own", own);
        expect(pinServiceInterfaces().map(([name]) => name)).toEqual(["file-upload", "pinning-service-api", "own"]);
        expect(pinServiceInterface("own")).toBe(own);
        expect(pinServiceInterface("nobody-registered-this")).toBeUndefined();
    });
});
