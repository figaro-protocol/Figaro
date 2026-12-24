/**
 * `ConfirmInline` (`components/shared/ConfirmInline.tsx`): the explanation, the
 * confirm and cancel pair and the failure line of an act confirmed in place.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConfirmInline } from "@/components/shared/ConfirmInline";

const base = {
    explanation: "Removes the catalog from your profile.",
    confirmLabel: "Confirm delete",
    busyLabel: "Deleting…",
    busy: false,
    onConfirm: () => undefined,
    onCancel: () => undefined,
};

describe("ConfirmInline", () => {
    it("says what the act does, and hands each button's click to its own handler", () => {
        const onConfirm = vi.fn();
        const onCancel = vi.fn();
        render(<ConfirmInline {...base} onConfirm={onConfirm} onCancel={onCancel} />);
        expect(screen.getByText("Removes the catalog from your profile.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
        expect(onConfirm).toHaveBeenCalledTimes(1);
        expect(onCancel).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it("while the act runs, the confirm carries its in-flight label and neither button can be pressed", () => {
        render(<ConfirmInline {...base} busy />);
        expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Confirm delete" })).toBeNull();
    });

    it("held back by the caller, the confirm cannot be pressed and the cancel can", () => {
        render(<ConfirmInline {...base} disabled />);
        expect(screen.getByRole("button", { name: "Confirm delete" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    });

    it("shows the act's failure as an alert under what the caller adds, and none when there is none", () => {
        const { rerender, container } = render(<ConfirmInline {...base}><p data-testid="gas">gas</p></ConfirmInline>);
        expect(screen.queryByRole("alert")).toBeNull();
        rerender(<ConfirmInline {...base} error="Deleting the catalog failed."><p data-testid="gas">gas</p></ConfirmInline>);
        const alert = screen.getByRole("alert");
        expect(alert.textContent).toBe("Deleting the catalog failed.");
        expect(screen.getByTestId("gas").compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(container.firstElementChild?.tagName).toBe("DIV");
    });

    it("stands as a list item, with the caller's classes, when asked", () => {
        const { container } = render(<ul><ConfirmInline {...base} as="li" className="py-3" /></ul>);
        const item = container.querySelector("li")!;
        expect(item).toHaveClass("py-3");
        expect(item.querySelector("button")).not.toBeNull();
    });
});
