/**
 * useAgentServices reads a member's metadata document IPFS-only, like every
 * other member read: an http(s) metadataURI reads as a human participant and
 * no request leaves for the host the member chose; an ipfs:// one is read
 * through the viewer's gateway.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { renderHook } from "@testing-library/react";

const fetchCappedBinaryMock = vi.hoisted(() => vi.fn());
const captured = vi.hoisted(() => ({ fetcher: undefined as undefined | ((uri: string) => Promise<unknown>) }));

vi.mock("@/lib/registries/useAsyncMemberResource", () => ({
    useAsyncMemberResource: (_address: unknown, options: { fetcher: (uri: string) => Promise<unknown> }) => {
        captured.fetcher = options.fetcher;
        return { data: null, isLoading: false, error: null, refetch: () => {} };
    },
}));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/ipfsService")>()),
    fetchCappedBinary: fetchCappedBinaryMock,
}));

import { useAgentServices } from "@/lib/registries/useMembersRegistry";

const MEMBER = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;

/** The URI a member records for `text`: its raw CIDv1 in base16, the form the fetcher recomputes. */
function uriOf(text: string): string {
    return `ipfs://f01551220${createHash("sha256").update(text).digest("hex")}`;
}
/** What the binary reader returns for a gateway that serves exactly `text`. */
function serves(text: string) {
    return { ok: true, status: 200, statusText: "OK", bytes: new TextEncoder().encode(text) };
}
const EMPTY = JSON.stringify({ services: {} });

describe("useAgentServices — the metadata document is read IPFS-only", () => {
    beforeEach(() => {
        fetchCappedBinaryMock.mockReset();
        fetchCappedBinaryMock.mockResolvedValue(serves(EMPTY));
        renderHook(() => useAgentServices(MEMBER));
    });

    it("reads an http(s) metadataURI as absent, with no request to the member-chosen host", async () => {
        const direct = vi.fn(async () => new Response(EMPTY));
        vi.stubGlobal("fetch", direct);
        try {
            const result = await captured.fetcher!("https://tracker.example/agent.json");
            expect(result).toMatchObject({ reachable: false });
            expect(fetchCappedBinaryMock).not.toHaveBeenCalled();
            expect(direct).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("reads an ipfs:// metadataURI through the viewer's gateway", async () => {
        const uri = uriOf(EMPTY);
        await captured.fetcher!(uri);
        expect(fetchCappedBinaryMock).toHaveBeenCalledOnce();
        expect(String(fetchCappedBinaryMock.mock.calls[0][0])).toMatch(new RegExp(`/ipfs/${uri.slice("ipfs://".length)}$`));
    });

    it("reads a document that does not parse as a member profile as absent, whatever services it names", async () => {
        // No `name`: not a member profile, so nothing in it surfaces.
        const text = JSON.stringify({ services: { mcp: "https://agent.example/mcp" } });
        fetchCappedBinaryMock.mockResolvedValue(serves(text));
        const result = await captured.fetcher!(uriOf(text));
        expect(result).toMatchObject({ reachable: false, services: {} });
    });

    it("reads the services a well-formed profile declares", async () => {
        const text = JSON.stringify({ name: "Agent", services: { mcp: "https://agent.example/mcp" } });
        fetchCappedBinaryMock.mockResolvedValue(serves(text));
        const result = await captured.fetcher!(uriOf(text));
        expect(result).toMatchObject({ reachable: true, services: { mcp: "https://agent.example/mcp" } });
    });
});
