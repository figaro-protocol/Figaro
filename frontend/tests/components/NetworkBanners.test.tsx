/**
 * The two banners that tell a visitor the network could not be read:
 * `RpcBanner` (the node does not answer) and `ConfigurationBanner` (the build
 * names no deployment). Each shows only on its own condition, and the node's
 * banner goes when the node answers again.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
    client: undefined as { getBlockNumber: () => Promise<bigint> } | undefined,
    missing: [] as string[],
    missingRegistries: [] as string[],
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => mocks.client }));
vi.mock("@/lib/core/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/contracts")>()),
    getMissingContractEnv: () => mocks.missing,
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getMissingRegistryEnv: () => mocks.missingRegistries,
}));

import { RpcBanner } from "@/components/runtime/RpcBanner";
import { ConfigurationBanner } from "@/components/runtime/ConfigurationBanner";

const UNREACHABLE = "RPC unreachable";

describe("RpcBanner", () => {
    const shown = window as { figaroPublicClient?: unknown };
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => {
        vi.useRealTimers();
        delete shown.figaroPublicClient;
    });

    it("the page's endpoint refuses while a development build's console client answers: the banner", async () => {
        shown.figaroPublicClient = { getBlockNumber: async () => 7n };
        mocks.client = { getBlockNumber: async () => { throw new Error("connection refused"); } };
        const { container } = render(<RpcBanner />);
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        expect(container.textContent).toContain(UNREACHABLE);
    });

    it("a node that answers: no banner", async () => {
        mocks.client = { getBlockNumber: async () => 7n };
        const { container } = render(<RpcBanner />);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(container.textContent).toBe("");
    });

    it("no banner while the first attempts are in flight", async () => {
        // A node that never answers: only the attempts' own timeouts end them.
        mocks.client = { getBlockNumber: () => new Promise<bigint>(() => {}) };
        const { container } = render(<RpcBanner />);
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(container.textContent).toBe("");
        // 1.5 s, 2.5 s and 4 s, one after another.
        await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
        expect(container.textContent).toContain(UNREACHABLE);
    });

    it("a node that refuses every attempt: the banner, which goes when a later poll is answered", async () => {
        let up = false;
        mocks.client = { getBlockNumber: async () => { if (!up) throw new Error("connection refused"); return 9n; } };
        const { container } = render(<RpcBanner />);
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        expect(container.textContent).toContain(UNREACHABLE);
        up = true;
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        expect(container.textContent).toBe("");
    });

    it("no client at all: the banner", async () => {
        mocks.client = undefined;
        // The shared stand-in answers a default client when none is given; this case hands wagmi's own `undefined`.
        const { container } = render(<RpcBanner />);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(container.textContent).toContain(UNREACHABLE);
    });
});

describe("ConfigurationBanner", () => {
    it("a build that names its deployment: no banner", () => {
        mocks.missing = [];
        mocks.missingRegistries = [];
        expect(render(<ConfigurationBanner />).container.innerHTML).toBe("");
    });

    it("a build that lacks variables: the banner names each one", () => {
        mocks.missing = ["NEXT_PUBLIC_CORE_ADDRESS"];
        mocks.missingRegistries = ["NEXT_PUBLIC_KEY_REGISTRY_ADDRESS"];
        const text = render(<ConfigurationBanner />).container.textContent ?? "";
        expect(text).toContain("Runtime configuration is incomplete.");
        expect(text).toContain("Missing env vars: NEXT_PUBLIC_CORE_ADDRESS, NEXT_PUBLIC_KEY_REGISTRY_ADDRESS.");
    });
});
