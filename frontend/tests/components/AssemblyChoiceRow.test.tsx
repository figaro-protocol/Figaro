import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { AssemblyChoiceRow } from "@/components/members/AssemblyChoiceRow";
import type { AssemblyChoice } from "@/lib/registries/assemblyChoices";

/**
 * The wizard's assembly picker reads as the designer wrote it: name, then the
 * summary that says which trade the assembly is for, then the slug and the
 * shape. Rendering the slug and a clause list alone is how a seller of one mug
 * picked a freight assembly by accident.
 */

const CHOICE: AssemblyChoice = {
    slug: "asm-9ffb1eb79755a9ab",
    registeredBy: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    processDesignHash: `0x${"ab".repeat(32)}` as `0x${string}`,
    contentURI: "ipfs://QmAssembly",
    blockNumber: 1n,
    networkTargets: ["local-anvil"],
    state: "loaded",
    name: "Point of sale",
    summary: "One bonded order at the counter: buyer and seller, no process in between.",
    image: null,
    agreementCount: 1,
    clauses: ["figaro-commerce", "figaro-schedule"],
    hydratedAssembly: null,
    stakeWithdrawn: false,
};

const renderRow = (choice: AssemblyChoice) =>
    render(
        <AssemblyChoiceRow
            choice={choice}
            checked={false}
            onToggle={vi.fn()}
            testIdPrefix="seller-assembly"
        />,
    );

describe("AssemblyChoiceRow", () => {
    it("leads with the designer's name and summary", () => {
        renderRow(CHOICE);
        expect(screen.getByText("Point of sale")).toBeInTheDocument();
        expect(screen.getByTestId(`seller-assembly-summary-${CHOICE.slug}`))
            .toHaveTextContent("One bonded order at the counter");
    });

    it("keeps the slug on the row, secondary to the name", () => {
        const { container } = renderRow(CHOICE);
        const slug = container.querySelector("code");
        expect(slug).toHaveTextContent(CHOICE.slug);
    });

    it("renders the name it is given, a slug included", () => {
        // The fall back to the slug is the projection's (`assemblyChoiceEditorial.test.tsx`);
        // the row renders what it is given.
        renderRow({ ...CHOICE, name: CHOICE.slug, summary: null });
        expect(screen.getByText(CHOICE.slug, { selector: "span" })).toBeInTheDocument();
    });

    it("renders no summary line when the assembly carries no prose", () => {
        renderRow({ ...CHOICE, summary: null });
        expect(screen.queryByTestId(`seller-assembly-summary-${CHOICE.slug}`)).toBeNull();
    });

    it("renders the shape alongside the summary — words and structure, not one or the other", () => {
        renderRow(CHOICE);
        expect(screen.getByTestId(`seller-assembly-shape-${CHOICE.slug}`))
            .toHaveTextContent("1 agreement · 2 clauses");
    });

    it("says nothing of an assembly it cannot read: no shape line, no loading line, no summary, only the slug and the networks", () => {
        renderRow({
            ...CHOICE,
            state: "error",
            name: CHOICE.slug,
            summary: null,
            agreementCount: null,
            clauses: null,
        });
        expect(screen.queryByTestId(`seller-assembly-summary-${CHOICE.slug}`)).toBeNull();
        expect(screen.queryByTestId(`seller-assembly-shape-${CHOICE.slug}`)).toBeNull();
        expect(screen.queryByText(/Loading/)).toBeNull();
        const row = screen.getByTestId(`seller-assembly-row-${CHOICE.slug}`);
        // The slug as the heading and as the code line, then the networks and the inspect link.
        expect(row.textContent).toBe(`${CHOICE.slug}${CHOICE.slug}Networks: local-anvilInspect ↗`);
    });

    it("offers the inspect link into the read-only designer view", () => {
        renderRow(CHOICE);
        expect(screen.getByTestId(`seller-assembly-inspect-${CHOICE.slug}`))
            .toHaveAttribute("href", `/processes/designer/view?slug=${CHOICE.slug}`);
    });
});
