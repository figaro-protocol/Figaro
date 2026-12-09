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

import { ConnectWallet } from "@/components/shared/ConnectWallet";
import { WalletPicker } from "@/components/shared/WalletPicker";
import { useWalletPicker } from "@/hooks/useWalletChoice";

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
