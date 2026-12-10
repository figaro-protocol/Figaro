/**
 * SwapCoordinatorSetting — the place on `/endpoints` where a visitor names the
 * swap-and-commit coordinator this browser uses on the page's chain.
 *
 * Before an address is accepted the card says, in order, what naming it does.
 * The page checks the address on the chain it reads: code, answers to
 * `permit2()` and `router()`, and the Permit2 the deployment record's
 * coordinator names, since the page approves the party's token to the
 * Permit2 the coordinator names. A refusal shows its reason and stores
 * nothing; a contract that answers is shown in full before it is named.
 * Nothing is defaulted, and nothing says the contract is safe.
 *
 * The chain is stood in by a client that answers `getCode` and the two
 * reads; the storage is the browser's own.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const RECORDED = `0x${"c0".repeat(20)}`;
const PERMIT2 = `0x${"a2".repeat(20)}`;
const ROUTER = `0x${"d1".repeat(20)}`;
const GOOD = `0x${"c1".repeat(20)}`;
const FAKE = `0x${"c3".repeat(20)}`;
const FAKE_PERMIT2 = `0x${"f2".repeat(20)}`;
const SILENT = `0x${"c4".repeat(20)}`;
const EMPTY = `0x${"e4".repeat(20)}`;

const m = vi.hoisted(() => ({ recorded: null as string | null }));

const STATED: Record<string, { permit2: string; router: string }> = {
    [RECORDED]: { permit2: PERMIT2, router: `0x${"d0".repeat(20)}` },
    [GOOD]: { permit2: PERMIT2, router: ROUTER },
    [FAKE]: { permit2: FAKE_PERMIT2, router: ROUTER },
};
const client = {
    chain: { id: 31337 },
    getCode: async ({ address }: { address: string }) => (address.toLowerCase() === EMPTY ? undefined : "0x6080"),
    readContract: async ({ address, functionName }: { address: string; functionName: "permit2" | "router" }) => {
        const stated = STATED[address.toLowerCase()];
        if (!stated) throw new Error("execution reverted");
        return stated[functionName];
    },
};

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => client }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/composability/contracts", () => ({
    getWitnessSwapAndCommitCoordinator: () => m.recorded,
}));

import { SwapCoordinatorSetting } from "@/components/runtime/SwapCoordinatorSetting";
import { readSwapCoordinatorSetting } from "@/lib/composability/swapCoordinatorSetting";

async function check(address: string) {
    fireEvent.click(screen.getByTestId("swap-coordinator-change"));
    fireEvent.change(screen.getByTestId("swap-coordinator-input"), { target: { value: address } });
    await act(async () => { fireEvent.click(screen.getByTestId("swap-coordinator-check")); });
}

beforeEach(() => {
    window.localStorage.clear();
    m.recorded = RECORDED;
});

describe("SwapCoordinatorSetting — naming a coordinator", () => {
    it("with no setting, says the deployment record's coordinator is used, and before any address is accepted says what naming one does, in order", () => {
        render(<SwapCoordinatorSetting />);
        expect(screen.getByTestId("swap-coordinator-current").textContent).toBe(
            `No coordinator is named in this browser for this chain, so the deployment record's coordinator ${RECORDED} is used.`,
        );
        fireEvent.click(screen.getByTestId("swap-coordinator-change"));
        const lines = [...screen.getByTestId("swap-coordinator-before").querySelectorAll("li")].map((li) => li.textContent);
        expect(lines).toEqual([
            "The address you name becomes the spender of a token permit you sign when you fund a bond through a swap.",
            "A coordinator that does not swap can keep up to the maximum input of that signature.",
            "Your order and your bond are not exposed: FigaroCore pulls the bond from your own wallet.",
            "This page cannot judge the contract. It checks only that the address has code on this chain, that it answers permit2() and router(), and that its Permit2 is the one the deployment record's coordinator names. A contract that passes is not shown to be safe.",
            "The setting is kept in this browser only.",
            "Clearing it returns to the deployment record's coordinator.",
        ]);
    });

    it("shows a contract that answers in full, with its Permit2 and router, and names it only on the second step", async () => {
        render(<SwapCoordinatorSetting />);
        await check(GOOD);
        expect(screen.getByTestId("swap-coordinator-answers-address").textContent!.toLowerCase()).toBe(GOOD);
        expect(screen.getByTestId("swap-coordinator-answers-permit2").textContent!.toLowerCase()).toBe(PERMIT2);
        expect(screen.getByTestId("swap-coordinator-answers-router").textContent!.toLowerCase()).toBe(ROUTER);
        // Nothing is stored before the visitor names it.
        expect(readSwapCoordinatorSetting()).toBeNull();
        // The page never says the contract is verified, trusted or safe.
        expect(screen.getByTestId("swap-coordinator-setting").textContent).not.toMatch(/\bverified\b|\btrusted\b|(?<!not shown to be )\bsafe\b/i);
        fireEvent.click(screen.getByTestId("swap-coordinator-save"));
        expect(readSwapCoordinatorSetting()?.toLowerCase()).toBe(GOOD);
        expect(screen.getByTestId("swap-coordinator-current-address").textContent!.toLowerCase()).toBe(GOOD);
        // Clearing returns to the deployment record's coordinator.
        fireEvent.click(screen.getByTestId("swap-coordinator-clear"));
        expect(readSwapCoordinatorSetting()).toBeNull();
        expect(screen.getByTestId("swap-coordinator-current").textContent).toContain(RECORDED);
    });

    it("refuses a contract whose Permit2 is not the record coordinator's, naming both, and stores nothing", async () => {
        render(<SwapCoordinatorSetting />);
        await check(FAKE);
        const reason = screen.getByTestId("swap-coordinator-refused").textContent!.toLowerCase();
        expect(reason).toContain(FAKE_PERMIT2);
        expect(reason).toContain(PERMIT2);
        expect(screen.queryByTestId("swap-coordinator-save")).toBeNull();
        expect(readSwapCoordinatorSetting()).toBeNull();
    });

    it("refuses an address with no code, and one that does not answer as a coordinator, each with its reason", async () => {
        render(<SwapCoordinatorSetting />);
        await check(EMPTY);
        expect(screen.getByTestId("swap-coordinator-refused").textContent).toBe("No contract code is at this address on the connected chain.");
        fireEvent.change(screen.getByTestId("swap-coordinator-input"), { target: { value: SILENT } });
        await act(async () => { fireEvent.click(screen.getByTestId("swap-coordinator-check")); });
        expect(screen.getByTestId("swap-coordinator-refused").textContent).toBe(
            "This contract does not answer permit2() and router(), so it does not answer as a swap coordinator.",
        );
        expect(readSwapCoordinatorSetting()).toBeNull();
    });

    it("where the deployment record names no coordinator: says no swap is offered, and accepts none, since no Permit2 stands to hold it against", async () => {
        m.recorded = null;
        render(<SwapCoordinatorSetting />);
        expect(screen.getByTestId("swap-coordinator-current").textContent).toBe(
            "No coordinator is named in this browser for this chain, and the deployment record names none, so no swap is offered.",
        );
        await check(GOOD);
        expect(screen.getByTestId("swap-coordinator-refused").textContent).toMatch(/names no swap coordinator on this chain/);
        expect(readSwapCoordinatorSetting()).toBeNull();
    });
});
