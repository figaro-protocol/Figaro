/**
 * A member's documents (profile, catalog, branding) are read through one
 * fetcher. A gateway that did not answer with the document is a read that
 * failed: the fetch rejects, and `readNetwork` reads it `failed`. A document
 * that the network did answer for, and that is no document here (an http(s)
 * URI, bytes that do not hash to the URI's CID, bytes that do not parse, a
 * shape the parser refuses, a body over the size cap), is null: absence.
 * A failure is never cached, so the next read asks the gateway again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readNetwork } from "@/lib/shared/networkRead";
import { uriOfText } from "../support/contentAddress";
import { namedDocumentFetcher } from "../support/namedDocumentFetcher";

const fetcher = namedDocumentFetcher;

const DOC = JSON.stringify({ name: "the member's own words" });

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a member document: a gateway that did not answer is failed, a document that is none is absent", () => {
    it("every gateway refuses the connection: the read rejects, and reads failed", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const f = fetcher();
        await expect(f.fetch(uriOfText(DOC))).rejects.toThrow();
        expect(await readNetwork("test", () => f.fetch(uriOfText(DOC)))).toEqual({ status: "failed" });
    });

    it("every gateway answers with an error status: the read rejects", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 504 })));
        await expect(fetcher().fetch(uriOfText(DOC))).rejects.toThrow();
    });

    it("a failure is not cached: the next read, once a gateway answers, reads the document", async () => {
        const f = fetcher();
        vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 504 })));
        await expect(f.fetch(uriOfText(DOC))).rejects.toThrow();
        vi.stubGlobal("fetch", vi.fn(async () => new Response(DOC, { status: 200 })));
        expect(await f.fetch(uriOfText(DOC))).toEqual({ name: "the member's own words" });
    });

    it("bytes that do not hash to the URI's CID: null, never a rejection", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ name: "words the gateway chose" }), { status: 200 })));
        expect(await fetcher().fetch(uriOfText(DOC))).toBeNull();
    });

    it("bytes that hash to the CID and do not parse, or parse to a shape the parser refuses: null", async () => {
        const notJson = "not json {";
        vi.stubGlobal("fetch", vi.fn(async () => new Response(notJson, { status: 200 })));
        expect(await fetcher().fetch(uriOfText(notJson))).toBeNull();
        const wrongShape = JSON.stringify({ title: "no name" });
        vi.stubGlobal("fetch", vi.fn(async () => new Response(wrongShape, { status: 200 })));
        expect(await fetcher().fetch(uriOfText(wrongShape))).toBeNull();
    });

    it("a body over the size cap: null, never a rejection", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(DOC, { status: 200, headers: { "content-length": String(1024 * 1024 * 1024) } })));
        expect(await fetcher().fetch(uriOfText(DOC))).toBeNull();
    });

    it("an empty URI and an http(s) URI: null, and no gateway is asked", async () => {
        const fetchSpy = vi.fn(async () => new Response(DOC, { status: 200 }));
        vi.stubGlobal("fetch", fetchSpy);
        expect(await fetcher().fetch("")).toBeNull();
        expect(await fetcher().fetch("https://member.example/profile.json")).toBeNull();
        expect(await fetcher().fetch("http://member.example/profile.json")).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});
