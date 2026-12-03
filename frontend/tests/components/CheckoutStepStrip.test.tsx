/**
 * The strip of an order's acts, at checkout (the buyer) and at /sign (the
 * seller): derived from the order flow's state (`OrderFlowStep`), stored
 * nowhere, and drawn by the one step indicator the member wizard uses.
 */
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { StepIndicator } from "@/components/shared/StepIndicator";
import { buyerCheckoutStrip, sellerSignStrip, type OrderActsStrip } from "@/lib/checkout/checkoutSteps";
import { ONBOARDING_STEPS, onboardingStepHref } from "@/lib/registries/onboardingState";

function draw(strip: OrderActsStrip) {
    return render(<StepIndicator steps={strip.steps} currentStepId={strip.current} label="Order progress" testId="strip" />);
}

function currentLabel(): string | null {
    const current = screen.getByTestId("strip").querySelector('[aria-current="step"]');
    return current ? current.textContent : null;
}

describe("buyerCheckoutStrip — the buyer's acts at checkout", () => {
    it("names every act ahead before the buyer starts, the first one current", () => {
        draw(buyerCheckoutStrip("idle", false));
        const items = within(screen.getByTestId("strip")).getAllByRole("listitem").map((li) => li.textContent);
        expect(items).toEqual([
            "1Approve your bond",
            "2Sign the order",
            "3Send it to the seller",
            "4Seller signs, order committed",
            "5You close the process",
        ]);
        expect(currentLabel()).toBe("1Approve your bond");
    });

    it("marks the act the flow is in", () => {
        const cases: Array<[Parameters<typeof buyerCheckoutStrip>[0], boolean, string]> = [
            ["idle", true, "1Approve your bond"],
            ["signing", false, "2Sign the order"],
            ["sharing", false, "3Send it to the seller"],
            ["awaiting-seller", false, "3Send it to the seller"],
            ["committing", false, "4Seller signs, order committed"],
            ["done", false, "5You close the process"],
        ];
        for (const [step, approving, label] of cases) {
            const { unmount } = draw(buyerCheckoutStrip(step, approving));
            expect(currentLabel(), `${step}${approving ? " + approving" : ""}`).toBe(label);
            unmount();
        }
    });

    it("marks no act on an error: an error is no step", () => {
        draw(buyerCheckoutStrip("error", false));
        expect(currentLabel()).toBeNull();
        expect(screen.getAllByRole("listitem")).toHaveLength(5);
    });
});

describe("sellerSignStrip — the seller's acts at /sign, on the live path", () => {
    it("on a buyer-signed order: approve, counter-sign, commit, then the buyer closes", () => {
        draw(sellerSignStrip("idle", { offer: false, approved: false }));
        expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
            "1Approve your bond",
            "2Counter-sign",
            "3Order committed",
            "4Buyer closes the process",
        ]);
        expect(currentLabel()).toBe("1Approve your bond");
    });

    it("moves past the approval once it is done, and follows the flow", () => {
        const cases: Array<[Parameters<typeof sellerSignStrip>[0], boolean, string]> = [
            ["idle", true, "2Counter-sign"],
            ["signing", true, "2Counter-sign"],
            ["committing", true, "3Order committed"],
            ["done", true, "4Buyer closes the process"],
        ];
        for (const [step, approved, label] of cases) {
            const { unmount } = draw(sellerSignStrip(step, { offer: false, approved }));
            expect(currentLabel(), step).toBe(label);
            unmount();
        }
    });

    it("on an offer (a race draft or a request for a quote): the buyer chooses and commits", () => {
        draw(sellerSignStrip("awaiting-buyer", { offer: true, approved: true }));
        expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
            "1Approve your bond",
            "2Counter-sign the offer",
            "3Return it to the buyer",
            "4Buyer chooses and commits",
            "5Buyer closes the process",
        ]);
        expect(currentLabel()).toBe("4Buyer chooses and commits");
    });

    it("marks no act on an error", () => {
        draw(sellerSignStrip("error", { offer: true, approved: true }));
        expect(currentLabel()).toBeNull();
    });
});

describe("StepIndicator — links only where the caller gives one", () => {
    it("the member wizard keeps its links back to steps already passed", () => {
        render(
            <StepIndicator
                steps={ONBOARDING_STEPS.map((s) => ({ id: s.id, label: s.label, href: onboardingStepHref(s.id) }))}
                currentStepId="catalog"
                label="Onboarding progress"
            />,
        );
        expect(screen.getByRole("link", { name: /Identity/ }).getAttribute("href")).toBe(onboardingStepHref("profile"));
        expect(screen.queryByRole("link", { name: /Review/ })).toBeNull();
    });

    it("the order strip renders no link, even for an act already passed", () => {
        draw(buyerCheckoutStrip("awaiting-seller", false));
        expect(screen.queryAllByRole("link")).toHaveLength(0);
    });
});
