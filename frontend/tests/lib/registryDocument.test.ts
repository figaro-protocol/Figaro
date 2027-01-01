/**
 * registryDocument.test.ts — the two reads every staked-intent registry's document family
 * shares: the binding by key, and the pinned document verified against its anchor.
 * Absence is null: no binding, an unresolvable URI, a body over the size cap, a document
 * that is not the anchor's. A gateway that did not answer with the document is a read
 * that failed, and the read rejects. A rejected document is reported once to the
 * family's own failure recorder.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
    urls: new Map<string, string | null>(),
    bodies: new Map<string, { ok: boolean; text: string } | "throw" | "too-large">(),
}));

vi.mock("@/lib/shared/publicClient", () => ({ publicClient: { readContract: async () => { throw new Error("no default client in this test"); } } }));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        DEFAULT_IPFS_SERVICE: { ...actual.DEFAULT_IPFS_SERVICE, resolveFetchUrl: (uri: string) => io.urls.get(uri) ?? null },
        fetchCappedContent: async (url: string) => {
            const body = io.bodies.get(url);
            if (body === "too-large") throw new Error("IPFS document exceeds the maximum size of 8 MB");
            if (body === undefined || body === "throw") throw new Error("unreachable");
            return { ok: body.ok, status: body.ok ? 200 : 404, statusText: "", text: async () => body.text };
        },
    };
});

import { fetchPinnedDocument, readRegistryBinding } from "@/lib/registries/registryDocument";

const REGISTRY = "0x00000000000000000000000000000000000a9e01" as const;
const KIND = `0x${"cd".repeat(32)}` as const;
const KEY = `0x${"ab".repeat(32)}` as const;
const BINDING = ["0x0000000000000000000000000000000000005e11", 7n, false, "ipfs://x"] as const;

describe("readRegistryBinding", () => {
    const clientFor = (result: unknown) => ({ readContract: async () => { if (result instanceof Error) throw result; return result; } }) as never;

    it("names each field of a bound key's row", async () => {
        expect(await readRegistryBinding(REGISTRY, [] as never, KIND, KEY, clientFor(BINDING))).toEqual({
            registeredBy: BINDING[0], registeredAt: 7n, stakeWithdrawn: false, contentURI: "ipfs://x",
        });
    });

    it("is null for an unbound key and a binding with no contentURI, and rejects on a read the chain did not answer", async () => {
        expect(await readRegistryBinding(REGISTRY, [] as never, KIND, KEY, clientFor(["0x0", 0n, false, ""]))).toBeNull();
        expect(await readRegistryBinding(REGISTRY, [] as never, KIND, KEY, clientFor(["0x0", 7n, false, ""]))).toBeNull();
        await expect(readRegistryBinding(REGISTRY, [] as never, KIND, KEY, clientFor(new Error("rpc down")))).rejects.toThrow("rpc down");
    });
});

describe("fetchPinnedDocument", () => {
    beforeEach(() => { io.urls.clear(); io.bodies.clear(); });
    const read = (text: string) => (text === "good" ? { v: 1 } : null);

    it("returns what `read` verifies from the pinned bytes", async () => {
        io.urls.set("ipfs://a", "u-a"); io.bodies.set("u-a", { ok: true, text: "good" });
        const rejected = vi.fn();
        expect(await fetchPinnedDocument("ipfs://a", read, rejected)).toEqual({ v: 1 });
        expect(rejected).not.toHaveBeenCalled();
    });

    it("is null, and reports a rejection once, when the served bytes are not the anchor's document", async () => {
        io.urls.set("ipfs://a", "u-a"); io.bodies.set("u-a", { ok: true, text: "tampered" });
        const rejected = vi.fn();
        expect(await fetchPinnedDocument("ipfs://a", read, rejected)).toBeNull();
        expect(rejected).toHaveBeenCalledTimes(1);
    });

    it("is null without a report for an unresolvable URI and for a body over the size cap", async () => {
        const rejected = vi.fn();
        expect(await fetchPinnedDocument("ipfs://none", read, rejected)).toBeNull();
        io.urls.set("ipfs://a", "u-a"); io.bodies.set("u-a", "too-large");
        expect(await fetchPinnedDocument("ipfs://a", read, rejected)).toBeNull();
        expect(rejected).not.toHaveBeenCalled();
    });

    it("rejects without a report when no gateway answered: an error status, or an unreachable pin", async () => {
        const rejected = vi.fn();
        io.urls.set("ipfs://a", "u-a"); io.bodies.set("u-a", { ok: false, text: "" });
        await expect(fetchPinnedDocument("ipfs://a", read, rejected)).rejects.toThrow();
        io.bodies.set("u-a", "throw");
        await expect(fetchPinnedDocument("ipfs://a", read, rejected)).rejects.toThrow();
        expect(rejected).not.toHaveBeenCalled();
    });
});
