/**
 * Runtime services are injected, never reached for: a hook handed a service
 * (by option or through `RuntimeServicesProvider`) uses that one, and the
 * default is never called. Every stub here is typed against the real service
 * interface (`satisfies`), so a stub naming a method the service does not have,
 * or missing one it does, fails to compile; every assertion is one the default
 * path would fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { useHandoffCleanup } from "@/lib/data/handoff/useHandoffCleanup";
import { useRegisteredCatalogs } from "@/lib/registries/useRegisteredCatalogs";
import { RuntimeServicesProvider, useRuntimeServices } from "@/lib/data/runtimeServicesContext";
import { DEFAULT_RUNTIME_SERVICES, type RuntimeServices } from "@/lib/data/runtimeServices";
import type { MemberCatalog } from "@/lib/registries/types";
import type { DiscoveryService } from "@/lib/registries/discoveryService";
import type { HandoffPersistenceService } from "@/lib/data/handoff/handoffPersistenceService";
import type { IpfsService } from "@/lib/shared/ipfsService";
import { computeCheckoutHash, type Agreement, type CoreEvents } from "@figaro-protocol/sdk";
import { publishAgreement } from "@/lib/data/agreementPublish";
import { getOrCreateOrderEcdhKeypair, getOrderEcdhKeypair } from "@/lib/data/handoff/ecdh";

const WALLET = "0x1234567890123456789012345678901234567890" as const;
// The order watcher the hook subscribes through: its delivery callback, kept
// so the test hands it the chain's resolutions.
const watcher = vi.hoisted(() => ({ onEvents: undefined as ((events: CoreEvents) => void) | undefined }));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({
    useWatchOrderEvents: (onEvents: (events: CoreEvents) => void, enabled: boolean) => {
        watcher.onEvents = enabled ? onEvents : undefined;
        return { status: "pending" };
    },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET }));

// The list of keys (process design kind) the members' claimed bindings are
// checked against — resolved (empty) so the catalog read proceeds. One stable reference: the hook keys on its identity.
const PUBLISHED = vi.hoisted(() => ({ read: { status: "present", value: [] as unknown[] } }));
vi.mock("@/lib/registries/useProcessRegistry", () => ({ usePublishedAssemblies: () => PUBLISHED }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));

const injectedMember: MemberCatalog = {
    name: "Injected Member",
    description: "Injected discovery result",
    specialty: "Ceramics",
    image: "",
    address: "0x0000000000000000000000000000000000000011",
    items: [],
    acceptedTokens: [],
};

const wrapperFor = (services: RuntimeServices) =>
    function Wrapper({ children }: { children: ReactNode }) {
        return <RuntimeServicesProvider services={services}>{children}</RuntimeServicesProvider>;
    };

beforeEach(() => {
    watcher.onEvents = undefined;
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("runtime service injection", () => {
    it("useRegisteredCatalogs reads through the injected discovery service, never the default", async () => {
        const defaultList = vi.spyOn(DEFAULT_RUNTIME_SERVICES.discovery, "listCatalogs");
        const defaultConfigured = vi.spyOn(DEFAULT_RUNTIME_SERVICES.discovery, "isRegistryConfigured");
        const service = {
            isRegistryConfigured: vi.fn(() => true),
            listCatalogs: vi.fn(async () => ({ catalogs: [injectedMember] })),
        } satisfies DiscoveryService;

        const { result } = renderHook(() => useRegisteredCatalogs({ service }));

        await waitFor(() => expect(result.current.read).toEqual({ status: "present", value: [injectedMember] }));
        expect(service.listCatalogs).toHaveBeenCalledWith(31337, new Set(), { ownAct: false });
        expect(defaultList).not.toHaveBeenCalled();
        expect(defaultConfigured).not.toHaveBeenCalled();
    });

    it("an injected discovery service that says the registry is unconfigured is not read", async () => {
        const service = {
            isRegistryConfigured: vi.fn(() => false),
            listCatalogs: vi.fn(async () => ({ catalogs: [injectedMember] })),
        } satisfies DiscoveryService;
        const { result } = renderHook(() => useRegisteredCatalogs({ service }));
        await waitFor(() => expect(result.current.read).toEqual({ status: "absent" }));
        expect(service.isRegistryConfigured).toHaveBeenCalled();
        expect(service.listCatalogs).not.toHaveBeenCalled();
    });

    it("an agreement a consumer pins goes through the injected evidence transport, never the default", async () => {
        // A distinct object with the real IpfsService's methods; its pin answers with its own address.
        const evidenceTransport: IpfsService = Object.create(DEFAULT_RUNTIME_SERVICES.evidenceTransport);
        evidenceTransport.pinJSON = vi.fn(async () => "bafyinjected");
        evidenceTransport.buildURI = vi.fn((cid: string) => `ipfs://${cid}`);
        const defaultPin = vi.spyOn(DEFAULT_RUNTIME_SERVICES.evidenceTransport, "pinJSON");
        const services = { ...DEFAULT_RUNTIME_SERVICES, evidenceTransport } satisfies RuntimeServices;

        // The consumer's own step: the transport its services carry, into the
        // pin it makes (`orderPendingSellerSignature` re-pins an agreement it witnessed this way).
        const { result } = renderHook(() => useRuntimeServices(), { wrapper: wrapperFor(services) });
        const agreement: Agreement = { version: "a1", buyer: WALLET, seller: injectedMember.address as `0x${string}`, clauses: [] };
        const pinned = await publishAgreement(agreement, { evidenceTransport: result.current.evidenceTransport, holder: null });

        expect(evidenceTransport.pinJSON).toHaveBeenCalledTimes(1);
        expect(pinned).toEqual({ checkoutHash: computeCheckoutHash(agreement), cid: "bafyinjected", uri: "ipfs://bafyinjected" });
        expect(defaultPin).not.toHaveBeenCalled();
    });

    it("useHandoffCleanup sweeps and purges through the injected persistence service, never the default", async () => {
        const defaultSweep = vi.spyOn(DEFAULT_RUNTIME_SERVICES.handoffPersistence, "sweepDuePurges");
        const defaultSchedule = vi.spyOn(DEFAULT_RUNTIME_SERVICES.handoffPersistence, "schedulePurge");
        const handoffPersistence = {
            purgeHandoffArtifacts: vi.fn(),
            schedulePurge: vi.fn(),
            sweepDuePurges: vi.fn(),
        } satisfies HandoffPersistenceService;
        const services = { ...DEFAULT_RUNTIME_SERVICES, handoffPersistence } satisfies RuntimeServices;

        renderHook(() => useHandoffCleanup(), { wrapper: wrapperFor(services) });

        await waitFor(() => expect(handoffPersistence.sweepDuePurges).toHaveBeenCalledWith(WALLET));
        // The order watcher is on: resolveProcess emits OrderResolved per order.
        await waitFor(() => expect(watcher.onEvents).toBeDefined());
        const resolved: CoreEvents = {
            orderCommitted: [],
            orderResolved: [{ orderHash: `0x${"0d".repeat(32)}`, processId: `0x${"ab".repeat(32)}`, sellerPayout: 30n, buyerPayout: 10n, blockNumber: 11 }],
            processResolved: [],
        };

        // The chain resolves an order: its key material is purged through the injected service.
        act(() => watcher.onEvents!(resolved));
        expect(handoffPersistence.schedulePurge).toHaveBeenCalledWith(WALLET, `0x${"ab".repeat(32)}`, `0x${"0d".repeat(32)}`, 0);

        // The same resolution delivered again is purged once.
        act(() => watcher.onEvents!(resolved));
        expect(handoffPersistence.schedulePurge).toHaveBeenCalledTimes(1);

        expect(defaultSweep).not.toHaveBeenCalled();
        expect(defaultSchedule).not.toHaveBeenCalled();
    });

    it("useHandoffCleanup removes, on mount, a sealed hand-off key made more than 24 hours ago and keeps a younger one", async () => {
        // An order that never resolves has no OrderResolved to purge its key
        // by, so the hook bounds the key by age when a page opens.
        sessionStorage.clear();
        const HOUR = 60 * 60 * 1000;
        const now = Date.now();
        const clock = vi.spyOn(Date, "now");
        clock.mockReturnValue(now - 25 * HOUR);
        getOrCreateOrderEcdhKeypair(WALLET, "order-abandoned");
        clock.mockReturnValue(now - 23 * HOUR);
        getOrCreateOrderEcdhKeypair(WALLET, "order-open");
        clock.mockReturnValue(now);
        const handoffPersistence = {
            purgeHandoffArtifacts: vi.fn(),
            schedulePurge: vi.fn(),
            sweepDuePurges: vi.fn(),
        } satisfies HandoffPersistenceService;

        renderHook(() => useHandoffCleanup({ handoffPersistence }));

        await waitFor(() => expect(getOrderEcdhKeypair(WALLET, "order-abandoned")).toBeNull());
        expect(getOrderEcdhKeypair(WALLET, "order-open")).not.toBeNull();
    });
});
