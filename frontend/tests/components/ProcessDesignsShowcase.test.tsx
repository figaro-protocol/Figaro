/**
 * The communities page's showcase
 * (`app/(marketing)/(participate)/communities/_components/ProcessDesignsShowcase.tsx`):
 * every published process design and who offers it, in each state of the two
 * reads it stands on, and the one design `?slug=` names.
 *
 * What it must never do: say "nothing is published" or "no seller" for a read
 * that failed or is not finished. A count of sellers is stated only where it
 * is known: a positive count from the profiles read so far, a zero only once
 * every live member's profile is read.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ProcessDesignsShowcase } from "@/app/(marketing)/(participate)/communities/_components/ProcessDesignsShowcase";
import { deriveProcessDesignSlug } from "@/lib/shared/processDesign";
import { processDesignChoice } from "../support/processDesignChoice";

const m = vi.hoisted(() => ({
    params: new URLSearchParams(),
    choices: { status: "pending" } as unknown,
    members: { status: "pending" } as unknown,
}));

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/communities", () => m.params));
vi.mock("@/lib/registries/processDesignChoices", () => ({ useProcessDesignChoices: () => ({ read: m.choices }) }));
vi.mock("@/lib/registries/useRegisteredMembers", () => ({ useRegisteredMembers: () => ({ read: m.members }) }));
vi.mock("@/components/process-designs/ProcessDesignShapeLine", () => ({
    ProcessDesignShapeLine: ({ choice }: { choice: { slug: string } }) => <p>shape of {choice.slug}</p>,
}));

const hashOf = (byte: string) => `0x${byte.repeat(32)}` as `0x${string}`;
const ESCROW_HASH = hashOf("a1");
const DATA_HASH = hashOf("b2");
const ESCROW_SLUG = deriveProcessDesignSlug(ESCROW_HASH);
const DATA_SLUG = deriveProcessDesignSlug(DATA_HASH);

const FAQ = [{ question: "When is the courier paid?", answer: "When the buyer resolves." }];
const escrow = processDesignChoice({
    slug: ESCROW_SLUG,
    processDesignHash: ESCROW_HASH,
    name: "Escrowed delivery",
    summary: "A buyer, a seller and a courier.",
    hydratedProcessDesign: { processDesign: { description: "The courier is paid when the buyer resolves.", faq: FAQ } } as never,
});
const data = processDesignChoice({ slug: DATA_SLUG, processDesignHash: DATA_HASH, name: "Data sale" });

const ATELIER = "0x00000000000000000000000000000000000000A1" as const;
const BAKERY = "0x00000000000000000000000000000000000000B2" as const;
const member = (address: string, name: string, hashes: string[], over: Record<string, unknown> = {}) => ({
    address,
    stakeWithdrawn: false,
    profile: { name, processDesignBindings: hashes.map((processDesignHash) => ({ processDesignHash })) },
    ...over,
});

const present = (value: unknown[]) => ({ status: "present", value });
const cards = () => screen.queryAllByTestId("showcase-process-design");
const cardOf = (name: string) => within(cards().find((c) => within(c).queryByRole("link", { name })) as HTMLElement);

beforeEach(() => {
    m.params = new URLSearchParams();
    m.choices = present([escrow, data]);
    m.members = present([]);
});

describe("the showcase, every process", () => {
    it("shows nothing for a registry read that answered nothing", () => {
        m.choices = { status: "absent" };
        const { container } = render(<ProcessDesignsShowcase />);
        expect(container).toBeEmptyDOMElement();
    });

    it("says the network could not be read when the registry read failed, and not that nothing is published", () => {
        m.choices = { status: "failed", error: "no endpoint answered" };
        render(<ProcessDesignsShowcase />);
        expect(screen.getByTestId("showcase-unread")).toHaveTextContent("The network could not be read for the published processes");
        expect(screen.queryByText("Nothing is published on this network yet.")).toBeNull();
    });

    it("says it is reading while the registry read is pending", () => {
        m.choices = { status: "pending" };
        render(<ProcessDesignsShowcase />);
        expect(screen.getByText("Reading the registry…")).toBeInTheDocument();
        expect(screen.queryByText("Nothing is published on this network yet.")).toBeNull();
    });

    it("says it is reading while the only design's document is still loading", () => {
        m.choices = present([processDesignChoice({ state: "loading" })]);
        render(<ProcessDesignsShowcase />);
        expect(screen.getByText("Reading the registry…")).toBeInTheDocument();
        expect(cards()).toHaveLength(0);
    });

    it("says nothing is published only when the registry answered with no design", () => {
        m.choices = present([]);
        render(<ProcessDesignsShowcase />);
        expect(screen.getByText("Nothing is published on this network yet.")).toBeInTheDocument();
    });

    it("leaves out a design whose registration stake is withdrawn", () => {
        m.choices = present([escrow, processDesignChoice({ ...data, stakeWithdrawn: true })]);
        render(<ProcessDesignsShowcase />);
        expect(cards()).toHaveLength(1);
        expect(screen.queryByRole("link", { name: "Data sale" })).toBeNull();
    });

    it("shows a card per loaded design: its name linking to its own page, its summary, its shape and its agreements", () => {
        render(<ProcessDesignsShowcase />);
        expect(cards()).toHaveLength(2);
        const card = cardOf("Escrowed delivery");
        expect(card.getByRole("link", { name: "Escrowed delivery" })).toHaveAttribute("href", `/communities?slug=${ESCROW_SLUG}`);
        expect(card.getByText("A buyer, a seller and a courier.")).toBeInTheDocument();
        expect(card.getByText(`shape of ${ESCROW_SLUG}`)).toBeInTheDocument();
        expect(card.getByRole("link", { name: "Read the agreements" })).toHaveAttribute("href", `/communities/agreements?hash=${ESCROW_HASH}`);
    });

    it("offers the FAQ of a design that has questions, and says a design with none has none yet", () => {
        render(<ProcessDesignsShowcase />);
        expect(cardOf("Escrowed delivery").getByRole("link", { name: /FAQ/ })).toHaveAttribute("href", `/communities?slug=${ESCROW_SLUG}#faq`);
        expect(cardOf("Escrowed delivery").queryByTestId("showcase-no-faq")).toBeNull();
        expect(cardOf("Data sale").getByTestId("showcase-no-faq")).toHaveTextContent("No FAQ yet");
        expect(cardOf("Data sale").queryByRole("link", { name: /FAQ/ })).toBeNull();
    });
});

describe("the showcase, who offers each process", () => {
    it("states no count while the members are not read", () => {
        m.members = { status: "pending" };
        render(<ProcessDesignsShowcase />);
        expect(screen.queryByText(/sellers? offers? it|No seller is bound/)).toBeNull();
    });

    it("counts the sellers bound to each design, and says none is bound once every profile is read", () => {
        m.members = present([
            member(ATELIER, "Atelier", [ESCROW_HASH]),
            member(BAKERY, "Bakery", [ESCROW_HASH]),
        ]);
        render(<ProcessDesignsShowcase />);
        expect(cardOf("Escrowed delivery").getByText("2 sellers offer it.")).toBeInTheDocument();
        expect(cardOf("Data sale").getByText("No seller is bound to it yet.")).toBeInTheDocument();
    });

    it("says one seller in words, and counts a member once however many times it binds the design", () => {
        m.members = present([member(ATELIER, "Atelier", [ESCROW_HASH, ESCROW_HASH, DATA_HASH])]);
        render(<ProcessDesignsShowcase />);
        expect(cardOf("Escrowed delivery").getByText("One seller offers it.")).toBeInTheDocument();
        expect(cardOf("Data sale").getByText("One seller offers it.")).toBeInTheDocument();
    });

    it("does not say no seller while a live member's profile is unread, and still counts the profiles that are read", () => {
        m.members = present([
            member(ATELIER, "Atelier", [ESCROW_HASH]),
            member(BAKERY, "Bakery", [], { profile: null }),
        ]);
        render(<ProcessDesignsShowcase />);
        expect(cardOf("Escrowed delivery").getByText("One seller offers it.")).toBeInTheDocument();
        expect(screen.queryByText("No seller is bound to it yet.")).toBeNull();
    });

    it("leaves out a member whose stake is withdrawn, and its unread profile does not hold the zero back", () => {
        m.members = present([
            member(ATELIER, "Atelier", [ESCROW_HASH], { stakeWithdrawn: true }),
            member(BAKERY, "Bakery", [], { stakeWithdrawn: true, profile: null }),
        ]);
        render(<ProcessDesignsShowcase />);
        expect(cardOf("Escrowed delivery").getByText("No seller is bound to it yet.")).toBeInTheDocument();
    });
});

describe("the showcase at ?slug=", () => {
    beforeEach(() => {
        m.params = new URLSearchParams({ slug: ESCROW_SLUG });
    });

    it("is that design: its name, summary, description, and links to every process, its agreements and its design", () => {
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Escrowed delivery." })).toBeInTheDocument();
        expect(screen.getByText("A buyer, a seller and a courier.")).toBeInTheDocument();
        expect(screen.getByText("The courier is paid when the buyer resolves.")).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Every process" })).toHaveAttribute("href", "/communities");
        expect(screen.getByRole("link", { name: "Read the agreements" })).toHaveAttribute("href", `/communities/agreements?hash=${ESCROW_HASH}`);
        expect(screen.getByRole("link", { name: "The design, for builders" })).toHaveAttribute("href", `/processes/designer/view?slug=${ESCROW_SLUG}`);
        expect(cards()).toHaveLength(0);
        expect(screen.queryByText("Data sale")).toBeNull();
    });

    it("shows the design's own questions with their answers", () => {
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Questions about this trade." })).toBeInTheDocument();
        expect(screen.getByText("When is the courier paid?").nextElementSibling).toHaveTextContent("When the buyer resolves.");
    });

    it("shows no questions section for a design that has none", () => {
        m.params = new URLSearchParams({ slug: DATA_SLUG });
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Data sale." })).toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: "Questions about this trade." })).toBeNull();
    });

    it("lists the sellers bound to it, each linking to its page by its lower-case address, and no other design's seller", () => {
        m.members = present([
            member(ATELIER, "Atelier", [ESCROW_HASH]),
            member(BAKERY, "Bakery", [DATA_HASH]),
        ]);
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Who to order from." })).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Atelier" })).toHaveAttribute("href", `/s/view?seller=${ATELIER.toLowerCase()}`);
        expect(screen.queryByRole("link", { name: "Bakery" })).toBeNull();
    });

    it("names a seller with no name by its address", () => {
        m.members = present([member(ATELIER, "", [ESCROW_HASH])]);
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("link", { name: ATELIER })).toHaveAttribute("href", `/s/view?seller=${ATELIER.toLowerCase()}`);
    });

    it("says no seller is bound once every profile is read, and says nothing of sellers before that", () => {
        m.members = present([member(BAKERY, "Bakery", [], { profile: null })]);
        const { unmount } = render(<ProcessDesignsShowcase />);
        expect(screen.queryByText("No seller is bound to this process yet.")).toBeNull();
        unmount();
        m.members = present([member(BAKERY, "Bakery", [DATA_HASH])]);
        render(<ProcessDesignsShowcase />);
        expect(screen.getByText("No seller is bound to this process yet.")).toBeInTheDocument();
    });

    it("says it is reading, and not that nothing was read, while the registry is pending", () => {
        m.choices = { status: "pending" };
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Reading the registry…" })).toBeInTheDocument();
        expect(screen.queryByText(/No process at this address could be read/)).toBeNull();
        expect(screen.getByRole("link", { name: "Every process" })).toHaveAttribute("href", "/communities");
    });

    it("says it is reading while the named design's document is still loading", () => {
        m.choices = present([processDesignChoice({ ...escrow, state: "loading" })]);
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Reading the registry…" })).toBeInTheDocument();
    });

    it("says nothing could be read at a slug no design is registered under, with the way back", () => {
        m.params = new URLSearchParams({ slug: "process-design-0000000000000000" });
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Not read." })).toBeInTheDocument();
        expect(screen.getByText(/No process at this address could be read from the network/)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Every process" })).toHaveAttribute("href", "/communities");
    });

    it("names neither design when two share the slug", () => {
        m.choices = present([escrow, processDesignChoice({ ...data, slug: ESCROW_SLUG })]);
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Not read." })).toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: "Escrowed delivery." })).toBeNull();
        expect(screen.queryByRole("heading", { name: "Data sale." })).toBeNull();
    });

    it("does not open a design whose stake is withdrawn", () => {
        m.choices = present([processDesignChoice({ ...escrow, stakeWithdrawn: true })]);
        render(<ProcessDesignsShowcase />);
        expect(screen.getByRole("heading", { name: "Not read." })).toBeInTheDocument();
    });
});
