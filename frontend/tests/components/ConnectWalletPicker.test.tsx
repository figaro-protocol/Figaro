/**
 * The connect affordance offers the wallets the browser announced, read at
 * runtime: none, one, or several (`ConnectWallet`, `WalletPicker`,
 * `offeredWallets` in `lib/shared/connectors.ts`).
 *
 * Connectors stand in as wagmi builds them: the bare `injected()` connector
 * (id `injected`, its provider `window.ethereum`) and one connector per
 * EIP-6963 announcement (id the wallet's rdns, its name and icon announced).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Connector } from "wagmi";

const mocks = vi.hoisted(() => ({
    connectors: [] as unknown[],
    connect: vi.fn(),
}));

vi.mock("wagmi", () => ({
    useAccount: () => ({ address: undefined, isConnected: false }),
    useDisconnect: () => ({ disconnect: () => undefined }),
    useConnect: () => ({ connect: mocks.connect }),
    useConnectors: () => mocks.connectors,
}));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
// The QR connector as the loader builds it, stood in: null while `qr` is
// null (no id, or a provider that does not start).
const qrMocks = vi.hoisted(() => ({
    qr: null as unknown,
    loaded: [] as string[],
    drawn: [] as string[],
}));
vi.mock("@/lib/shared/qrWalletConnector", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/qrWalletConnector")>()),
    loadQrWalletConnector: async (id: string) => {
        qrMocks.loaded.push(id);
        return qrMocks.qr;
    },
}));
vi.mock("qrcode", () => ({ toDataURL: async (text: string) => { qrMocks.drawn.push(text); return "data:image/png;base64,QR"; } }));

import { ConnectWallet } from "@/components/shared/ConnectWallet";
import { WalletPicker } from "@/components/shared/WalletPicker";
import { useWalletPicker } from "@/hooks/useWalletChoice";
import { useWalletConnectProjectId } from "@/lib/shared/walletConnectSetting";

const ICON = "data:image/svg+xml;base64,PHN2Zy8+";

function connector(fields: { uid: string; id: string; name: string; icon?: string; provider: unknown }): Connector {
    return {
        uid: fields.uid,
        id: fields.id,
        name: fields.name,
        icon: fields.icon,
        type: "injected",
        getProvider: async () => fields.provider,
    } as unknown as Connector;
}

function bare(provider: unknown): Connector {
    return connector({ uid: "u-bare", id: "injected", name: "Injected", provider });
}

function renderAffordance() {
    return render(
        <>
            <ConnectWallet />
            <WalletPicker />
        </>,
    );
}

beforeEach(() => {
    mocks.connect.mockReset();
    act(() => useWalletPicker.getState().setOpen(false));
    act(() => useWalletConnectProjectId.setState({ projectId: null }));
    qrMocks.qr = null;
    qrMocks.loaded = [];
    qrMocks.drawn = [];
});

describe("ConnectWallet — no wallet in this browser", () => {
    it("says no wallet was found and shows no connect button in its place", async () => {
        mocks.connectors = [bare(undefined)];
        renderAffordance();
        await screen.findByTestId("connect-wallet-none");
        expect(screen.getByTestId("connect-wallet-none").textContent).toBe("No wallet was found in this browser.");
        expect(screen.queryByTestId("connect-wallet")).toBeNull();
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("counts a connector whose provider read throws as no wallet", async () => {
        mocks.connectors = [
            {
                ...bare(undefined),
                getProvider: async () => {
                    throw new Error("no provider");
                },
            } as unknown as Connector,
        ];
        renderAffordance();
        expect((await screen.findByTestId("connect-wallet-none")).textContent).toBe("No wallet was found in this browser.");
        expect(screen.queryByTestId("connect-wallet")).toBeNull();
    });
});

describe("ConnectWallet — one wallet", () => {
    it("connects the one announced wallet in one click, with the bare connector on the same provider not listed twice", async () => {
        const provider = { request: async () => [] };
        const announced = connector({ uid: "u-a", id: "io.example.a", name: "Wallet A", icon: ICON, provider });
        mocks.connectors = [bare(provider), announced];
        renderAffordance();
        const button = await screen.findByRole("button", { name: "Connect Wallet" });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);
        expect(mocks.connect).toHaveBeenCalledTimes(1);
        expect(mocks.connect).toHaveBeenCalledWith({ connector: announced });
        expect(screen.queryByTestId("wallet-picker")).toBeNull();
    });

    it("connects a plain window.ethereum that announces nothing, under the same \"Connect Wallet\"", async () => {
        const plain = bare({ request: async () => [] });
        mocks.connectors = [plain];
        renderAffordance();
        const button = await screen.findByRole("button", { name: "Connect Wallet" });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);
        expect(mocks.connect).toHaveBeenCalledWith({ connector: plain });
        expect(screen.queryByTestId("wallet-picker")).toBeNull();
    });
});

describe("ConnectWallet — several wallets", () => {
    it("opens a picker that lists each announced wallet by its own name and icon, and connects the one chosen", async () => {
        const providerA = { request: async () => [] };
        const providerB = { request: async () => [] };
        const a = connector({ uid: "u-a", id: "io.example.a", name: "Wallet A", icon: ICON, provider: providerA });
        const b = connector({ uid: "u-b", id: "io.example.b", name: "Wallet B", icon: ICON, provider: providerB });
        mocks.connectors = [bare(providerA), a, b];
        renderAffordance();
        const button = await screen.findByRole("button", { name: "Connect Wallet" });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);
        expect(mocks.connect).not.toHaveBeenCalled();

        await screen.findByTestId("wallet-picker");
        const options = screen.getAllByTestId("wallet-picker-option");
        expect(options.map((o) => o.textContent)).toEqual(["Wallet A", "Wallet B"]);
        for (const option of options) {
            expect(option.querySelector("img")?.getAttribute("src")).toBe(ICON);
        }

        fireEvent.click(options[1]);
        expect(mocks.connect).toHaveBeenCalledWith({ connector: b });
        await waitFor(() => expect(screen.queryByTestId("wallet-picker")).toBeNull());
    });

    it("lists the bare window.ethereum beside an announced wallet only when it is another provider", async () => {
        const plain = bare({ request: async () => [] });
        const a = connector({ uid: "u-a", id: "io.example.a", name: "Wallet A", provider: { request: async () => [] } });
        mocks.connectors = [plain, a];
        renderAffordance();
        const button = await screen.findByRole("button", { name: "Connect Wallet" });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);
        const options = await screen.findAllByTestId("wallet-picker-option");
        expect(options.map((o) => o.textContent)).toEqual(["Injected", "Wallet A"]);
    });

    it("shows no icon a wallet announced as anything but an inline image", async () => {
        const a = connector({ uid: "u-a", id: "io.example.a", name: "Wallet A", icon: "https://example.invalid/icon.png", provider: {} });
        const b = connector({ uid: "u-b", id: "io.example.b", name: "Wallet B", icon: ICON, provider: {} });
        mocks.connectors = [a, b];
        renderAffordance();
        const button = await screen.findByRole("button", { name: "Connect Wallet" });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);
        const options = await screen.findAllByTestId("wallet-picker-option");
        expect(options[0].querySelector("img")).toBeNull();
        expect(options[1].querySelector("img")?.getAttribute("src")).toBe(ICON);
    });
});

/** The QR connector, with an emitter the test speaks through. Each hook that
 *  reads the offered wallets asks the loader, which keeps one connector per
 *  id (`loadQrWalletConnector`), so the stand-in answers every ask alike. */
function qrConnector() {
    const listeners = new Set<(message: { type: string; data?: unknown }) => void>();
    return {
        uid: "u-qr",
        id: "walletConnect",
        name: "WalletConnect",
        type: "walletConnect",
        getProvider: async () => ({ request: async () => [] }),
        emitter: {
            on: (_event: string, fn: (message: { type: string; data?: unknown }) => void) => listeners.add(fn),
            off: (_event: string, fn: (message: { type: string; data?: unknown }) => void) => listeners.delete(fn),
        },
        emit: (message: { type: string; data?: unknown }) => listeners.forEach((fn) => fn(message)),
    };
}

const PROJECT_ID = "0123456789abcdef0123456789abcdef";

describe("ConnectWallet — a wallet on another device, by QR code", () => {
    it("with no project id in this browser, offers no QR entry and loads no QR connector", async () => {
        const a = connector({ uid: "u-a", id: "io.example.a", name: "Wallet A", provider: {} });
        const b = connector({ uid: "u-b", id: "io.example.b", name: "Wallet B", provider: {} });
        mocks.connectors = [a, b];
        renderAffordance();
        const button = await screen.findByRole("button", { name: "Connect Wallet" });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);
        await screen.findByTestId("wallet-picker");
        expect(screen.queryByTestId("wallet-picker-qr")).toBeNull();
        expect(qrMocks.loaded).toEqual([]);
    });

    it("with a project id, offers the QR entry last, under what it does", async () => {
        qrMocks.qr = qrConnector();
        act(() => useWalletConnectProjectId.setState({ projectId: PROJECT_ID }));
        const a = connector({ uid: "u-a", id: "io.example.a", name: "Wallet A", provider: {} });
        mocks.connectors = [a];
        renderAffordance();
        const button = await screen.findByRole("button", { name: "Connect Wallet" });
        await waitFor(() => expect(qrMocks.loaded).toContain(PROJECT_ID));
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);
        const qr = await screen.findByTestId("wallet-picker-qr");
        expect(qr.textContent).toBe("A wallet on another device, by QR code");
        expect(screen.getAllByTestId("wallet-picker-option").map((o) => o.textContent)).toEqual(["Wallet A"]);
    });

    it("with a project id whose connector does not start, offers no QR entry", async () => {
        act(() => useWalletConnectProjectId.setState({ projectId: PROJECT_ID }));
        mocks.connectors = [bare(undefined)];
        renderAffordance();
        expect((await screen.findByTestId("connect-wallet-none")).textContent).toBe("No wallet was found in this browser.");
        expect(new Set(qrMocks.loaded)).toEqual(new Set([PROJECT_ID]));
        expect(screen.queryByTestId("wallet-picker-qr")).toBeNull();
    });

    it("the QR connection alone opens the picker rather than connecting at once, and choosing it draws the pairing address the connector emits", async () => {
        const qr = qrConnector();
        qrMocks.qr = qr;
        act(() => useWalletConnectProjectId.setState({ projectId: PROJECT_ID }));
        mocks.connectors = [bare(undefined)];
        renderAffordance();
        const button = await screen.findByRole("button", { name: "Connect Wallet" });
        await waitFor(() => expect(qrMocks.loaded).toContain(PROJECT_ID));
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);
        expect(mocks.connect).not.toHaveBeenCalled();
        fireEvent.click(await screen.findByTestId("wallet-picker-qr"));
        expect(screen.getByTestId("qr-pairing-waiting")).toBeInTheDocument();
        await waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(1));
        expect(mocks.connect.mock.calls[0][0]).toEqual({ connector: qr });
        act(() => qr.emit({ type: "display_uri", data: "wc:pairing@2?relay-protocol=irn&symKey=00" }));
        expect((await screen.findByTestId("qr-pairing-uri")).textContent).toBe("wc:pairing@2?relay-protocol=irn&symKey=00");
        expect((await screen.findByTestId("qr-pairing-code")).getAttribute("src")).toBe("data:image/png;base64,QR");
        expect(qrMocks.drawn).toEqual(["wc:pairing@2?relay-protocol=irn&symKey=00"]);
        expect(screen.getByTestId("wallet-picker")).toBeInTheDocument();
    });
});
