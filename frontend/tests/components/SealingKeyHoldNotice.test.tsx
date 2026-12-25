/**
 * SealingKeyHoldNotice — the one rendering of a sealing-key hold. Every
 * surface's sentence comes from `sealingKeyHoldLine`; a surface with its own
 * control to try again passes no `onRetry` and gets the sentence alone.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SealingKeyHoldNotice } from "@/components/runtime/SealingKeyHoldNotice";
import { sealingKeyHoldLine } from "@/lib/shared/sealingKeyHoldLine";

describe("sealingKeyHoldLine", () => {
    it("a failed read says what is not known, for each thing held back", () => {
        expect(sealingKeyHoldLine("read-failed", "B", "answer"))
            .toBe("B's member profile could not be read, so it is not known where your answer would go. Nothing is signed or sent until it is read.");
        expect(sealingKeyHoldLine("read-failed", "B", "order"))
            .toBe("B's member profile could not be read, so it is not known whether it publishes a sealing key. Nothing is sent until it is read.");
        expect(sealingKeyHoldLine("read-failed", "B", "attempt"))
            .toBe("B's member profile could not be read, so it is not known whether it publishes a sealing key. Nothing was sent or copied; try again.");
    });

    it("no key: the counterparty must publish one first", () => {
        expect(sealingKeyHoldLine("no-key", "B", "order")).toBe("This order is not sent: B must publish its sealing key in its member profile first.");
        expect(sealingKeyHoldLine("no-key", "B", "attempt")).toBe("Nothing was sent or copied: B must publish its sealing key in its member profile first.");
    });

    it.each(["answer", "order", "attempt"] as const)("an unsigned key held from the %s: the remedy names the Agents page", (held) => {
        expect(sealingKeyHoldLine("unbound-key", "B", held)).toContain(
            ": the sealing key in B's member profile is not signed by its wallet, so it may not be theirs. They must publish it again from their member profile's Agents page.",
        );
    });
});

describe("SealingKeyHoldNotice", () => {
    it("with a retry: the sentence, then a Read again button under the surface's own test ids", () => {
        const onRetry = vi.fn();
        render(<SealingKeyHoldNotice hold="no-key" name="B" held="order" testId="hold" destination="no-key" onRetry={onRetry} retryTestId="hold-retry" />);
        const notice = screen.getByTestId("hold");
        expect(notice.getAttribute("data-destination")).toBe("no-key");
        expect(notice.textContent).toBe(`${sealingKeyHoldLine("no-key", "B", "order")}Read again`);
        fireEvent.click(screen.getByTestId("hold-retry"));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("without a retry: the sentence alone, the test id on its paragraph, no button", () => {
        render(<SealingKeyHoldNotice hold="unbound-key" name="B" held="attempt" testId="hold" className="mt-1" />);
        const notice = screen.getByTestId("hold");
        expect(notice.tagName).toBe("P");
        expect(notice.className).toContain("mt-1");
        expect(notice.textContent).toBe(sealingKeyHoldLine("unbound-key", "B", "attempt"));
        expect(screen.queryByRole("button")).toBeNull();
    });
});
