/**
 * MemberLanding — leaving the registry. The withdrawal request confirms and
 * the receipt view renders; the erasure of the member's profile files follows.
 * A refused unpin is shown inside the receipt view, and the message says the
 * withdrawal request itself stands.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/mounted";
import "../support/plainLinks";
import { WALLET } from "../support/parties";
import { REGISTERED_MEMBER, leaveRegistry, sellerProfile, withdrawalStatus } from "../support/memberLandingReads";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const TX = `0x${"ab".repeat(32)}` as const;

const mocks = vi.hoisted(() => ({
    unpin: vi.fn(),
    withdraw: vi.fn(),
    // Stable references, set before each test: the component's effects key on these reads' identity.
    profile: undefined as unknown as { read: unknown; refetch: () => Promise<void> },
    withdrawal: {} as Record<string, unknown>,
    router: { push: () => {}, replace: vi.fn() },
    fetchProfile: vi.fn(),
    account: {} as { address?: string; isConnected: boolean; status: string },
    // The registry's withdrawal cooldown; undefined while its read has not landed.
    cooldown: 60n as bigint | undefined,
    // What the leave request throws, when it is refused.
    requestRefusal: null as unknown,
}));

vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("wagmi", () => ({
    useAccount: () => mocks.account,
    usePublicClient: () => ({}),
}));
vi.mock("@/lib/registries/useMembersRegistry", async () => {
    const React = await import("react");
    return {
        useMemberProfile: () => mocks.profile,
        useRegistrationDeposit: () => ({ status: "present", value: 10n ** 16n }),
        useWithdrawalStatus: () => mocks.withdrawal,
        useWithdrawalCooldown: () => ({ data: mocks.cooldown }),
        useWithdrawDeposit: () => ({ withdraw: () => mocks.withdraw(), callFor: () => undefined, isPending: false, isConfirming: false, error: null }),
        // The request confirms when `requestWithdrawal` resolves.
        useRequestWithdrawal: () => {
            const [hash, setHash] = React.useState<`0x${string}` | undefined>(undefined);
            return {
                requestWithdrawal: async () => {
                    if (mocks.requestRefusal) throw mocks.requestRefusal;
                    setHash(TX);
                },
                isPending: false,
                isConfirming: false,
                isSuccess: hash !== undefined,
                hash,
                error: null,
            };
        },
    };
});
vi.mock("@/lib/registries/profileFetcher", () => ({
    fetchMemberProfile: () => mocks.fetchProfile(),
}));
vi.mock("@/lib/registries/profileErasure", () => ({
    unpinSupersededProfileArtifacts: (...args: unknown[]) => mocks.unpin(...args),
}));

import { MemberLanding } from "@/components/members/MemberLanding";

async function leave() {
    render(<MemberLanding />);
    await leaveRegistry();
}


beforeEach(() => {
    mocks.account = { address: WALLET, isConnected: true, status: "connected" };
    mocks.profile = REGISTERED_MEMBER;
    mocks.withdrawal = withdrawalStatus();
    mocks.cooldown = 60n;
    mocks.requestRefusal = null;
    mocks.router.replace.mockReset();
    mocks.withdraw.mockReset();
    mocks.withdraw.mockResolvedValue(TX);
    mocks.fetchProfile.mockReset();
    mocks.fetchProfile.mockResolvedValue(sellerProfile(WALLET));
});

describe("MemberLanding — a failed read says so, shows no record and takes no action", () => {
    it("a failed registration read never redirects to register again, shows no record, and says the network could not be read", async () => {
        mocks.profile = { read: { status: "failed" }, refetch: () => Promise.resolve() };
        render(<MemberLanding />);
        await new Promise((r) => setTimeout(r, 20));
        expect(mocks.router.replace).not.toHaveBeenCalled();
        expect(screen.queryByText("Loading…")).toBeNull();
        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.getByTestId("member-read-failed").textContent)
            .toBe("The network could not be read for this address's membership, so nothing is shown here.");
    });

    it("the chain's answer 'not registered', with nothing owed, redirects to Identity", async () => {
        mocks.profile = { read: { status: "present", value: { registered: false } }, refetch: () => Promise.resolve() };
        render(<MemberLanding />);
        await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/members/identity"));
    });

    it("a wallet still connecting after the page loads is not sent to Identity", async () => {
        // wagmi restores the wallet after the page loads: until it is done,
        // isConnected is false and no address is known. Nothing about the
        // wallet has been answered yet, so nothing redirects.
        mocks.account = { address: undefined, isConnected: false, status: "connecting" };
        mocks.profile = { read: { status: "pending" }, refetch: () => Promise.resolve() };
        render(<MemberLanding />);
        await new Promise((r) => setTimeout(r, 20));
        expect(mocks.router.replace).not.toHaveBeenCalled();
    });

    it("a wallet whose status is disconnected is sent to Identity", async () => {
        mocks.account = { address: undefined, isConnected: false, status: "disconnected" };
        mocks.profile = { read: { status: "pending" }, refetch: () => Promise.resolve() };
        render(<MemberLanding />);
        await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/members/identity"));
    });

    it("unregistered with a FAILED pending-deposit read: no redirect (owed ETH is never hidden behind it)", async () => {
        mocks.profile = { read: { status: "present", value: { registered: false } }, refetch: () => Promise.resolve() };
        mocks.withdrawal = { ...mocks.withdrawal, pending: { status: "failed" } };
        render(<MemberLanding />);
        await new Promise((r) => setTimeout(r, 20));
        expect(mocks.router.replace).not.toHaveBeenCalled();
        expect(screen.getByTestId("member-read-failed")).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/Loading…|held for you|To register again/);
    });

    it.each([
        ["the registration read", () => { mocks.profile = { read: { status: "pending" }, refetch: () => Promise.resolve() }; }],
        ["unregistered, the owed-stake read", () => {
            mocks.profile = { read: { status: "present", value: { registered: false } }, refetch: () => Promise.resolve() };
            mocks.withdrawal = withdrawalStatus({ pending: { status: "pending" } });
        }],
    ])("%s in flight: the loading line, and no record, no act, no line about the network and no redirect", async (_read, set) => {
        set();
        render(<MemberLanding />);
        await new Promise((r) => setTimeout(r, 20));
        expect(screen.getByText("Loading…")).toBeInTheDocument();
        expect(screen.queryByTestId("member-read-failed")).toBeNull();
        expect(screen.queryByRole("button")).toBeNull();
        expect(document.body.textContent).not.toMatch(/held for you|To register again/);
        expect(mocks.router.replace).not.toHaveBeenCalled();
    });

    it("a releaseAt read with nothing to read never says 'Released 1/1/1970'", async () => {
        mocks.withdrawal = withdrawalStatus({ pending: { status: "present", value: 10n ** 16n }, releaseAt: { status: "absent" } });
        render(<MemberLanding />);
        await screen.findByText(/0\.01 tokens held for you/);
        expect(document.body.textContent).not.toMatch(/Released/);
        expect(document.body.textContent).not.toMatch(/1970/);
    });

    it("a profile document that fails to read shows no error text and no endless 'Loading profile…' heading", async () => {
        mocks.fetchProfile.mockRejectedValue(new Error("gateway timeout"));
        render(<MemberLanding />);
        await new Promise((r) => setTimeout(r, 20));
        expect(screen.queryByRole("alert")).toBeNull();
        expect(document.body.textContent).not.toMatch(/Loading profile|Couldn't/);
    });

    it("a registration that names no profile URI shows the member's card with no 'Loading profile…' line, and reads no document", async () => {
        mocks.profile = { ...REGISTERED_MEMBER, read: { status: "present", value: { registered: true, metadataURI: "", registeredBlock: 1n } } };
        render(<MemberLanding />);
        await new Promise((r) => setTimeout(r, 20));
        expect(document.body.textContent).not.toMatch(/Loading profile/);
        expect(mocks.fetchProfile).not.toHaveBeenCalled();
    });

    it("a registration that names a profile URI shows 'Loading profile…' while the document is read", async () => {
        mocks.fetchProfile.mockReturnValue(new Promise(() => {}));
        render(<MemberLanding />);
        expect(await screen.findByText("Loading profile…")).toBeTruthy();
    });
});

describe("MemberLanding — leaving the registry", () => {
    beforeEach(() => {
        mocks.unpin.mockReset();
    });

    it("shows the receipt with no alert when the unpin succeeds", async () => {
        mocks.unpin.mockResolvedValue(undefined);
        await leave();
        await waitFor(() => expect(mocks.unpin).toHaveBeenCalled());
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("shows a refused unpin inside the receipt view, saying the request stands", async () => {
        mocks.unpin.mockRejectedValue(new Error("The unpin of QmPriorProfile was refused."));
        await leave();
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("The unpin of QmPriorProfile was refused.");
        expect(alert.textContent).toMatch(/you have left the registry/i);
        // Still the receipt view: the dismissal is there.
        expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    });

    it("a refused unpin that carries no message is named, never the thrown value printed", async () => {
        mocks.unpin.mockRejectedValue({ code: 500 });
        await leave();
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toBe("You have left the registry; your profile files stay pinned. Unpinning the profile files failed.");
    });

    it("a refused request that carries no message says leaving failed, never the thrown value printed", async () => {
        mocks.requestRefusal = { code: 4001 };
        render(<MemberLanding />);
        await screen.findByRole("heading", { name: "Seller" });
        fireEvent.click(screen.getByRole("button", { name: "Begin" }));
        fireEvent.click(screen.getByRole("button", { name: "Confirm and leave" }));
        expect((await screen.findByRole("alert")).textContent).toBe("Leaving the registry failed.");
        expect(screen.queryByText("You have left the registry.")).toBeNull();
        expect(mocks.unpin).not.toHaveBeenCalled();
    });

    // The cooldown is the chain's: its read not yet landed is not a cooldown of zero.
    it("while the cooldown is unread, the receipt never says the stake is reclaimable now", async () => {
        mocks.cooldown = undefined;
        mocks.unpin.mockResolvedValue(undefined);
        await leave();
        const text = document.body.textContent ?? "";
        expect(text).not.toMatch(/reclaimable\s+now/);
        expect(text).toContain("is reclaimable after the cooldown this chain sets");
    });

    it("while the cooldown is unread, the confirmation still says the stake waits out a cooldown", async () => {
        mocks.cooldown = undefined;
        render(<MemberLanding />);
        await screen.findByRole("heading", { name: "Seller" });
        fireEvent.click(screen.getByRole("button", { name: "Begin" }));
        expect(document.body.textContent).toContain("is released separately, after the cooldown this chain sets.");
    });

    it("a cooldown the chain answers is stated as its length, in the confirmation and in the receipt", async () => {
        mocks.cooldown = 172_800n;
        mocks.unpin.mockResolvedValue(undefined);
        render(<MemberLanding />);
        await screen.findByRole("heading", { name: "Seller" });
        fireEvent.click(screen.getByRole("button", { name: "Begin" }));
        expect(document.body.textContent).toContain("is released separately, after 2 days, the cooldown this chain sets.");
        fireEvent.click(screen.getByRole("button", { name: "Confirm and leave" }));
        await screen.findByText("You have left the registry.");
        expect(document.body.textContent).toContain("is reclaimable after 2 days, the cooldown this chain sets");
    });

    it("a cooldown of zero is stated as zero", async () => {
        mocks.cooldown = 0n;
        mocks.unpin.mockResolvedValue(undefined);
        await leave();
        expect(document.body.textContent).toContain("is reclaimable at once; the cooldown here is zero");
    });
});

// The stake a departed member is owed. Whether it can be taken back is the
// chain's answer (`withdrawable`), read apart from the amount owed.
describe("MemberLanding — the owed stake is reclaimed only when the chain says it can be", () => {
    const OWED = 50_000_000_000_000_000n;
    const reclaim = () => screen.findByRole("button", { name: "Reclaim stake" });

    it("owed and not yet withdrawable: the reclaim is closed and sends nothing", async () => {
        mocks.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED } });
        render(<MemberLanding />);
        const button = await reclaim();
        expect(button).toBeDisabled();
        fireEvent.click(button);
        expect(mocks.withdraw).not.toHaveBeenCalled();
    });

    it("owed with a release time read: the wait is told as the stake's, naming no chain's native token", async () => {
        mocks.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED }, releaseAt: { status: "present", value: 1_900_000_000n } });
        const { container } = render(<MemberLanding />);
        await reclaim();
        expect(container.textContent).toContain("0.05 tokens held for you.");
        expect(container.textContent).toContain("You are already de-listed; only the stake is still waiting.");
        expect(container.textContent).not.toMatch(/\bETH\b/);
    });

    it("owed and withdrawable: one click sends one withdrawal, and the receipt carries its transaction", async () => {
        const refetch = vi.fn();
        mocks.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED }, withdrawable: { status: "present", value: true }, refetch });
        render(<MemberLanding />);
        const button = await reclaim();
        expect(button).toBeEnabled();
        fireEvent.click(button);
        const receipt = await screen.findByTestId("stake-reclaim-receipt");
        expect(mocks.withdraw).toHaveBeenCalledTimes(1);
        expect(receipt.textContent).toContain("Your stake is back in your wallet: 0.05 tokens.");
        expect(receipt.textContent).toContain(TX.slice(0, 6));
        // The reads are asked again only when the member continues.
        expect(refetch).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));
        expect(refetch).toHaveBeenCalledTimes(1);
    });

    it("a refused withdrawal: the wallet's refusal is shown and no receipt", async () => {
        mocks.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED }, withdrawable: { status: "present", value: true } });
        mocks.withdraw.mockRejectedValue(new Error("User rejected the request."));
        render(<MemberLanding />);
        fireEvent.click(await reclaim());
        expect((await screen.findByRole("alert")).textContent).toContain("User rejected the request.");
        expect(screen.queryByTestId("stake-reclaim-receipt")).toBeNull();
    });

    it("a withdrawal that throws something with no message: the line says the reclaim failed, never the thrown value printed", async () => {
        mocks.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED }, withdrawable: { status: "present", value: true } });
        mocks.withdraw.mockRejectedValue({ code: 4001 });
        render(<MemberLanding />);
        fireEvent.click(await reclaim());
        expect((await screen.findByRole("alert")).textContent).toBe("Reclaiming the stake failed.");
        expect(screen.queryByTestId("stake-reclaim-receipt")).toBeNull();
    });
});
