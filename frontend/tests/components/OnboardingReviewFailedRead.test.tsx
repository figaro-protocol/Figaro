/**
 * OnboardingReview — the register-or-update choice rests on the chain's
 * answer. A failed MembersRegistry read is never "unregistered": no "Publish &
 * register" button and no stake line are offered on it, and the publish's place
 * says whether the read is running or failed.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import "../support/mounted";
import "../support/plainLinks";
import { WALLET } from "../support/parties";
import { fireEvent, render, screen } from "@testing-library/react";
import { ERROR_TEXT } from "../support/readStates";
import { FILLED_DRAFT, review } from "../support/onboardingReviewQuiet";
import { FAILED, PENDING } from "@/lib/shared/networkRead";

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET }));
// The filled draft with one process design bound; the catalog is this file's
// own object, since one case empties it in place.
const STATE = {
    ...FILLED_DRAFT,
    processDesignBindings: [{ bindingId: "b", subjectAddress: WALLET, processDesignHash: `0x${"ab".repeat(32)}` }],
    catalog: { items: [...FILLED_DRAFT.catalog.items] as unknown[] },
};
review.state = STATE;

import { OnboardingReview } from "@/components/members/OnboardingReview";

describe("OnboardingReview — a failed registration read offers no register/update choice", () => {
    it("absent: no 'Publish & register', no stake line", () => {
        review.registration = { status: "absent" };
        render(<OnboardingReview />);
        expect(screen.queryByText("Publish & register")).toBeNull();
        expect(screen.queryByText("Update profile")).toBeNull();
        expect(screen.queryByText(/Stake:/)).toBeNull();
    });

    // The publish's place says which of the two it is, and the draft, which is
    // the browser's, shows as it stands.
    const expectNoPublishWithTheDraft = (container: HTMLElement) => {
        const text = container.textContent ?? "";
        expect(screen.queryByText("Publish & register")).toBeNull();
        expect(screen.queryByText("Update profile")).toBeNull();
        expect(screen.queryByTestId("review-confirm-publish")).toBeNull();
        expect(text).not.toMatch(/Stake:|Update your registered profile/);
        expect(text).toMatch(/Seller/);
        expect(text).toMatch(/Item/);
    };

    it("failed: the line that says the registration could not be read, no loading line, no publish; the draft still shows", () => {
        review.registration = FAILED;
        const { container } = render(<OnboardingReview />);
        expect(screen.getByTestId("review-registration-read-failed").textContent)
            .toBe("The network could not be read for this wallet's registration, so nothing is shown here.");
        expect(container.textContent).not.toMatch(/Loading/);
        expectNoPublishWithTheDraft(container);
    });

    it("in flight: the loading line, no error text, no publish; the draft still shows", () => {
        review.registration = PENDING;
        const { container } = render(<OnboardingReview />);
        expect(screen.getByText("Loading…")).toBeInTheDocument();
        expect(container.textContent).not.toMatch(ERROR_TEXT);
        expectNoPublishWithTheDraft(container);
    });

    it("the chain's answer 'not registered': 'Publish & register' with the stake line", () => {
        review.registration = { status: "present", value: { registered: false } };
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
        review.registration = { status: "present", value: { registered: false } };
        const answered = review.deposit;
        review.deposit = read;
        try {
            const { container } = render(<OnboardingReview />);
            const text = container.textContent ?? "";
            expect(screen.getByText("Publish & register")).toBeInTheDocument();
            expect(text).not.toMatch(/Stake:|tokens of the chain/);
            expect(text).not.toMatch(ERROR_TEXT);
            expect(text).not.toMatch(/Loading/);
        } finally {
            review.deposit = answered;
        }
    });
});

describe("OnboardingReview — a member need not sell anything", () => {
    it("no catalog item: publishing is offered, with no 'add at least one item'", () => {
        review.registration = { status: "present", value: { registered: false } };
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
        review.registration = { status: "present", value: { registered: false } };
        const TX = `0x${"7a".repeat(32)}`;
        review.publish.mockReset().mockResolvedValue({ hash: TX, profileURI: "ipfs://profile-pinned", catalogURI: "ipfs://catalog-pinned" });
        const { container } = render(<OnboardingReview />);
        fireEvent.click(screen.getByTestId("review-confirm-publish"));
        await screen.findByText("ipfs://profile-pinned");
        expect(review.publish).toHaveBeenCalledTimes(1);
        const [handed] = review.publish.mock.calls[0] as [{ profileMetadata: { name: string; processDesignBindings?: Array<{ processDesignHash: string; subjectAddress: string }> }; items: unknown[]; wallet: string }];
        expect(handed.wallet).toBe(WALLET);
        expect(handed.items).toEqual(STATE.catalog.items);
        expect(handed.profileMetadata.name).toBe("Seller");
        expect(handed.profileMetadata.processDesignBindings?.map((b) => [b.processDesignHash, b.subjectAddress.toLowerCase()]))
            .toEqual([[`0x${"ab".repeat(32)}`, WALLET]]);
        expect(container.textContent).toContain("ipfs://catalog-pinned");
    });

    it("a refused publish shows the refusal and no receipt", async () => {
        review.registration = { status: "present", value: { registered: false } };
        review.publish.mockReset().mockRejectedValue(new Error("The pinning service refused the profile."));
        const { container } = render(<OnboardingReview />);
        fireEvent.click(screen.getByTestId("review-confirm-publish"));
        await screen.findByText(/The pinning service refused the profile\./);
        expect(container.textContent).not.toContain("Profile URI");
    });
});
