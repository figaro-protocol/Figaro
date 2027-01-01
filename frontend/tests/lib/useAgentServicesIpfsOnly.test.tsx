/**
 * useAgentServices reads a member's metadata document IPFS-only, like every
 * other member read: an http(s) metadataURI reads as a human participant and
 * no request leaves for the host the member chose; an ipfs:// one is read
 * through the viewer's gateway.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const fetchCappedBinaryMock = vi.hoisted(() => vi.fn());
/** The address the members registry names as the member's profile. */
const registered = vi.hoisted(() => ({ uri: "" }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => registered.uri,
}));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/ipfsService")>()),
    fetchCappedBinary: fetchCappedBinaryMock,
}));

import { useAgentServices } from "@/lib/registries/useMembersRegistry";
import { MEMBER_WALLET as MEMBER } from "../support/writeSiteMock";
import { expectGatewayRead, expectNoRequest, servedBytes as serves, uriOfText } from "../support/contentAddress";

const EMPTY = JSON.stringify({ services: {} });

describe("useAgentServices — the metadata document is read IPFS-only", () => {
    beforeEach(() => {
        fetchCappedBinaryMock.mockReset();
        fetchCappedBinaryMock.mockResolvedValue(serves(EMPTY));
    });

    /** The services read for a member whose registration names `uri`. */
    async function servicesAt(uri: string) {
        registered.uri = uri;
        const { result } = renderHook(() => useAgentServices(MEMBER));
        await waitFor(() => expect(result.current.isLoading).toBe(false));
        return result.current.data;
    }

    it("reads an http(s) metadataURI as absent, with no request to the member-chosen host", async () => {
        await expectNoRequest(fetchCappedBinaryMock, EMPTY, async () => {
            const result = await servicesAt("https://tracker.example/agent.json");
            expect(result).toMatchObject({ reachable: false });
        });
    });

    it("reads an ipfs:// metadataURI through the viewer's gateway", async () => {
        const uri = uriOfText(EMPTY);
        await servicesAt(uri);
        expect(fetchCappedBinaryMock).toHaveBeenCalledTimes(1);
        expectGatewayRead(fetchCappedBinaryMock, uri);
    });

    it("reads a document that does not parse as a member profile as absent, whatever services it names", async () => {
        // No `name`: not a member profile, so nothing in it surfaces.
        const text = JSON.stringify({ services: { mcp: "https://agent.example/mcp" } });
        fetchCappedBinaryMock.mockResolvedValue(serves(text));
        const result = await servicesAt(uriOfText(text));
        expect(result).toMatchObject({ reachable: false, services: {} });
    });

    it("reads the services a well-formed profile declares", async () => {
        const text = JSON.stringify({ name: "Agent", services: { mcp: "https://agent.example/mcp" } });
        fetchCappedBinaryMock.mockResolvedValue(serves(text));
        const result = await servicesAt(uriOfText(text));
        expect(result).toMatchObject({ reachable: true, services: { mcp: "https://agent.example/mcp" } });
    });
});
