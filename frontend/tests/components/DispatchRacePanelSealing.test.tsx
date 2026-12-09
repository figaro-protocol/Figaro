/**
 * DispatchRacePanel — how the drafts travel. Before the race the panel says
 * each draft goes sealed to its seller's published key, and that a seller
 * that publishes none gets no draft; it offers no choice to send one
 * unsealed. While the
 * wallet is asked for reply-key signatures, the panel says how many and that
 * none moves any token.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DispatchRacePanel } from "@/components/runtime/DispatchRacePanel";
import { replyKeySignaturesLine, type ReplySignatureCount } from "@/lib/checkout/dispatchRace";

const NO_REPLY_SIGNATURES: ReplySignatureCount = { beforeRace: 0, duringRace: 0, atConfirmation: 0, atDelivery: 0 };

const raceAt = (step: "idle" | "signing" | "drafting" | "racing", replySignatures: ReplySignatureCount = NO_REPLY_SIGNATURES) => ({
    step,
    error: null,
    candidates: [],
    repliedCount: 0,
    result: null,
    quoting: false,
    replySignatures,
    start: vi.fn(),
    reset: vi.fn(),
    pick: vi.fn(),
    selectNow: vi.fn(),
}) as unknown as Parameters<typeof DispatchRacePanel>[0]["race"];

describe("DispatchRacePanel — sealed drafts", () => {
    it("before the race: the sealing line, a seller with no key gets no draft, and the panel offers no choice to send unsealed", () => {
        const onStart = vi.fn();
        render(<DispatchRacePanel race={raceAt("idle")} onStart={onStart} tokenSymbol="DNM" decimals={18} />);
        const line = screen.getByTestId("race-sealing-line").textContent ?? "";
        expect(line).toContain("Each draft goes sealed to the seller's published sealing key.");
        expect(line).toContain("A seller that publishes no sealing key gets no draft: it must publish its key first.");
        expect(screen.queryByRole("checkbox")).toBeNull();
        fireEvent.click(screen.getByTestId("race-start"));
        expect(onStart).toHaveBeenCalledTimes(1);
        expect(Object.keys(onStart.mock.calls[0]![0])).not.toContain("whenNoKey");
    });

    it("while the wallet is asked: every reply-key signature before, during and after the race, and that none moves any token", () => {
        render(<DispatchRacePanel race={raceAt("signing", { beforeRace: 2, duringRace: 1, atConfirmation: 0, atDelivery: 1 })} onStart={vi.fn()} tokenSymbol="DNM" decimals={18} />);
        expect(screen.getByTestId("race-reply-signatures").textContent).toBe(
            "Before the race starts, your wallet asks 2 signatures, one for each seller without an agent endpoint whose profile publishes a sealing key. "
            + "During the race it asks 1 signature, one for each agent seller whose profile publishes a sealing key, as the draft goes to its endpoint. "
            + "If an agent seller wins, your wallet asks one more signature when the signed order is delivered to its endpoint. "
            + "Each signs a reply key, so the answer comes back sealed to you. None moves any token.",
        );
    });

    it("the count stays on the page while the race runs, so a signature asked during it was stated before", () => {
        render(<DispatchRacePanel race={raceAt("racing", { beforeRace: 0, duringRace: 2, atConfirmation: 0, atDelivery: 1 })} onStart={vi.fn()} tokenSymbol="DNM" decimals={18} />);
        expect(screen.getByTestId("race-reply-signatures").textContent).toContain("During the race your wallet asks 2 signatures");
    });

    it("a race that asks no signature states none", () => {
        expect(replyKeySignaturesLine(NO_REPLY_SIGNATURES)).toBe("");
        render(<DispatchRacePanel race={raceAt("racing")} onStart={vi.fn()} tokenSymbol="DNM" decimals={18} />);
        expect(screen.queryByTestId("race-reply-signatures")).toBeNull();
    });
});
