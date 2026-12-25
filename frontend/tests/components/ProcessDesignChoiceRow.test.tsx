import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ProcessDesignChoiceRow } from "@/components/members/ProcessDesignChoiceRow";
import type { ProcessDesignChoice } from "@/lib/registries/processDesignChoices";
import { processDesignChoice } from "../support/processDesignChoice";

/**
 * The wizard's process design picker reads as the designer wrote it: name, then the
 * summary that says which trade the process design is for, then the slug and the
 * shape. Rendering the slug and a clause list alone is how a seller of one mug
 * picked a freight process design by accident.
 */

const CHOICE = processDesignChoice({
    summary: "One bonded order at the counter: buyer and seller, no process in between.",
    clauses: ["figaro-commerce", "figaro-schedule"],
});

const renderRow = (choice: ProcessDesignChoice) =>
    render(
        <ProcessDesignChoiceRow
            choice={choice}
            checked={false}
            onToggle={vi.fn()}
            testIdPrefix="seller-process-design"
        />,
    );

describe("ProcessDesignChoiceRow", () => {
    it("leads with the designer's name and summary", () => {
        renderRow(CHOICE);
        expect(screen.getByText("Point of sale")).toBeInTheDocument();
        expect(screen.getByTestId(`seller-process-design-summary-${CHOICE.slug}`))
            .toHaveTextContent("One bonded order at the counter");
    });

    it("keeps the slug on the row, secondary to the name", () => {
        const { container } = renderRow(CHOICE);
        const slug = container.querySelector("code");
        expect(slug).toHaveTextContent(CHOICE.slug);
    });

    it("renders the name it is given, a slug included", () => {
        // The fall back to the slug is the projection's (`processDesignChoiceEditorial.test.tsx`);
        // the row renders what it is given.
        renderRow({ ...CHOICE, name: CHOICE.slug, summary: null });
        expect(screen.getByText(CHOICE.slug, { selector: "span" })).toBeInTheDocument();
    });

    it("renders no summary line when the process design carries no prose", () => {
        renderRow({ ...CHOICE, summary: null });
        expect(screen.queryByTestId(`seller-process-design-summary-${CHOICE.slug}`)).toBeNull();
    });

    it("renders the shape alongside the summary — words and structure, not one or the other", () => {
        renderRow(CHOICE);
        expect(screen.getByTestId(`seller-process-design-shape-${CHOICE.slug}`))
            .toHaveTextContent("1 agreement · 2 clauses");
    });

    it("says nothing of a process design it cannot read: no shape line, no loading line, no summary, only the slug and the networks", () => {
        renderRow({
            ...CHOICE,
            state: "error",
            name: CHOICE.slug,
            summary: null,
            agreementCount: null,
            clauses: null,
        });
        expect(screen.queryByTestId(`seller-process-design-summary-${CHOICE.slug}`)).toBeNull();
        expect(screen.queryByTestId(`seller-process-design-shape-${CHOICE.slug}`)).toBeNull();
        expect(screen.queryByText(/Loading/)).toBeNull();
        const row = screen.getByTestId(`seller-process-design-row-${CHOICE.slug}`);
        // The slug as the heading and as the code line, then the networks and the inspect link.
        expect(row.textContent).toBe(`${CHOICE.slug}${CHOICE.slug}Networks: local-anvilInspect ↗`);
    });

    it("offers the inspect link into the read-only designer view", () => {
        renderRow(CHOICE);
        expect(screen.getByTestId(`seller-process-design-inspect-${CHOICE.slug}`))
            .toHaveAttribute("href", `/processes/designer/view?slug=${CHOICE.slug}`);
    });
});
