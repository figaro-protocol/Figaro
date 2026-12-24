/**
 * `ClientInit` (`components/runtime/ClientInit.tsx`): what the page does for a
 * browser test, by the `?e2e=` value in the address, and that it does none of
 * it for a visitor.
 *
 * - `devnet` and every `devnet-…` value: the injected wallet is connected with
 *   no click, the wallet's state is published on `window.__FIGARO_WALLET__`,
 *   and two calls are offered on `window` and withdrawn on unmount.
 * - `mock`: `window.__FIGARO_MOCK_API__` writes orders to `figaro-storage`.
 * - no value: nothing is connected and nothing is put on `window`.
 *
 * The helpers' flag is read once when its module loads, from the address, so
 * each case sets the address and then loads the component afresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { calculateBonds } from "@figaro-protocol/sdk";

const WALLET = "0x00000000000000000000000000000000000000b2";
const INJECTED = { id: "injected", type: "injected" };
const ANNOUNCED = { id: "io.wallet", type: "announced" };

const m = vi.hoisted(() => ({
    address: undefined as string | undefined,
    connectors: [] as { id: string; type: string }[],
    connect: vi.fn(),
    pinJSON: vi.fn(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock(
    { address: () => m.address, chainId: 31337 },
    { useConnect: () => ({ connect: m.connect, connectors: m.connectors }) },
));
vi.mock("@/lib/shared/ipfsService", () => ({ DEFAULT_IPFS_SERVICE: { pinJSON: m.pinJSON } }));

type TestWindow = Window & {
    ethereum?: unknown;
    __FIGARO_WALLET__?: unknown;
    __FIGARO_DEVNET_CONNECT__?: () => void;
    __FIGARO_SET_VIEWED_PROCESS_ID__?: (id: string | null) => void;
    __FIGARO_MOCK_API__?: {
        createOrder: (o: Record<string, unknown>) => Promise<{ processId: string; orderId: number; ipfsHash: string | null }>;
        subOrder: (o: Record<string, unknown>) => Promise<{ processId: string; orderId: number; ipfsHash: string | null }>;
    };
};
const win = window as unknown as TestWindow;

/** Load the component as a page at `search` loads it, and render it. */
async function mountAt(search: string) {
    window.history.replaceState(null, "", `/${search}`);
    vi.resetModules();
    const { default: ClientInit } = await import("@/components/runtime/ClientInit");
    return render(<ClientInit />);
}

const kept = () => JSON.parse(localStorage.getItem("figaro-storage") ?? "null") as {
    state: {
        orders: Record<string, Record<string, unknown>>;
        processes: Record<string, { orderIds: string[]; ipfs?: string; totalPayment: string }>;
        currentProcessId: string;
    };
};

beforeEach(() => {
    vi.clearAllMocks();
    m.address = undefined;
    m.connectors = [ANNOUNCED, INJECTED];
    m.pinJSON.mockRejectedValue(new Error("no IPFS node"));
    localStorage.clear();
});

afterEach(() => {
    delete win.ethereum;
    delete win.__FIGARO_WALLET__;
    delete win.__FIGARO_MOCK_API__;
    window.history.replaceState(null, "", "/");
});

describe("ClientInit, for a visitor (no ?e2e=)", () => {
    it("connects nothing and puts nothing on window", async () => {
        const request = vi.fn();
        win.ethereum = { request };
        await mountAt("");
        expect(m.connect).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
        expect(win.__FIGARO_WALLET__).toBeUndefined();
        expect(win.__FIGARO_DEVNET_CONNECT__).toBeUndefined();
        expect(win.__FIGARO_SET_VIEWED_PROCESS_ID__).toBeUndefined();
        expect(win.__FIGARO_MOCK_API__).toBeUndefined();
    });

    it("does the same for a value that is neither mock nor of the devnet family", async () => {
        await mountAt("?e2e=devnetx");
        expect(m.connect).not.toHaveBeenCalled();
        expect(win.__FIGARO_WALLET__).toBeUndefined();
        expect(win.__FIGARO_MOCK_API__).toBeUndefined();
    });
});

describe.each(["?e2e=devnet", "?e2e=devnet-share"])("ClientInit at %s", (search) => {
    it("asks the injected provider for its accounts and connects the injected connector, not an announced one", async () => {
        const request = vi.fn(async () => [WALLET]);
        win.ethereum = { request };
        const asked = vi.fn();
        window.addEventListener("eip6963:requestProvider", asked);
        await mountAt(search);
        window.removeEventListener("eip6963:requestProvider", asked);
        expect(asked).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith({ method: "eth_requestAccounts" });
        expect(m.connect).toHaveBeenCalledTimes(1);
        expect(m.connect).toHaveBeenCalledWith({ connector: INJECTED });
    });

    it("connects nothing while no injected connector is listed, and connects it once it is", async () => {
        m.connectors = [ANNOUNCED];
        const { rerender } = await mountAt(search);
        expect(m.connect).not.toHaveBeenCalled();
        m.connectors = [ANNOUNCED, INJECTED];
        const { default: ClientInit } = await import("@/components/runtime/ClientInit");
        rerender(<ClientInit />);
        expect(m.connect).toHaveBeenCalledWith({ connector: INJECTED });
    });

    it("does not connect again a wallet that is connected", async () => {
        m.address = WALLET;
        const request = vi.fn();
        win.ethereum = { request };
        await mountAt(search);
        expect(m.connect).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
    });

    it("publishes the wallet's state on window: no address before it connects, then its address and chain", async () => {
        const { rerender } = await mountAt(search);
        expect(win.__FIGARO_WALLET__).toEqual({ isConnected: false, address: null, chainId: 31337 });
        m.address = WALLET;
        const { default: ClientInit } = await import("@/components/runtime/ClientInit");
        rerender(<ClientInit />);
        expect(win.__FIGARO_WALLET__).toEqual({ isConnected: true, address: WALLET, chainId: 31337 });
    });

    it("offers a connect call on window that connects the injected connector, and withdraws it on unmount", async () => {
        m.address = WALLET;
        const { unmount } = await mountAt(search);
        win.__FIGARO_DEVNET_CONNECT__?.();
        expect(m.connect).toHaveBeenCalledTimes(1);
        expect(m.connect).toHaveBeenCalledWith({ connector: INJECTED });
        unmount();
        expect(win.__FIGARO_DEVNET_CONNECT__).toBeUndefined();
        expect(win.__FIGARO_SET_VIEWED_PROCESS_ID__).toBeUndefined();
    });

    it("offers a call that sets the viewed process and asks for its reload", async () => {
        await mountAt(search);
        const { useOrderStore } = await import("@/lib/core/store");
        const before = useOrderStore.getState().processReloadKey;
        win.__FIGARO_SET_VIEWED_PROCESS_ID__?.("0xprocess");
        expect(useOrderStore.getState().viewedProcessId).toBe("0xprocess");
        expect(useOrderStore.getState().processReloadKey).toBe(before + 1);
    });

    it("offers no mock API", async () => {
        await mountAt(search);
        expect(win.__FIGARO_MOCK_API__).toBeUndefined();
    });
});

describe("ClientInit at ?e2e=mock", () => {
    const wei = 2_500_000_000_000_000_000n;

    it("connects nothing and publishes no wallet state", async () => {
        await mountAt("?e2e=mock");
        expect(m.connect).not.toHaveBeenCalled();
        expect(win.__FIGARO_WALLET__).toBeUndefined();
    });

    it("createOrder writes one order and its process, the payment in 18 decimals and the bonds the SDK computes", async () => {
        await mountAt("?e2e=mock");
        const made = await win.__FIGARO_MOCK_API__!.createOrder({ counterparty: "0xseller", payment: "2.5", origin: "Lisbon", destination: "Porto" });
        expect(made.ipfsHash).toBeNull();
        const { state } = kept();
        expect(state.currentProcessId).toBe(made.processId);
        expect(Object.keys(state.orders)).toEqual([String(made.orderId)]);
        const bonds = calculateBonds(wei, wei);
        expect(state.orders[String(made.orderId)]).toMatchObject({
            id: String(made.orderId),
            processId: made.processId,
            seller: "0xseller",
            payment: wei.toString(),
            runningTotal: wei.toString(),
            sellerBond: bonds.sellerBond.toString(),
            buyerBond: bonds.buyerBond.toString(),
            state: 0,
            parentOrderIds: [],
            origin: "Lisbon",
            destination: "Porto",
        });
        expect(state.processes[made.processId]).toMatchObject({
            id: made.processId,
            orderIds: [String(made.orderId)],
            totalPayment: wei.toString(),
            totalValue: wei.toString(),
            resolved: false,
        });
        expect(state.processes[made.processId].ipfs).toBeUndefined();
    });

    it("createOrder with nothing given writes a zero payment and an empty seller", async () => {
        await mountAt("?e2e=mock");
        const made = await win.__FIGARO_MOCK_API__!.createOrder({});
        expect(kept().state.orders[String(made.orderId)]).toMatchObject({ seller: "", payment: "0", sellerBond: "0", buyerBond: "0", origin: "", destination: "" });
    });

    it("records the pinned document's hash on the process when the pin succeeds", async () => {
        m.pinJSON.mockResolvedValue("bafyPinned");
        await mountAt("?e2e=mock");
        const made = await win.__FIGARO_MOCK_API__!.createOrder({ payment: "1" });
        expect(made.ipfsHash).toBe("bafyPinned");
        expect(kept().state.processes[made.processId].ipfs).toBe("bafyPinned");
    });

    it("subOrder adds its order to the kept process, with its parents, beside the order already there", async () => {
        await mountAt("?e2e=mock");
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(1_000);
        const root = await win.__FIGARO_MOCK_API__!.createOrder({ counterparty: "0xseller", payment: "1" });
        now.mockReturnValue(2_000);
        const sub = await win.__FIGARO_MOCK_API__!.subOrder({ processId: root.processId, seller: "0xcourier", payment: "2.5", parentOrderIds: [1_000] });
        now.mockRestore();
        expect(sub).toEqual({ processId: root.processId, orderId: 2_000, ipfsHash: null });
        const { state } = kept();
        expect(Object.keys(state.orders).sort()).toEqual(["1000", "2000"]);
        expect(state.orders["2000"]).toMatchObject({ processId: root.processId, seller: "0xcourier", payment: wei.toString(), parentOrderIds: [1_000] });
        expect(state.processes[root.processId].orderIds).toEqual(["1000", "2000"]);
    });

    it("subOrder with nothing kept writes the order and a process of its own", async () => {
        await mountAt("?e2e=mock");
        const sub = await win.__FIGARO_MOCK_API__!.subOrder({ processId: "0xp1", payment: "1" });
        const { state } = kept();
        expect(state.currentProcessId).toBe("0xp1");
        expect(state.processes["0xp1"].orderIds).toEqual([String(sub.orderId)]);
        expect(state.orders[String(sub.orderId)]).toMatchObject({ seller: "", parentOrderIds: [] });
    });

    it("subOrder for a process the kept state does not hold opens that process with the one order", async () => {
        await mountAt("?e2e=mock");
        const root = await win.__FIGARO_MOCK_API__!.createOrder({ payment: "1" });
        const sub = await win.__FIGARO_MOCK_API__!.subOrder({ processId: "0xp2", payment: "1" });
        const { state } = kept();
        expect(state.processes["0xp2"].orderIds).toEqual([String(sub.orderId)]);
        expect(state.processes[root.processId].orderIds).toEqual([String(root.orderId)]);
    });

    it("keeps an API another script already put on window", async () => {
        const theirs = { createOrder: vi.fn(), subOrder: vi.fn() };
        win.__FIGARO_MOCK_API__ = theirs as never;
        await mountAt("?e2e=mock");
        expect(win.__FIGARO_MOCK_API__).toBe(theirs);
    });
});
