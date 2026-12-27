/**
 * StoredDocument.test.tsx — the "as stored" disclosure on `/registries`.
 *
 * What this surface owes a reader who has to reason about what a registration
 * BINDS: the pinned document exactly as served, the digest the chain anchors, and
 * the recomputation shown rather than asserted. Three things must hold or the
 * disclosure is worse than nothing —
 *
 *   the document is rendered as TEXT (content is data; a registry is
 *   permissionless, so a pinned document is untrusted input and must never
 *   reach the page as markup),
 *
 *   the panel opens no gateway connection until it is opened (100+ rows, one
 *   round-trip each, on every page load otherwise),
 *
 *   and a hash that does NOT reproduce says so — a drifted pin is a finding,
 *   never a silent pass.
 */
import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { canonicalize, computeClauseKey, processDesignHashOf } from "@figaro-protocol/sdk";
import { stringToBytes } from "viem";

const fetchCappedContentMock = vi.fn();
const resolveFetchUrlMock = vi.fn();
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/ipfsService")>()),
    DEFAULT_IPFS_SERVICE: { resolveFetchUrl: (uri: string) => resolveFetchUrlMock(uri) },
    fetchCappedBinary: (url: string) => fetchCappedContentMock(url),
}));

import { StoredDocument } from "@/components/registries/StoredDocument";

const SPEC = {
    clauseId: "figaro-applicable-law",
    version: 1,
    title: "Applicable law",
    description: "The law the parties named.",
    fields: [{ name: "jurisdiction", type: "string" }],
};
// What the designer pins: the spec's canonical bytes; the clause key is the hash
// of the canonical spec without its top-level `block`.
const SPEC_JSON = canonicalize(SPEC);
const SPEC_HASH = computeClauseKey(SPEC);
const URI = "ipfs://bafyspec";

function served(text: string) {
    return { ok: true, status: 200, statusText: "OK", bytes: stringToBytes(text) };
}

function mount(over: Partial<React.ComponentProps<typeof StoredDocument>> = {}) {
    return render(
        <StoredDocument id="clause-figaro-applicable-law" contentURI={URI} anchoredHash={SPEC_HASH} anchor="content-hash" {...over} />,
    );
}

describe("StoredDocument — the pinned document, verbatim", () => {
    beforeEach(() => {
        fetchCappedContentMock.mockReset();
        resolveFetchUrlMock.mockReset();
        resolveFetchUrlMock.mockReturnValue("http://127.0.0.1:8080/ipfs/bafyspec");
        fetchCappedContentMock.mockResolvedValue(served(SPEC_JSON));
    });

    it("reads NOTHING until the disclosure is opened", () => {
        mount();
        expect(fetchCappedContentMock).not.toHaveBeenCalled();
        expect(screen.queryByTestId("stored-json-clause-figaro-applicable-law")).toBeNull();
    });

    it("shows the served bytes verbatim, in a <pre>, with the anchored hash beside them", async () => {
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();

        const pre = await screen.findByTestId("stored-json-clause-figaro-applicable-law");
        // Byte-for-byte what the gateway served, not a re-serialization of a
        // parsed object.
        expect(pre.textContent).toBe(SPEC_JSON);
        expect(pre.tagName).toBe("PRE");
        expect(screen.getByTestId("stored-hash-clause-figaro-applicable-law").textContent).toBe(SPEC_HASH);
        expect(fetchCappedContentMock).toHaveBeenCalledWith("http://127.0.0.1:8080/ipfs/bafyspec");
    });

    it("finishes a read that lands AFTER the panel has moved to 'reading' (the network is never synchronous)", async () => {
        // A resolved mock lands before React commits "reading"; a real gateway
        // answers later. The effect must not cancel its own fetch when the
        // state it set re-renders the panel.
        fetchCappedContentMock.mockImplementation(
            () => new Promise((resolve) => setTimeout(() => resolve(served(SPEC_JSON)), 30)),
        );
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();
        expect(await screen.findByTestId("stored-reading-clause-figaro-applicable-law")).toBeTruthy();
        const pre = await screen.findByTestId("stored-json-clause-figaro-applicable-law", {}, { timeout: 2_000 });
        expect(pre.textContent).toBe(SPEC_JSON);
        expect(fetchCappedContentMock).toHaveBeenCalledTimes(1);
    });

    it("states that the anchor is the keccak256 of the spec without its block, and shows the recomputation agreeing", async () => {
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();

        const verdict = await screen.findByTestId("stored-verdict-clause-figaro-applicable-law");
        expect(verdict.textContent).toContain(SPEC_HASH);
        expect(verdict.textContent).toMatch(/reproduces the anchor/i);
        expect(screen.getByTestId("stored-panel-clause-figaro-applicable-law").textContent).toMatch(/keccak256/);
        expect(screen.getByTestId("stored-panel-clause-figaro-applicable-law").textContent).toMatch(/without its block/i);
    });

    it("the same spec re-formatted, or with another block, is the clause: the spec without its block is what hashes", async () => {
        fetchCappedContentMock.mockResolvedValue(served(JSON.stringify({ ...SPEC, block: { design: { article: "resolution" } } }, null, 2)));
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();
        const verdict = await screen.findByTestId("stored-verdict-clause-figaro-applicable-law");
        expect(verdict.textContent).toMatch(/reproduces the anchor/i);
        expect(verdict.textContent).not.toMatch(/does NOT reproduce/i);
    });

    it("a document that is served but does NOT hash to the anchor is called out", async () => {
        fetchCappedContentMock.mockResolvedValue(served(canonicalize({ ...SPEC, title: "Edited in place" })));
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();

        const verdict = await screen.findByTestId("stored-verdict-clause-figaro-applicable-law");
        expect(verdict.textContent).toMatch(/does NOT reproduce the anchor/i);
        expect(verdict.textContent).toMatch(/not the document the chain names/i);
    });

    it("bytes that will not parse recompute nothing, and say so", async () => {
        fetchCappedContentMock.mockResolvedValue(served("<html>gateway error page</html>"));
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();

        const verdict = await screen.findByTestId("stored-verdict-clause-figaro-applicable-law");
        expect(verdict.textContent).toMatch(/do not parse/i);
        // Untrusted served content reaches the page as TEXT, never as markup.
        const pre = screen.getByTestId("stored-json-clause-figaro-applicable-law");
        expect(pre.textContent).toBe("<html>gateway error page</html>");
        expect(pre.querySelector("html")).toBeNull();
    });

    it("an honest document shows no 'reads differently' statement", async () => {
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();
        await screen.findByTestId("stored-verdict-clause-figaro-applicable-law");
        expect(screen.queryByTestId("stored-differs-clause-figaro-applicable-law")).toBeNull();
    });

    it("a repeated key is stated, and the value that was hashed is shown beside the served bytes", async () => {
        const text = `{"clauseId":"${SPEC.clauseId}","version":1,"title":"Applicable law","title":"Something else","description":"${SPEC.description}","fields":${JSON.stringify(SPEC.fields)}}`;
        const hashed = { ...SPEC, title: "Something else" };
        fetchCappedContentMock.mockResolvedValue(served(text));
        mount({ anchoredHash: computeClauseKey(hashed) });
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();

        // The served bytes stay verbatim; the difference is stated, not hidden.
        expect((await screen.findByTestId("stored-json-clause-figaro-applicable-law")).textContent).toBe(text);
        const differs = screen.getByTestId("stored-differs-clause-figaro-applicable-law");
        expect(differs.textContent).toMatch(/repeat a key/i);
        expect(differs.textContent).toMatch(/LAST occurrence/);
        const parsed = screen.getByTestId("stored-parsed-clause-figaro-applicable-law");
        expect(parsed.textContent).toBe(canonicalize(hashed));
        expect(parsed.textContent).not.toContain("Applicable law");
    });

    it("a dropped __proto__ key is stated", async () => {
        const text = `{"__proto__":{"admin":true},"clauseId":"${SPEC.clauseId}","version":1,"title":"${SPEC.title}","description":"${SPEC.description}","fields":${JSON.stringify(SPEC.fields)}}`;
        fetchCappedContentMock.mockResolvedValue(served(text));
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();

        const differs = await screen.findByTestId("stored-differs-clause-figaro-applicable-law");
        expect(differs.textContent).toMatch(/__proto__/);
        expect(differs.textContent).toMatch(/drops/);
        expect(screen.getByTestId("stored-parsed-clause-figaro-applicable-law").textContent).not.toContain("admin");
    });

    it("an unserved document renders nothing — no error text, no verdict", async () => {
        fetchCappedContentMock.mockResolvedValue({ ok: false, status: 504, statusText: "Gateway Timeout", bytes: null });
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();

        await waitFor(() => expect(screen.queryByTestId("stored-reading-clause-figaro-applicable-law")).toBeNull());
        expect(screen.queryByTestId("stored-unreachable-clause-figaro-applicable-law")).toBeNull();
        expect(document.body.textContent).not.toMatch(/Gateway Timeout|No gateway served/);
        expect(screen.queryByTestId("stored-json-clause-figaro-applicable-law")).toBeNull();
    });

    it("a read that throws renders nothing, and nothing of the thrown error", async () => {
        fetchCappedContentMock.mockRejectedValue(new Error("TypeError: fetch failed at internal-gateway:5001"));
        mount();
        screen.getByTestId("stored-toggle-clause-figaro-applicable-law").click();

        await waitFor(() => expect(screen.queryByTestId("stored-reading-clause-figaro-applicable-law")).toBeNull());
        expect(screen.queryByTestId("stored-unreachable-clause-figaro-applicable-law")).toBeNull();
        expect(document.body.textContent).not.toContain("internal-gateway");
        expect(screen.queryByTestId("stored-json-clause-figaro-applicable-law")).toBeNull();
    });

    it("a process design's note names the PROCESS DESIGN ROOT its anchor covers, not the whole document", async () => {
        const processDesign = {
            name: "Equipment hire",
            summary: "Editorial wording, outside the anchor.",
            agreements: [{ id: "agreement-0", agreementHash: `0x${"a1".repeat(32)}`, clauses: {} }],
        };
        const hash = processDesignHashOf(processDesign as Parameters<typeof processDesignHashOf>[0]);
        fetchCappedContentMock.mockResolvedValue(served(JSON.stringify(processDesign, null, 2)));
        mount({ id: "process-design-1", anchoredHash: hash, anchor: "process-design-hash" });
        screen.getByTestId("stored-toggle-process-design-1").click();

        expect((await screen.findByTestId("stored-verdict-process-design-1")).textContent).toMatch(/reproduces the anchor/i);
        const panel = screen.getByTestId("stored-panel-process-design-1");
        expect(panel.textContent).toMatch(/process design hash/i);
        expect(panel.textContent).toMatch(/editorial wording rides in the same document/i);
    });
});
