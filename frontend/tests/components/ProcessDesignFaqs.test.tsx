/**
 * The FAQ page's section of each published process design's own questions
 * (`components/process-designs/ProcessDesignFaqs.tsx`), in each state of its reads.
 *
 * The section shows only what the registry and the pinned documents gave: a
 * design with questions is a group under its name with a link to the design;
 * a design with none, or whose document did not verify (the hydrated list
 * leaves it out), is absent; with no
 * group at all the section is absent.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ProcessDesignFaqs } from "@/components/process-designs/ProcessDesignFaqs";
import type { ProcessDesignChoice } from "@/lib/registries/processDesignChoices";
import { processDesignChoice } from "../support/processDesignChoice";

type Read = { status: "pending" } | { status: "failed"; error: string } | { status: "present"; value: ProcessDesignChoice[] };

const m = vi.hoisted(() => ({ read: { status: "pending" } as unknown, fetchProcessDesign: vi.fn() }));

// The section reads the one hydrated list (`useProcessDesignChoices`) and fetches no
// document of its own: a design whose document did not verify is not in that list.
vi.mock("@/lib/registries/processDesignChoices", () => ({ useProcessDesignChoices: () => ({ read: m.read }) }));
vi.mock("@/lib/registries/useProcessDesignRegistry", () => ({ fetchProcessDesign: m.fetchProcessDesign }));

/** A listed design whose document verified, carrying `doc`'s name and questions. */
const loaded = (slug: string, doc: { name?: string; faq: { question: string; answer: string }[] }): ProcessDesignChoice =>
    processDesignChoice({ slug, name: doc.name ?? slug, hydratedProcessDesign: { processDesign: doc } as unknown as ProcessDesignChoice["hydratedProcessDesign"] });

const ROWS = [
    loaded("escrow-a1", { name: "Escrowed delivery", faq: [{ question: "When is the courier paid?", answer: "When the buyer resolves." }] }),
    loaded("data sale/b2", { faq: [{ question: "Who holds the file?", answer: "The seller, until disclosed." }, { question: "Can it be resold?", answer: "By its holder." }] }),
    loaded("silent-c3", { name: "No questions", faq: [] }),
    // Listed and still being read: named by its slug, no document yet.
    processDesignChoice({ slug: "loading-d4", name: "loading-d4", state: "loading", hydratedProcessDesign: null }),
];

const present = (value: ProcessDesignChoice[]): Read => ({ status: "present", value });

describe("ProcessDesignFaqs", () => {
    it.each([
        ["is still being read", { status: "pending" }],
        ["could not be read", { status: "failed", error: "no endpoint answered" }],
    ] as [string, Read][])("shows nothing and fetches no document while the registry %s", (_state, read) => {
        m.read = read;
        const { container } = render(<ProcessDesignFaqs />);
        expect(container).toBeEmptyDOMElement();
        expect(m.fetchProcessDesign).not.toHaveBeenCalled();
    });

    it("shows nothing for a registry with no design", () => {
        m.read = present([]);
        const { container } = render(<ProcessDesignFaqs />);
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing when no design's document has a question", () => {
        m.read = present([ROWS[2], ROWS[3]]);
        const { container } = render(<ProcessDesignFaqs />);
        expect(container).toBeEmptyDOMElement();
    });

    it("takes each design's document from the hydrated list, which checked it against its anchored hash, and fetches none itself", async () => {
        m.read = present(ROWS);
        render(<ProcessDesignFaqs />);
        await screen.findAllByTestId("process-design-faq");
        expect(m.fetchProcessDesign).not.toHaveBeenCalled();
    });

    it("shows one group per design that has questions: its name, each question with its answer, and a link to the design", async () => {
        m.read = present(ROWS);
        render(<ProcessDesignFaqs />);
        const groups = await screen.findAllByTestId("process-design-faq");
        expect(groups).toHaveLength(2);

        const escrow = within(groups[0]);
        expect(escrow.getByRole("heading", { name: "Escrowed delivery" })).toBeInTheDocument();
        expect(escrow.getByText("When is the courier paid?").nextElementSibling).toHaveTextContent("When the buyer resolves.");
        expect(escrow.getByRole("link", { name: "The process design" })).toHaveAttribute("href", "/processes/designer/view?slug=escrow-a1");

        const data = within(groups[1]);
        expect(data.getAllByRole("term").map((t) => t.textContent)).toEqual(["Who holds the file?", "Can it be resold?"]);
        expect(data.getByText("Can it be resold?").nextElementSibling).toHaveTextContent("By its holder.");
    });

    it("names a design that states no name by its slug, and encodes the slug in its link", async () => {
        m.read = present([ROWS[1]]);
        render(<ProcessDesignFaqs />);
        const group = within(await screen.findByTestId("process-design-faq"));
        expect(group.getByRole("heading", { name: "data sale/b2" })).toBeInTheDocument();
        expect(group.getByRole("link", { name: "The process design" })).toHaveAttribute("href", "/processes/designer/view?slug=data%20sale%2Fb2");
    });

    it("stands under the section's title, with the line that says where the answers come from", async () => {
        m.read = present([ROWS[0]]);
        render(<ProcessDesignFaqs />);
        await screen.findByTestId("process-design-faq");
        expect(screen.getByRole("heading", { name: "Questions about a trade." })).toBeInTheDocument();
        expect(screen.getByText(/in its designer.s words\. They are read from the registry as this page opens\./)).toBeInTheDocument();
        expect(document.getElementById("process-designs")).not.toBeNull();
    });

    it("leaves out a design whose document has not been read, beside one whose document has", async () => {
        m.read = present([ROWS[3], ROWS[0]]);
        render(<ProcessDesignFaqs />);
        const groups = await screen.findAllByTestId("process-design-faq");
        expect(groups).toHaveLength(1);
        expect(within(groups[0]).getByRole("heading", { name: "Escrowed delivery" })).toBeInTheDocument();
    });

    it("a group appears when its design's document arrives, and the groups follow the list read last", async () => {
        m.read = present([ROWS[0], ROWS[3]]);
        const { rerender } = render(<ProcessDesignFaqs />);
        expect(screen.getAllByTestId("process-design-faq")).toHaveLength(1);
        // The design still being read is now read, and the earlier one is gone from the list.
        m.read = present([loaded("loading-d4", { name: "Late arrival", faq: [{ question: "Who pays?", answer: "The buyer." }] })]);
        rerender(<ProcessDesignFaqs />);
        expect(within(screen.getByTestId("process-design-faq")).getByRole("heading", { name: "Late arrival" })).toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: "Escrowed delivery" })).toBeNull();
    });
});
