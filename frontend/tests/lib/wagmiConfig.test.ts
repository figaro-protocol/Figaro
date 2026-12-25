/**
 * The wagmi config of the pages that mount the wallet stack
 * (`lib/shared/wagmi.ts`): one chain, the page's deployment's, and where its
 * reads go.
 *
 * A visitor who named an RPC endpoint of their own is read through it and
 * through nothing else. Otherwise a connected wallet's own provider serves the
 * reads first, with the site's endpoints behind it. Reads are never batched:
 * the batching contract may not be deployed on the chain.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const CHAIN = { id: 31337, name: "Local" };
const CONNECTORS = [{ id: "injected" }];

const m = vi.hoisted(() => ({
    createConfig: vi.fn((options: unknown) => ({ made: options })),
    mockAwareHttp: vi.fn((...args: unknown[]) => ({ transport: "http", args })),
    connectorFirstTransport: vi.fn((...args: unknown[]) => ({ transport: "wallet-first", args })),
    attachDevProvider: vi.fn(),
    attachTestSigner: vi.fn(),
    userRpcOverride: undefined as string | undefined,
}));

vi.mock("wagmi", () => ({ createConfig: m.createConfig }));
vi.mock("@/lib/shared/chains", () => ({ activeChain: CHAIN }));
vi.mock("@/lib/shared/connectors", () => ({ connectors: CONNECTORS, connectorFirstTransport: m.connectorFirstTransport }));
vi.mock("@/lib/shared/mockTransport", () => ({ mockAwareHttp: m.mockAwareHttp }));
vi.mock("@/lib/shared/devShims", () => ({ attachDevProvider: m.attachDevProvider, attachTestSigner: m.attachTestSigner }));
vi.mock("@/lib/shared/publicClient", () => ({
    get userRpcOverride() { return m.userRpcOverride; },
    get pageRpcUrls() { return m.userRpcOverride ? [m.userRpcOverride] : ["https://site-a.example", "https://site-b.example"]; },
    get pageRpcUrl() { return m.userRpcOverride ?? "https://site-a.example"; },
}));

type Made = { chains: unknown[]; transports: Record<number, unknown>; connectors: unknown; multiInjectedProviderDiscovery: boolean; ssr?: boolean };

async function load(): Promise<{ config: unknown; made: Made }> {
    vi.resetModules();
    const { config } = await import("@/lib/shared/wagmi");
    return { config, made: m.createConfig.mock.calls.at(-1)?.[0] as Made };
}

beforeEach(() => {
    vi.clearAllMocks();
    m.userRpcOverride = undefined;
});

describe("the wagmi config", () => {
    it("is what createConfig made, for the page's one chain and its connectors", async () => {
        const { config, made } = await load();
        expect(config).toEqual({ made });
        expect(made.chains).toEqual([CHAIN]);
        expect(made.connectors).toBe(CONNECTORS);
        expect(Object.keys(made.transports)).toEqual([String(CHAIN.id)]);
    });

    it("with no endpoint of the visitor's own, reads through a connected wallet first and the site's endpoints behind it, unbatched", async () => {
        const { made } = await load();
        expect(made.transports[CHAIN.id]).toEqual({ transport: "wallet-first", args: [["https://site-a.example", "https://site-b.example"], { batch: false }] });
        expect(m.mockAwareHttp).not.toHaveBeenCalled();
    });

    it("with an endpoint of the visitor's own, reads through that endpoint alone, unbatched, and never through the wallet", async () => {
        m.userRpcOverride = "https://my-node.example";
        const { made } = await load();
        expect(made.transports[CHAIN.id]).toEqual({ transport: "http", args: ["https://my-node.example", { batch: false }] });
        expect(m.connectorFirstTransport).not.toHaveBeenCalled();
    });

    it("discovers every wallet the browser announces, and restores the connection on load, not after mount", async () => {
        const { made } = await load();
        expect(made.multiInjectedProviderDiscovery).toBe(true);
        expect(made.ssr).toBeUndefined();
    });

    it("attaches the development provider and the test signer when it loads, once each", async () => {
        await load();
        expect(m.attachDevProvider).toHaveBeenCalledTimes(1);
        expect(m.attachTestSigner).toHaveBeenCalledTimes(1);
    });
});
