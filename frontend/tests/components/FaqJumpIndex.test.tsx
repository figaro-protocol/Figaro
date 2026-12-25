/**
 * The jump index at the top of a FAQ page (`components/marketing/FaqJumpIndex.tsx`):
 * each group's heading, and under it one link per question to that question's
 * section on the page.
 */
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { FaqJumpIndex } from "@/components/marketing/FaqJumpIndex";

const GROUPS = [
    { heading: "Bonds", questions: [{ id: "why-twice", title: "Why twice the payment?" }, { id: "who-resolves", title: "Who resolves?" }] },
    { heading: "Data", questions: [{ id: "who-holds", title: "Who holds the content?" }] },
];

/** `question -> href` for each link under the group of that heading. */
function linksUnder(heading: string): [string, string | null][] {
    const group = screen.getByRole("heading", { name: heading }).parentElement as HTMLElement;
    return within(group).getAllByRole("link").map((a) => [a.querySelector("span")?.textContent ?? "", a.getAttribute("href")]);
}

describe("FaqJumpIndex", () => {
    it("is a navigation landmark named for what it does", () => {
        render(<FaqJumpIndex groups={GROUPS} />);
        expect(screen.getByRole("navigation", { name: "Jump to a question" })).toBeInTheDocument();
    });

    it("lists each group's questions under its heading, each linking to its section's anchor, in order", () => {
        render(<FaqJumpIndex groups={GROUPS} />);
        expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Bonds", "Data"]);
        expect(linksUnder("Bonds")).toEqual([["Why twice the payment?", "#why-twice"], ["Who resolves?", "#who-resolves"]]);
        expect(linksUnder("Data")).toEqual([["Who holds the content?", "#who-holds"]]);
    });

    it("names a link by its question alone: the arrow is hidden from assistive technology", () => {
        render(<FaqJumpIndex groups={GROUPS} />);
        const link = screen.getByRole("link", { name: "Who resolves?" });
        expect(link).toHaveAttribute("href", "#who-resolves");
    });

    it("with no group lists no link", () => {
        render(<FaqJumpIndex groups={[]} />);
        expect(screen.queryAllByRole("link")).toEqual([]);
    });
});
