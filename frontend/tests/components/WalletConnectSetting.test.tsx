/**
 * WalletConnectSetting — the place on `/endpoints` where a visitor enters the
 * WalletConnect project id this browser holds, so a wallet on another device
 * can connect by QR code. The build carries none.
 *
 * Before an id is accepted the card says, in order, what setting it does. An
 * empty or malformed id is refused with the reason and nothing is stored; a
 * well-formed one is stored in this browser, lowercased, and shown in full;
 * Clear removes it. With an id set, the card says whether the QR connection
 * started (`loadQrWalletConnector`, stood in here).
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const L = vi.hoisted(() => ({ starts: true, loaded: [] as string[] }));

vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/shared/qrWalletConnector", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/qrWalletConnector")>()),
    loadQrWalletConnector: async (id: string) => {
        L.loaded.push(id);
        return L.starts ? { uid: "qr", type: "walletConnect" } : null;
    },
}));

import { WalletConnectSetting } from "@/components/runtime/WalletConnectSetting";
import { WALLETCONNECT_PROJECT_ID_KEY, parseWalletConnectProjectId, useWalletConnectProjectId } from "@/lib/shared/walletConnectSetting";

const ID = "0123456789ABCDEF0123456789abcdef";

async function enter(text: string) {
    fireEvent.click(screen.getByTestId("walletconnect-change"));
    fireEvent.change(screen.getByTestId("walletconnect-input"), { target: { value: text } });
    await act(async () => { fireEvent.click(screen.getByTestId("walletconnect-save")); });
}

beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    useWalletConnectProjectId.setState({ projectId: null });
    L.starts = true;
    L.loaded = [];
});

describe("parseWalletConnectProjectId", () => {
    it("takes 32 hexadecimal characters, lowercased, and refuses anything else", () => {
        expect(parseWalletConnectProjectId(` ${ID} `)).toBe(ID.toLowerCase());
        expect(parseWalletConnectProjectId("")).toBeNull();
        expect(parseWalletConnectProjectId(ID.slice(1))).toBeNull();
        expect(parseWalletConnectProjectId(`${ID}0`)).toBeNull();
        expect(parseWalletConnectProjectId(`${ID.slice(1)}g`)).toBeNull();
    });
});

describe("WalletConnectSetting — the project id this browser holds", () => {
    it("with no id, says the picker offers no QR connection, and loads nothing", () => {
        render(<WalletConnectSetting />);
        expect(screen.getByTestId("walletconnect-current").textContent).toBe("This browser holds no WalletConnect project id, so the wallet picker offers no QR connection.");
        expect(L.loaded).toEqual([]);
    });

    it("says what setting an id does before one is accepted, as this site's choice", () => {
        render(<WalletConnectSetting />);
        fireEvent.click(screen.getByTestId("walletconnect-change"));
        const lines = [...screen.getByTestId("walletconnect-before").querySelectorAll("li")].map((li) => li.textContent);
        expect(lines[0]).toMatch(/^This site carries no WalletConnect project id\./);
        expect(lines).toHaveLength(4);
        expect(lines[3]).toBe("The setting is kept in this browser only. Clearing it removes the QR entry from the wallet picker.");
    });

    it("refuses an empty id and stores nothing", async () => {
        render(<WalletConnectSetting />);
        await enter("   ");
        expect(screen.getByTestId("walletconnect-refused").textContent).toBe("Not a WalletConnect project id: (empty). An id is 32 hexadecimal characters.");
        expect(window.localStorage.getItem(WALLETCONNECT_PROJECT_ID_KEY)).toBeNull();
    });

    it("refuses a malformed id and stores nothing", async () => {
        render(<WalletConnectSetting />);
        await enter("not-an-id");
        expect(screen.getByTestId("walletconnect-refused").textContent).toMatch(/^Not a WalletConnect project id: not-an-id\./);
        expect(window.localStorage.getItem(WALLETCONNECT_PROJECT_ID_KEY)).toBeNull();
        expect(useWalletConnectProjectId.getState().projectId).toBeNull();
    });

    it("stores a well-formed id in this browser, shows it, and says the picker offers the QR connection once it starts", async () => {
        render(<WalletConnectSetting />);
        await enter(ID);
        expect(window.localStorage.getItem(WALLETCONNECT_PROJECT_ID_KEY)).toBe(ID.toLowerCase());
        expect(screen.getByTestId("walletconnect-current-id").textContent).toBe(ID.toLowerCase());
        expect(await screen.findByTestId("walletconnect-started")).toBeInTheDocument();
        expect(L.loaded).toEqual([ID.toLowerCase()]);
    });

    it("says the QR connection did not start when the connector does not load", async () => {
        L.starts = false;
        render(<WalletConnectSetting />);
        await enter(ID);
        expect((await screen.findByTestId("walletconnect-not-started")).textContent).toBe("The QR connection did not start in this page, so the wallet picker offers none.");
    });

    it("Clear removes the id from this browser", async () => {
        render(<WalletConnectSetting />);
        await enter(ID);
        await act(async () => { fireEvent.click(screen.getByTestId("walletconnect-clear")); });
        expect(window.localStorage.getItem(WALLETCONNECT_PROJECT_ID_KEY)).toBeNull();
        expect(useWalletConnectProjectId.getState().projectId).toBeNull();
    });
});
