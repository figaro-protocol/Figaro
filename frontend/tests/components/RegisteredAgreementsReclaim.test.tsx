/**
 * RegisteredAgreementsReclaim — the designer of record's reclaim of a
 * registered agreement's stake (the list of keys' `withdrawDeposit`), the
 * agreement's row on the designer landing beside the wallet's clauses and
 * assemblies. Rows are the connected wallet's own registrations only; each
 * row is labeled by its pinned document's name, gated by the advisory
 * commits==resolves gate, and calls `useWithdrawAgreement` with its key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WithdrawGate } from "@figaro-protocol/sdk/derive";

const DESIGNER = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;
const STRANGER = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" as const;
const KEY_A = `0x${"a1".repeat(32)}` as const;
const KEY_B = `0x${"b2".repeat(32)}` as const;
const KEY_C = `0x${"c3".repeat(32)}` as const;
const TX = `0x${"ab".repeat(32)}` as const;

type Row = {
    agreementHash: `0x${string}`;
    registeredBy: `0x${string}`;
    contentURI: string;
    blockNumber: bigint;
    transactionHash: `0x${string}`;
    stakeWithdrawn: boolean;
};

const OPEN_GATE: WithdrawGate = { canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 } as WithdrawGate;

const mocks = vi.hoisted(() => ({
    address: undefined as `0x${string}` | undefined,
    scan: { read: { status: "pending" } as { status: string; value?: Row[] }, refetch: () => {} },
    docs: new Map<string, { name?: string; clauses: Record<string, unknown> }>(),
    gate: null as unknown,
    withdraw: vi.fn(),
    scopedTo: [] as (string | undefined)[],
}));

vi.mock("next/link", async () => {
    const React = await import("react");
    return {
        default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
            React.createElement("a", { href, ...rest }, children),
    };
});
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => mocks.address }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/registries/useAgreementRegistry", () => ({
    usePublishedAgreements: (registeredBy: `0x${string}` | undefined) => {
        mocks.scopedTo.push(registeredBy);
        return mocks.scan;
    },
    fetchRegisteredAgreement: async () => null,
    warmRegisteredAgreement: () => undefined,
    getRegisteredAgreement: (key: string) => mocks.docs.get(key.toLowerCase()),
    useRegisteredAgreementsVersion: () => 0,
}));
vi.mock("@/lib/registries/useWithdrawStake", () => ({
    useWithdrawAgreement: () => ({ withdraw: mocks.withdraw, isPending: false }),
}));
vi.mock("@/lib/registries/withdrawGate", async () => {
    const actual = await vi.importActual<typeof import("@/lib/registries/withdrawGate")>("@/lib/registries/withdrawGate");
    return { ...actual, useWithdrawGate: () => ({ gate: mocks.gate }) };
});

import { RegisteredAgreementsReclaim } from "@/app/(tools)/processes/designer/_components/RegisteredAgreementsReclaim";

function row(agreementHash: `0x${string}`, registeredBy: `0x${string}`, stakeWithdrawn = false): Row {
    return {
        agreementHash,
        registeredBy,
        contentURI: `ipfs://Qm${agreementHash.slice(2, 10)}`,
        blockNumber: 7n,
        transactionHash: TX,
        stakeWithdrawn,
    };
}

describe("RegisteredAgreementsReclaim", () => {
    beforeEach(() => {
        mocks.address = DESIGNER;
        mocks.scan = { read: { status: "pending" }, refetch: () => {} };
        mocks.docs.clear();
        mocks.gate = { status: "present", value: OPEN_GATE };
        mocks.withdraw.mockReset();
        mocks.withdraw.mockResolvedValue(TX);
        mocks.scopedTo = [];
    });

    it("with no address named, shows no reclaim and starts no read: an unscoped read would list every registrant's", () => {
        mocks.address = undefined;
        render(<RegisteredAgreementsReclaim />);
        expect(screen.getByTestId("agreements-reclaim-no-address")).toBeTruthy();
        expect(screen.queryByTestId("agreement-withdraw-button")).toBeNull();
        expect(mocks.scopedTo).toEqual([]);
    });

    it("reads the registry scoped to the connected wallet", () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [] } };
        render(<RegisteredAgreementsReclaim />);
        expect(mocks.scopedTo.every((s) => s === DESIGNER)).toBe(true);
        expect(screen.getByTestId("agreements-reclaim-empty")).toBeTruthy();
    });

    it("renders nothing for a failed registry read, never an empty list or error text", () => {
        mocks.scan = { ...mocks.scan, read: { status: "absent" } };
        const { container } = render(<RegisteredAgreementsReclaim />);
        expect(container.textContent).toBe("");
        expect(screen.queryByTestId("agreements-reclaim-empty")).toBeNull();
    });

    // The read is already scoped to the wallet (the case above); this is the row filter
    // behind it, so a row of another wallet that a read returned is never offered the reclaim.
    it("as a second filter behind the scoped read, offers the reclaim on no row another wallet registered", () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, DESIGNER), row(KEY_B, STRANGER)] } };
        render(<RegisteredAgreementsReclaim />);
        expect(screen.getByTestId(`agreement-reclaim-row-${KEY_A}`)).toBeTruthy();
        expect(screen.queryByTestId(`agreement-reclaim-row-${KEY_B}`)).toBeNull();
        expect(screen.getAllByTestId("agreement-withdraw-button")).toHaveLength(1);
    });

    it("labels a row by its pinned document's name and clause count; an unread document gets no stand-in title", () => {
        mocks.docs.set(KEY_A.toLowerCase(), { name: "Courier leg", clauses: { [KEY_C]: {}, [KEY_B]: {} } });
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, DESIGNER), row(KEY_C, DESIGNER)] } };
        render(<RegisteredAgreementsReclaim />);
        const named = screen.getByTestId(`agreement-reclaim-row-${KEY_A}`);
        expect(named.textContent).toMatch(/Courier leg/);
        expect(named.textContent).toMatch(/2 clauses/);
        const unread = screen.getByTestId(`agreement-reclaim-row-${KEY_C}`);
        expect(unread.textContent).not.toMatch(/document not read yet/);
        // The registration key stays the row's identity line, never its title.
        expect(unread.querySelector("p.text-base")?.textContent ?? "").toBe("");
    });

    it("reclaims the stake with the row's agreement key and flips the row to reclaimed", async () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, DESIGNER)] } };
        render(<RegisteredAgreementsReclaim />);
        const button = screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement;
        expect(button.disabled).toBe(false);
        expect(button.title).toBe("Reclaim your registration stake. The binding stays anchored; the agreement de-surfaces for new compositions.");
        fireEvent.click(button);
        await waitFor(() => expect(mocks.withdraw).toHaveBeenCalledWith(KEY_A));
        await waitFor(() =>
            expect(screen.getByTestId(`agreement-reclaim-state-${KEY_A}`).textContent).toBe("stake reclaimed"),
        );
        expect((screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement).disabled).toBe(true);
    });

    it("shows the registry's refusal on the row", async () => {
        mocks.withdraw.mockRejectedValue(new Error("Only the wallet that registered this agreement can reclaim its registration stake."));
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, DESIGNER)] } };
        render(<RegisteredAgreementsReclaim />);
        fireEvent.click(screen.getByTestId("agreement-withdraw-button"));
        expect((await screen.findByTestId("agreement-withdraw-error")).textContent).toMatch(/Only the wallet that registered/);
    });

    it("keeps an already-reclaimed registration listed, its reclaim disabled", () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, DESIGNER, true)] } };
        render(<RegisteredAgreementsReclaim />);
        expect(screen.getByTestId(`agreement-reclaim-state-${KEY_A}`).textContent).toBe("stake reclaimed");
        expect((screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement).disabled).toBe(true);
    });

    it("disables the reclaim while a verified in-flight trade composes the agreement or while the gate is read; offers none for a gate that could not be read", () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, DESIGNER)] } };
        mocks.gate = { status: "present", value: { canWithdraw: false, inFlightCount: 1, unverifiedCount: 0 } as WithdrawGate };
        const { unmount } = render(<RegisteredAgreementsReclaim />);
        const blocked = screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement;
        expect(blocked.disabled).toBe(true);
        expect(blocked.title).toMatch(/1 in-flight trade still composes/);
        unmount();
        mocks.gate = { status: "pending" };
        const pending = render(<RegisteredAgreementsReclaim />);
        expect((screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement).disabled).toBe(true);
        pending.unmount();
        mocks.gate = { status: "absent" };
        const absent = render(<RegisteredAgreementsReclaim />);
        expect(screen.queryByTestId("agreement-withdraw-button")).toBeNull();
        absent.unmount();
        // A gate whose read failed offers no reclaim either.
        mocks.gate = { status: "failed" };
        render(<RegisteredAgreementsReclaim />);
        expect(screen.queryByTestId("agreement-withdraw-button")).toBeNull();
    });

    it("surfaces unverifiable in-flight trades as a caveat beside an enabled reclaim", () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, DESIGNER)] } };
        mocks.gate = { status: "present", value: { canWithdraw: true, inFlightCount: 0, unverifiedCount: 2 } as WithdrawGate };
        render(<RegisteredAgreementsReclaim />);
        expect((screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement).disabled).toBe(false);
        expect(screen.getByTestId("agreement-withdraw-caveat").textContent).toMatch(/2 in-flight trades could not be checked/);
    });
});
