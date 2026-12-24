/**
 * OnboardingReview — the register-or-update choice rests on the chain's
 * answer. A failed MembersRegistry read is never "unregistered": no "Publish &
 * register" button and no stake line are offered on it.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import "../support/mounted";
import "../support/plainLinks";
import { WALLET } from "../support/parties";
import { fireEvent, render, screen } from "@testing-library/react";
import { ERROR_TEXT } from "../support/readStates";
import { FAILED, PENDING } from "@/lib/shared/networkRead";

const reads = vi.hoisted(() => ({ registration: undefined as unknown, deposit: { status: "present", value: 10n ** 16n } as unknown, publish: vi.fn() }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET }));
const STATE = {
    profile: { name: "Seller", defaultTokenAddress: "0x0000000000000000000000000000000000000001" },
    assemblies: [{ bindingId: "b", subjectAddress: WALLET, processDesignHash: `0x${"ab".repeat(32)}` }],
    catalog: { items: [{ id: "i", name: "Item", description: "", price: "1", available: true }] } as { items: unknown[] },
};
vi.mock("@/lib/registries/onboardingState", () => ({
    useOnboardingState: () => ({ state: STATE, clear: vi.fn() }),
    onboardingStepLabel: (s: string) => s,
}));
vi.mock("@/lib/registries/useMembersRegistry", () => ({
    // The hooks' real shapes: `{ read }` for the registration, a read for the deposit.
    useMemberProfile: () => ({ read: reads.registration, refetch: () => undefined }),
    useRegistrationDeposit: () => reads.deposit,
    useWithdrawalCooldown: () => ({ data: 60n }),
}));
vi.mock("@/lib/registries/usePublishMemberProfile", () => ({
    usePublishMemberProfile: () => ({ publish: (...a: unknown[]) => reads.publish(...a), isPending: false, isConfirming: false, isSuccess: false, error: null }),
}));
vi.mock("@/components/shared/ContentImage", () => ({ ContentImage: () => null }));

import { OnboardingReview } from "@/components/members/OnboardingReview";

describe("OnboardingReview — a failed registration read offers no register/update choice", () => {
    it("absent: no 'Publish & register', no stake line", () => {
        reads.registration = { status: "absent" };
        render(<OnboardingReview />);
        expect(screen.queryByText("Publish & register")).toBeNull();
        expect(screen.queryByText("Update profile")).toBeNull();
        expect(screen.queryByText(/Stake:/)).toBeNull();
    });

    // The page has no line of its own for this read: its place stays empty,
    // and the draft, which is the browser's, shows as it stands.
    it.each([
        ["failed", FAILED],
        ["in flight", PENDING],
    ] as const)("%s: no 'Publish & register', no 'Update profile', no stake line, no error text and no loading line; the draft still shows", (_state, read) => {
        reads.registration = read;
        const { container } = render(<OnboardingReview />);
        const text = container.textContent ?? "";
        expect(screen.queryByText("Publish & register")).toBeNull();
        expect(screen.queryByText("Update profile")).toBeNull();
        expect(text).not.toMatch(/Stake:|Update your registered profile/);
        expect(text).not.toMatch(ERROR_TEXT);
        expect(text).not.toMatch(/Loading/);
        expect(text).toMatch(/Seller/);
        expect(text).toMatch(/Item/);
    });

    it("the chain's answer 'not registered': 'Publish & register' with the stake line", () => {
        reads.registration = { status: "present", value: { registered: false } };
        render(<OnboardingReview />);
        expect(screen.getByText("Publish & register")).toBeInTheDocument();
        expect(screen.getByText(/Stake:/)).toBeInTheDocument();
    });
});

describe("OnboardingReview — the stake a registration places is shown only as the registry answers it", () => {
    it.each([
        ["failed", FAILED],
        ["in flight", PENDING],
    ] as const)("the stake read %s, the wallet not registered: the publish is offered with no stake line, no figure standing in and no error text", (_state, read) => {
        reads.registration = { status: "present", value: { registered: false } };
        const answered = reads.deposit;
        reads.deposit = read;
        try {
            const { container } = render(<OnboardingReview />);
            const text = container.textContent ?? "";
            expect(screen.getByText("Publish & register")).toBeInTheDocument();
            expect(text).not.toMatch(/Stake:|tokens of the chain/);
            expect(text).not.toMatch(ERROR_TEXT);
            expect(text).not.toMatch(/Loading/);
        } finally {
            reads.deposit = answered;
        }
    });
});

describe("OnboardingReview — a member need not sell anything", () => {
    it("no catalog item: publishing is offered, with no 'add at least one item'", () => {
        reads.registration = { status: "present", value: { registered: false } };
        const items = STATE.catalog.items;
        STATE.catalog.items = [];
        try {
            render(<OnboardingReview />);
            expect(screen.getByText("Publish & register")).toBeInTheDocument();
            expect(screen.queryByText(/at least one item/i)).toBeNull();
        } finally {
            STATE.catalog.items = items;
        }
    });
});

// What the Publish click hands the publish: the draft the member reviewed, its
// catalog's items and the wallet that signs, and nothing of another wallet.
describe("OnboardingReview — Publish hands over the reviewed draft", () => {
    it("one click publishes the draft's profile, its items and the connected wallet, and the receipt shows what came back", async () => {
        reads.registration = { status: "present", value: { registered: false } };
        const TX = `0x${"7a".repeat(32)}`;
        reads.publish.mockReset().mockResolvedValue({ hash: TX, profileURI: "ipfs://profile-pinned", catalogURI: "ipfs://catalog-pinned" });
        const { container } = render(<OnboardingReview />);
        fireEvent.click(screen.getByTestId("review-confirm-publish"));
        await screen.findByText("ipfs://profile-pinned");
        expect(reads.publish).toHaveBeenCalledTimes(1);
        const [handed] = reads.publish.mock.calls[0] as [{ profileMetadata: { name: string; processBindings?: Array<{ processDesignHash: string; subjectAddress: string }> }; items: unknown[]; wallet: string }];
        expect(handed.wallet).toBe(WALLET);
        expect(handed.items).toEqual(STATE.catalog.items);
        expect(handed.profileMetadata.name).toBe("Seller");
        expect(handed.profileMetadata.processBindings?.map((b) => [b.processDesignHash, b.subjectAddress.toLowerCase()]))
            .toEqual([[`0x${"ab".repeat(32)}`, WALLET]]);
        expect(container.textContent).toContain("ipfs://catalog-pinned");
    });

    it("a refused publish shows the refusal and no receipt", async () => {
        reads.registration = { status: "present", value: { registered: false } };
        reads.publish.mockReset().mockRejectedValue(new Error("The pinning service refused the profile."));
        const { container } = render(<OnboardingReview />);
        fireEvent.click(screen.getByTestId("review-confirm-publish"));
        await screen.findByText(/The pinning service refused the profile\./);
        expect(container.textContent).not.toContain("Profile URI");
    });
});
