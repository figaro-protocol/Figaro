/**
 * The profile editors (`/members/edit/*`): a save pins the profile, and only
 * then does `updateProfile(uri)` exist. The editor's write path holds that
 * call while it is sent (`updater.sendingCall`, pinned in
 * `membersRegistrySendingCall.test.tsx`), and each editor shows its gas cost
 * then: the shape every wizard-step editor shares (`MemberEditStep`) and the
 * catalog editor (`MemberEditCatalog`).
 *
 * The editor hook is stood in with the call it holds; the public client
 * answers the estimate and the gas price. A figure shows when both are read;
 * nothing shows when the estimate fails, or while no call is held.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { Abi } from "viem";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";
import type { ContractCall } from "@/lib/shared/contractWrite";

const ACCOUNT = ANVIL_ACCOUNTS[2];
const CALL: ContractCall = {
    address: "0x1111111111111111111111111111111111111111",
    abi: MEMBERS_REGISTRY_ABI as Abi,
    functionName: "updateProfile",
    args: ["ipfs://bafynext"],
    account: ACCOUNT,
};

const e = vi.hoisted(() => ({
    sendingCall: null as ContractCall | null,
    estimate: async (): Promise<bigint> => 40_000n,
    estimated: [] as unknown[],
}));
// One public client across renders, as the app's is: a new client object is a
// new read of the same call.
vi.mock("wagmi", async () => {
    const { gasPricedClient } = await import("../support/gasClient");
    const client = gasPricedClient({
        gas: () => e.estimate(),
        gasPrice: 3_000_000_000n,
        estimated: (config: unknown) => { e.estimated.push(config); },
    });
    return (await import("../support/wagmiMock")).wagmiMock({
        address: () => ACCOUNT,
        client: () => client,
    });
});
// The profile and the read markers keep their identity across renders, as the
// editor hook's do: the catalog editor's fetch effect depends on them.
const p = vi.hoisted(() => ({
    profile: { subjectAddress: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", name: "Member" },
    markReadAbsent: () => {},
    markReadFailed: () => {},
}));
vi.mock("@/lib/registries/useMemberProfileEditor", () => ({
    useMemberProfileEditor: () => ({
        address: ACCOUNT,
        existingProfile: p.profile,
        updater: { save: vi.fn(), isPending: true, isConfirming: false, isSuccess: false, isSaved: false, error: null, publishedURI: null, sendingCall: e.sendingCall },
        saveInFlight: true,
        externalError: null,
        markReadAbsent: p.markReadAbsent,
        markReadFailed: p.markReadFailed,
        gate: null,
    }),
}));
// The catalog form and its footer are their own tests'; here the editor's
// chrome around them is what is read.
vi.mock("@/components/members/OnboardingCatalogForm", () => ({ OnboardingCatalogForm: () => null }));

import { MemberEditStep } from "@/components/members/MemberEditGate";
import { MemberEditCatalog } from "@/components/members/MemberEditCatalog";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { flushReads } from "../support/readStates";

afterEach(() => {
    cleanup();
    e.sendingCall = null;
    e.estimate = async () => 40_000n;
    e.estimated = [];
});

const EDITORS = [
    { name: "MemberEditStep", render: () => render(<MemberEditStep seed={() => {}}>{() => <p>form</p>}</MemberEditStep>) },
    { name: "MemberEditCatalog", render: () => render(<MemberEditCatalog />) },
];

describe.each(EDITORS)("$name — the gas cost of updateProfile while it is sent", ({ render: renderEditor }) => {
    it("shows the estimate for the call the save is sending", async () => {
        e.sendingCall = CALL;
        renderEditor();
        // 40,000 gas at 3 gwei.
        expect((await screen.findByTestId("member-profile-update-gas-cost-figure")).textContent).toBe("0.00012");
        expect(e.estimated).toEqual([expect.objectContaining({ functionName: "updateProfile", args: ["ipfs://bafynext"], account: ACCOUNT })]);
    });

    it("shows nothing when the estimate fails", async () => {
        e.sendingCall = CALL;
        e.estimate = async () => { throw new Error("execution reverted"); };
        renderEditor();
        await waitFor(() => expect(e.estimated).toHaveLength(1));
        await waitFor(() => expect(screen.queryByTestId("member-profile-update-gas-cost-reading")).toBeNull());
        expect(screen.queryByTestId("member-profile-update-gas-cost")).toBeNull();
    });

    it("shows nothing, and reads nothing, while no call is sent", async () => {
        renderEditor();
        await flushReads();
        expect(screen.queryByTestId("member-profile-update-gas-cost")).toBeNull();
        expect(e.estimated).toEqual([]);
    });
});
