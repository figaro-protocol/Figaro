/**
 * RegisteredAgreementsReclaim — the designer of record's reclaim of a
 * registered agreement's stake (the list of keys' `requestWithdrawal`), the
 * agreement's row on the designer landing beside the wallet's clauses and
 * process designs. Rows are the connected wallet's own registrations only; each
 * row is labeled by its pinned document's name, gated by the advisory
 * commits==resolves gate, and calls `useWithdrawAgreement` with its key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/mounted";
import "../support/plainLinks";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { SELLER_2, WALLET } from "../support/parties";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WithdrawGate } from "@figaro-protocol/sdk/derive";

const STRANGER = ANVIL_ACCOUNTS[2].toLowerCase() as `0x${string}`;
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

/** A requested stake still inside its wait, one past it, and one already paid. */
const HELD = { status: "present", value: { releaseAt: 1_800_000_000n, due: false } };
const DUE = { status: "present", value: { releaseAt: 1_800_000_000n, due: true } };
const PAID = { status: "present", value: { releaseAt: 0n, due: false } };

const OPEN_GATE: WithdrawGate = { canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 } as WithdrawGate;

const mocks = vi.hoisted(() => ({
    address: undefined as `0x${string}` | undefined,
    scan: { read: { status: "pending" } as { status: string; value?: Row[] }, refetch: () => {} },
    docs: new Map<string, { name?: string; clauses: Record<string, unknown> }>(),
    gate: null as unknown,
    withdraw: vi.fn(),
    /** The requested stake the list of keys holds for the row's entry. */
    release: null as unknown,
    claim: vi.fn(),
    scopedTo: [] as (string | undefined)[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => mocks.address }));
vi.mock("@/lib/registries/useAgreementRegistry", async () => (await import("../support/designerRegistriesMock")).listedAgreementsMock(
    (registeredBy: `0x${string}` | undefined) => {
        mocks.scopedTo.push(registeredBy);
        return mocks.scan;
    },
    (key) => mocks.docs.get(key.toLowerCase()),
));
vi.mock("@/lib/registries/useWithdrawStake", () => ({
    useWithdrawAgreement: () => ({ withdraw: mocks.withdraw, isPending: false }),
    useStakeClaim: () => ({ release: mocks.release, claim: mocks.claim, refetch: () => undefined }),
}));
vi.mock("@/lib/registries/withdrawGate", async () => {
    const actual = await vi.importActual<typeof import("@/lib/registries/withdrawGate")>("@/lib/registries/withdrawGate");
    return { ...actual, useWithdrawGate: () => ({ gate: mocks.gate }) };
});

import { RegisteredAgreementsReclaim } from "@/app/(tools)/processes/designer/_components/RegisteredAgreementsReclaim";
import { STAKE_REFUSED } from "@/lib/registries/registryRevertMessages";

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
        mocks.address = WALLET;
        mocks.scan = { read: { status: "pending" }, refetch: () => {} };
        mocks.docs.clear();
        mocks.gate = { status: "present", value: OPEN_GATE };
        mocks.withdraw.mockReset();
        mocks.withdraw.mockResolvedValue(TX);
        mocks.release = HELD;
        mocks.claim.mockReset();
        mocks.claim.mockResolvedValue(TX);
        mocks.scopedTo = [];
    });

    it("reads the registry scoped to the connected wallet", () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [] } };
        render(<RegisteredAgreementsReclaim />);
        expect(mocks.scopedTo.every((s) => s === WALLET)).toBe(true);
        expect(screen.getByTestId("agreements-reclaim-empty")).toBeTruthy();
    });

    // The read is already scoped to the wallet (the case above); this is the row filter
    // behind it, so a row of another wallet that a read returned is never offered the reclaim.
    it("as a second filter behind the scoped read, offers the reclaim on no row another wallet registered", () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET), row(KEY_B, STRANGER)] } };
        render(<RegisteredAgreementsReclaim />);
        expect(screen.getByTestId(`agreement-reclaim-row-${KEY_A}`)).toBeTruthy();
        expect(screen.queryByTestId(`agreement-reclaim-row-${KEY_B}`)).toBeNull();
        expect(screen.getAllByTestId("agreement-withdraw-button")).toHaveLength(1);
    });

    it("labels a row by its pinned document's name and clause count; an unread document gets no stand-in title", () => {
        mocks.docs.set(KEY_A.toLowerCase(), { name: "Courier leg", clauses: { [KEY_C]: {}, [KEY_B]: {} } });
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET), row(KEY_C, WALLET)] } };
        render(<RegisteredAgreementsReclaim />);
        const named = screen.getByTestId(`agreement-reclaim-row-${KEY_A}`);
        expect(named.textContent).toMatch(/Courier leg/);
        expect(named.textContent).toMatch(/2 clauses/);
        const unread = screen.getByTestId(`agreement-reclaim-row-${KEY_C}`);
        expect(unread.textContent).not.toMatch(/document not read yet/);
        // The registration key stays the row's identity line, never its title.
        expect(unread.querySelector("p.text-base")?.textContent ?? "").toBe("");
    });

    it("requests the withdrawal with the row's agreement key: the row reads withdrawn with its stake held, and the claim stays closed for the wait", async () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET)] } };
        render(<RegisteredAgreementsReclaim />);
        const button = screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement;
        expect(button.disabled).toBe(false);
        expect(button.title).toBe("Withdraw this agreement and ask for your registration stake back. The binding stays anchored and the agreement de-surfaces for new compositions at once; the stake is paid to you in a second step, after the withdrawal cooldown.");
        fireEvent.click(button);
        await waitFor(() => expect(mocks.withdraw).toHaveBeenCalledWith(KEY_A));
        await waitFor(() =>
            expect(screen.getByTestId(`agreement-reclaim-state-${KEY_A}`).textContent).toBe("withdrawn, stake held"),
        );
        const after = screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement;
        expect(after.textContent).toBe("Stake locked");
        expect(after.disabled).toBe(true);
        expect(after.title).toMatch(/^This agreement is withdrawn\. Its stake is released /);
        expect(mocks.claim).not.toHaveBeenCalled();
    });

    it("claims a requested stake once the chain says its wait is over, and never sends a second request", async () => {
        mocks.release = DUE;
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET, true)] } };
        render(<RegisteredAgreementsReclaim />);
        const button = screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement;
        expect(button.textContent).toBe("Claim stake");
        expect(button.disabled).toBe(false);
        fireEvent.click(button);
        await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));
        expect(mocks.withdraw).not.toHaveBeenCalled();
    });

    it("a wallet whose own code refuses its stake is offered a field, and the next claim names the address entered", async () => {
        const other = SELLER_2;
        mocks.release = DUE;
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET, true)] } };
        mocks.claim.mockRejectedValueOnce(new Error(STAKE_REFUSED));
        render(<RegisteredAgreementsReclaim />);
        const button = screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement;
        expect(document.querySelector('[data-testid$="-recipient"]')).toBeNull();
        fireEvent.click(button);
        const field = await waitFor(() => {
            const found = document.querySelector('[data-testid$="-recipient"]') as HTMLInputElement | null;
            expect(found).not.toBeNull();
            return found!;
        });
        expect(mocks.claim).toHaveBeenLastCalledWith(undefined);
        expect(button.disabled).toBe(true);
        fireEvent.change(field, { target: { value: other } });
        expect(button.disabled).toBe(false);
        fireEvent.click(button);
        await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(2));
        expect(mocks.claim).toHaveBeenLastCalledWith(other);
        expect(mocks.withdraw).not.toHaveBeenCalled();
    });

    it("a claim is open whatever the withdraw gate says: the gate closes the request alone", () => {
        mocks.release = DUE;
        mocks.gate = { status: "failed" };
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET, true)] } };
        render(<RegisteredAgreementsReclaim />);
        expect((screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement).disabled).toBe(false);
    });

    it("a requested stake whose read failed offers no claim and does not read as paid", () => {
        mocks.release = { status: "failed" };
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET, true)] } };
        render(<RegisteredAgreementsReclaim />);
        const button = screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        expect(button.textContent).toBe("Stake locked");
        expect(button.title).toBe("This agreement is withdrawn. Whether its stake is still held could not be read.");
    });

    it("shows the registry's refusal on the row", async () => {
        mocks.withdraw.mockRejectedValue(new Error("Only the wallet that registered this agreement can reclaim its registration stake."));
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET)] } };
        render(<RegisteredAgreementsReclaim />);
        fireEvent.click(screen.getByTestId("agreement-withdraw-button"));
        expect((await screen.findByTestId("agreement-withdraw-error")).textContent).toMatch(/Only the wallet that registered/);
    });

    it("keeps an already-reclaimed registration listed, its reclaim disabled", () => {
        mocks.release = PAID;
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET, true)] } };
        render(<RegisteredAgreementsReclaim />);
        expect(screen.getByTestId(`agreement-reclaim-state-${KEY_A}`).textContent).toBe("stake reclaimed");
        expect((screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement).disabled).toBe(true);
    });

    it("disables the reclaim while a verified in-flight trade composes the agreement or while the gate is read; offers none for a gate that could not be read", () => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET)] } };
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
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [row(KEY_A, WALLET)] } };
        mocks.gate = { status: "present", value: { canWithdraw: true, inFlightCount: 0, unverifiedCount: 2 } as WithdrawGate };
        render(<RegisteredAgreementsReclaim />);
        expect((screen.getByTestId("agreement-withdraw-button") as HTMLButtonElement).disabled).toBe(false);
        expect(screen.getByTestId("agreement-withdraw-caveat").textContent).toMatch(/2 in-flight trades could not be checked/);
    });
});
