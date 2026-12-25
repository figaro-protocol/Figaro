/**
 * DispatchRacePanel — the reset controls wait while a checkout attempt is in
 * flight. The attempt was built from the race's outcome; "Race again" or
 * "Try again" clicked meanwhile would clear the outcome the attempt signs.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { DispatchRacePanel } from "@/components/runtime/DispatchRacePanel";

import { WON_RACE, raceAt } from "../support/checkoutPageMock";

/** The race at its last step: won, its deadline long past, or failed. */
const ended = (step: "done" | "error") =>
    raceAt(step, step === "error" ? { error: "The race failed." } : { result: { ...WON_RACE, deadline: 1n } });

describe("DispatchRacePanel — reset while an attempt is in flight", () => {
    for (const step of ["done", "error"] as const) {
        it(`the ${step} step's reset is disabled during an attempt and enabled after`, () => {
            const view = render(<DispatchRacePanel race={ended(step)} onStart={vi.fn()} tokenSymbol="DNM" decimals={18} attemptInFlight />);
            expect((screen.getByTestId("race-reset") as HTMLButtonElement).disabled).toBe(true);
            view.rerender(<DispatchRacePanel race={ended(step)} onStart={vi.fn()} tokenSymbol="DNM" decimals={18} attemptInFlight={false} />);
            expect((screen.getByTestId("race-reset") as HTMLButtonElement).disabled).toBe(false);
            view.unmount();
        });
    }
});
