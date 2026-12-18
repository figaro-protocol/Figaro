/**
 * DispatchRacePanel: the quote ceiling. Proves that a ceiling the token cannot
 * carry is refused in words and starts no race, and that an amount it carries
 * is handed on as typed.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DispatchRacePanel } from "@/components/runtime/DispatchRacePanel";

const IDLE = { step: "idle", error: null, candidates: [], repliedCount: 0, result: null } as unknown as Parameters<typeof DispatchRacePanel>[0]["race"];

describe("DispatchRacePanel: the quote ceiling", () => {
    it("refuses a ceiling finer than the token, and starts at one it carries", () => {
        const onStart = vi.fn();
        render(<DispatchRacePanel race={IDLE} onStart={onStart} tokenSymbol="USDC" decimals={6} />);
        const type = (value: string) => fireEvent.change(screen.getByTestId("quote-ceiling-input"), { target: { value } });
        type("0.0000001");
        expect(screen.getByTestId("quote-ceiling-invalid").textContent).toContain("at most 6 decimal places");
        expect(screen.getByTestId("quote-start")).toBeDisabled();
        type("2.5");
        expect(screen.queryByTestId("quote-ceiling-invalid")).toBeNull();
        fireEvent.click(screen.getByTestId("quote-start"));
        expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ ceiling: "2.5" }));
    });
});
