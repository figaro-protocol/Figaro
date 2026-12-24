/**
 * The FAQ page's section of each published process design's own questions
 * (`components/assemblies/AssemblyFaqs.tsx`), in each state of its reads.
 *
 * The section shows only what the registry and the pinned documents gave: a
 * design with questions is a group under its name with a link to the design;
 * a design with none, or whose document did not verify, is absent; with no
 * group at all the section is absent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { AssemblyFaqs } from "@/components/assemblies/AssemblyFaqs";

type Read = { status: "pending" } | { status: "failed"; error: string } | { status: "present"; value: { slug: string; contentURI: string; processDesignHash: string }[] };

const m = vi.hoisted(() => ({ read: { status: "pending" } as unknown, fetchAssembly: vi.fn() }));

vi.mock("@/lib/registries/useProcessRegistry", () => ({
    useAllPublishedAssemblies: () => ({ read: m.read }),
    fetchAssembly: m.fetchAssembly,
}));

const ROWS = [
    { slug: "escrow-a1", contentURI: "ipfs://escrow", processDesignHash: "0x01" },
    { slug: "data sale/b2", contentURI: "ipfs://data", processDesignHash: "0x02" },
    { slug: "silent-c3", contentURI: "ipfs://silent", processDesignHash: "0x03" },
    { slug: "tampered-d4", contentURI: "ipfs://tampered", processDesignHash: "0x04" },
];

const DOCUMENTS: Record<string, unknown> = {
    "ipfs://escrow": { name: "Escrowed delivery", faq: [{ question: "When is the courier paid?", answer: "When the buyer resolves." }] },
    "ipfs://data": { faq: [{ question: "Who holds the file?", answer: "The seller, until disclosed." }, { question: "Can it be resold?", answer: "By its holder." }] },
    "ipfs://silent": { name: "No questions", faq: [] },
    "ipfs://tampered": null,
};

const present = (value: typeof ROWS): Read => ({ status: "present", value });

beforeEach(() => {
    m.fetchAssembly.mockReset();
    m.fetchAssembly.mockImplementation(async (uri: string) => DOCUMENTS[uri]);
});

describe("AssemblyFaqs", () => {
    it.each([
        ["is still being read", { status: "pending" }],
        ["could not be read", { status: "failed", error: "no endpoint answered" }],
    ] as [string, Read][])("shows nothing and fetches no document while the registry %s", (_state, read) => {
        m.read = read;
        const { container } = render(<AssemblyFaqs />);
        expect(container).toBeEmptyDOMElement();
        expect(m.fetchAssembly).not.toHaveBeenCalled();
    });

    it("shows nothing for a registry with no design", async () => {
        m.read = present([]);
        const { container } = render(<AssemblyFaqs />);
        await act(async () => undefined);
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing when no design's document has a question", async () => {
        m.read = present([ROWS[2], ROWS[3]]);
        const { container } = render(<AssemblyFaqs />);
        await waitFor(() => expect(m.fetchAssembly).toHaveBeenCalledTimes(2));
        await act(async () => undefined);
        expect(container).toBeEmptyDOMElement();
    });

    it("fetches each design's document against its anchored hash", async () => {
        m.read = present(ROWS);
        render(<AssemblyFaqs />);
        await screen.findAllByTestId("assembly-faq");
        expect(m.fetchAssembly.mock.calls).toEqual(ROWS.map((r) => [r.contentURI, r.processDesignHash]));
    });

    it("shows one group per design that has questions: its name, each question with its answer, and a link to the design", async () => {
        m.read = present(ROWS);
        render(<AssemblyFaqs />);
        const groups = await screen.findAllByTestId("assembly-faq");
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
        render(<AssemblyFaqs />);
        const group = within(await screen.findByTestId("assembly-faq"));
        expect(group.getByRole("heading", { name: "data sale/b2" })).toBeInTheDocument();
        expect(group.getByRole("link", { name: "The process design" })).toHaveAttribute("href", "/processes/designer/view?slug=data%20sale%2Fb2");
    });

    it("stands under the section's title, with the line that says where the answers come from", async () => {
        m.read = present([ROWS[0]]);
        render(<AssemblyFaqs />);
        await screen.findByTestId("assembly-faq");
        expect(screen.getByRole("heading", { name: "Questions about a trade." })).toBeInTheDocument();
        expect(screen.getByText(/in its designer.s words\. They are read from the registry as this page opens\./)).toBeInTheDocument();
        expect(document.getElementById("assemblies")).not.toBeNull();
    });

    it("leaves out a design whose document does not verify, beside one that does", async () => {
        m.read = present([ROWS[3], ROWS[0]]);
        render(<AssemblyFaqs />);
        const groups = await screen.findAllByTestId("assembly-faq");
        expect(groups).toHaveLength(1);
        expect(within(groups[0]).getByRole("heading", { name: "Escrowed delivery" })).toBeInTheDocument();
    });

    it("a late answer for an earlier list of designs does not replace the groups of the list read after it", async () => {
        let answerFirst: (doc: unknown) => void = () => undefined;
        m.fetchAssembly.mockImplementation((uri: string) => uri === "ipfs://escrow"
            ? new Promise((resolve) => { answerFirst = resolve; })
            : Promise.resolve(DOCUMENTS[uri]));
        m.read = present([ROWS[0]]);
        const { rerender } = render(<AssemblyFaqs />);
        m.read = present([ROWS[1]]);
        rerender(<AssemblyFaqs />);
        expect(within(await screen.findByTestId("assembly-faq")).getByRole("heading", { name: "data sale/b2" })).toBeInTheDocument();
        await act(async () => { answerFirst(DOCUMENTS["ipfs://escrow"]); });
        expect(screen.getAllByTestId("assembly-faq")).toHaveLength(1);
        expect(screen.queryByRole("heading", { name: "Escrowed delivery" })).toBeNull();
    });
});
