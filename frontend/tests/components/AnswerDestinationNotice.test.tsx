/**
 * AnswerDestinationNotice — where a seller's answer to a draft would go, shown
 * on `/sign` before the seller signs it: one line for each destination. With
 * no key the answer is not sent and the line says the buyer must publish its
 * sealing key first; a failed read is offered a retry. No destination offers
 * a choice to send the answer unsealed.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AnswerDestinationNotice } from "@/components/runtime/AnswerDestinationNotice";

function renderNotice(destination: Parameters<typeof AnswerDestinationNotice>[0]["destination"]) {
    const onRetry = vi.fn();
    render(<AnswerDestinationNotice destination={destination} buyerName="0xb1…00b1" onRetry={onRetry} />);
    return { onRetry, text: () => screen.getByTestId("answer-destination").textContent ?? "" };
}

describe("AnswerDestinationNotice", () => {
    it("while the buyer's profile is read: a loading line", () => {
        const { text } = renderNotice("pending");
        expect(text()).toBe("Reading 0xb1…00b1's member profile for where your answer goes.");
    });

    it("a signed reply key: the answer goes sealed to it", () => {
        expect(renderNotice("reply-key").text()).toBe("Your answer goes sealed to the reply key 0xb1…00b1 signed into this order.");
    });

    it("a published key: the answer goes sealed to it", () => {
        expect(renderNotice("profile-key").text()).toBe("Your answer goes sealed to 0xb1…00b1's published sealing key.");
    });

    it("a refused reply key: no answer can go", () => {
        expect(renderNotice("reply-refused").text()).toBe("The reply key in this order failed its signature check, so no answer can go to 0xb1…00b1.");
    });

    it("a failed read: never no key; a retry", () => {
        const { onRetry, text } = renderNotice("failed");
        expect(text()).toContain("0xb1…00b1's member profile could not be read");
        fireEvent.click(screen.getByTestId("answer-destination-retry"));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("no key: the answer is not sent until the buyer publishes its key, and a retry", () => {
        const { onRetry, text } = renderNotice("no-key");
        expect(text()).toContain("Your answer is not sent: 0xb1…00b1 must publish its sealing key in its member profile first.");
        fireEvent.click(screen.getByTestId("answer-destination-retry"));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("a published key the buyer's wallet did not sign: the answer is not sent, and a retry", () => {
        const { onRetry, text } = renderNotice("unbound-key");
        // The remedy names the place: a member publishes its sealing key from
        // its member profile's Agents page (`MemberEditAgents`), as the share
        // panel and the Orders row say.
        expect(text()).toContain(
            "Your answer is not sent: the sealing key in 0xb1…00b1's member profile is not signed by its wallet, so it may not be theirs. "
            + "They must publish it again from their member profile's Agents page.",
        );
        fireEvent.click(screen.getByTestId("answer-destination-retry"));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("no destination offers a button but the retry", () => {
        for (const d of ["pending", "reply-key", "profile-key", "reply-refused", "failed", "no-key", "unbound-key"] as const) {
            const { unmount } = render(<AnswerDestinationNotice destination={d} buyerName="b" onRetry={() => {}} />);
            const buttons = screen.queryAllByRole("button").map((b) => b.getAttribute("data-testid"));
            expect(buttons.every((id) => id === "answer-destination-retry")).toBe(true);
            unmount();
        }
    });
});
