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
