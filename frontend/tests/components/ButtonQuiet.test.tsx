/**
 * The quiet looks of `Button` (`components/ui/Button.tsx`): a secondary act in
 * muted text, flush with the text around it at any size, with no fill.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Button } from "@/components/ui/Button";

describe("Button — quiet and quietLink", () => {
    it.each(["quiet", "quietLink"] as const)("%s is muted text that darkens on hover, with no side padding and no fill", (variant) => {
        render(<Button variant={variant} size="sm">Cancel</Button>);
        const classes = screen.getByRole("button", { name: "Cancel" }).className.split(" ");
        expect(classes).toEqual(expect.arrayContaining(["text-ink-muted", "hover:text-ink-heading", "bg-transparent", "px-0", "text-xs"]));
        // The size's own side padding gives way to the look's.
        expect(classes).not.toContain("px-3");
        expect(classes.some((c) => c.startsWith("hover:bg-"))).toBe(false);
    });

    it("only quietLink is underlined", () => {
        render(<><Button variant="quiet">Add</Button><Button variant="quietLink">Delete</Button></>);
        expect(screen.getByRole("button", { name: "Add" }).className).not.toMatch(/(^| )underline( |$)/);
        expect(screen.getByRole("button", { name: "Delete" }).className).toMatch(/(^| )underline( |$)/);
    });

    it("a caller's class still wins over the look's", () => {
        render(<Button variant="quiet" size="sm" className="text-sm hover:text-error-fg">Remove</Button>);
        const classes = screen.getByRole("button", { name: "Remove" }).className.split(" ");
        expect(classes).toEqual(expect.arrayContaining(["text-sm", "hover:text-error-fg"]));
        expect(classes).not.toContain("text-xs");
        expect(classes).not.toContain("hover:text-ink-heading");
    });
});

// The small outline button a form field's own row carries: what eight call
// sites wrote as a class string over `variant="outline" size="compact"`.
describe("Button — outlineSoft and mini", () => {
    const FORMER = "text-[11px] px-2 py-1 rounded border-default text-ink-body hover:bg-paper hover:border-default-strong";
    const classesOf = (name: string) => screen.getByRole("button", { name }).className.split(" ").sort();

    it("outlineSoft at mini is the look the call sites wrote out, less the hover fill that repainted the fill at rest", () => {
        render(<>
            <Button variant="outline" size="compact" className={FORMER}>Former</Button>
            <Button variant="outlineSoft" size="mini">Now</Button>
        </>);
        expect(classesOf("Now")).toEqual(classesOf("Former").filter((c) => c !== "hover:bg-paper"));
        expect(classesOf("Now")).toContain("bg-paper");
    });

    it("mini keeps compact's 28px height, with the smaller text and padding", () => {
        render(<Button variant="outlineSoft" size="mini">Clear</Button>);
        expect(classesOf("Clear")).toEqual(expect.arrayContaining(["min-h-7", "px-2", "py-1", "text-[11px]", "rounded"]));
        expect(classesOf("Clear")).not.toContain("px-3");
        expect(classesOf("Clear")).not.toContain("text-xs");
    });

    it("outlineSoft darkens its border on hover and fills nothing", () => {
        render(<Button variant="outlineSoft" size="compact">Request</Button>);
        expect(classesOf("Request")).toEqual(expect.arrayContaining(["border-default", "text-ink-body", "hover:border-default-strong"]));
        expect(classesOf("Request").some((c) => c.startsWith("hover:bg-"))).toBe(false);
    });
});
