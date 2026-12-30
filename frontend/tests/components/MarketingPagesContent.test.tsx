/**
 * What each marketing page must show: its heading, the links that carry its
 * reader on, and the parts it derives (the doors, the indexes, the amounts).
 *
 * The parts that read the network stand in as markers here; each has its own
 * tests. `MarketingPagesLinks.test.tsx` holds that every link leads somewhere.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ComponentType } from "react";
import { calculateBonds, KERNEL_EQUILIBRIUM } from "@figaro-protocol/sdk";
import { PAPER_GROUPS, tagIndex } from "@/app/(marketing)/_lib/paperGroups";
import { REPOSITORY, REPOSITORY_URL, repositoryBlob, repositoryTree } from "@/lib/shared/repository";

vi.mock("@/components/registries/RegistryCountLink", () => ({
    RegistryCountLink: ({ family }: { family: string }) => <span data-testid="registry-count">{family}</span>,
}));
vi.mock("@/components/registries/RegistryExplorer", () => ({ RegistryExplorer: () => <div data-testid="registry-explorer" /> }));
vi.mock("@/components/process-designs/DesignAgreements", () => ({ DesignAgreements: () => <div data-testid="design-agreements" /> }));
vi.mock("@/components/process-designs/ProcessDesignFaqs", () => ({ ProcessDesignFaqs: () => <div data-testid="process-design-faqs" /> }));
vi.mock("@/app/(marketing)/(participate)/communities/_components/ProcessDesignsShowcase", () => ({
    ProcessDesignsShowcase: () => <div data-testid="process-designs-showcase" />,
}));

const REPO = path.resolve(process.cwd(), "..");
const PUBLIC = path.resolve(process.cwd(), "public");

type Loader = () => Promise<{ default: ComponentType }>;

async function show(load: Loader) {
    const { default: Page } = await load();
    return render(<Page />);
}

/** The first link of that name, and where it leads. */
const hrefOf = (name: string | RegExp) => screen.getAllByRole("link", { name })[0].getAttribute("href");
/** Every link under `root`, as `[its words, where it leads]`. */
const linksIn = (root: HTMLElement) => within(root).getAllByRole("link").map((a) => [a.textContent?.replace(/\s*→$/, "").trim(), a.getAttribute("href")]);
/** The breadcrumb's entries: a link's target beside its label, the page itself by its label alone. */
const trail = () => [...screen.getByRole("navigation", { name: "Breadcrumb" }).querySelectorAll("a, [aria-current]")]
    .map((entry) => (entry.tagName === "A" ? [entry.textContent, entry.getAttribute("href")] : [entry.textContent]));

/** Each page's heading, and the links its reader is carried on by. */
const PAGES: [string, Loader, string, [string | RegExp, string][]][] = [
    ["/participate", () => import("@/app/(marketing)/(participate)/participate/page"), "Participate", [
        ["What each party locks and gets back, amount by amount", "/agents/worked-example"],
        [/^Before your first trade/, "/faq"],
        [/^Communities/, "/communities"],
        ["How a buyer and several sellers find each other and agree a price", "/trade"],
    ]],
    ["/research", () => import("@/app/(marketing)/(research)/research/page"), "Research", [
        ["Figaro as a Cryptoeconomic System", "/papers/figaro-as-a-cryptoeconomic-system"],
        ["Coordination Substrates: Firm, Court, and Bond", "/papers/coordination-substrates"],
        ["Self-Authenticating Data Sales", "/papers/self-authenticating-data-sales"],
        ["Bookkeeping as Protocol Byproduct", "/papers/self-closing-ledger-periods"],
    ]],
    ["/core", () => import("@/app/(marketing)/(research)/core/page"), "Figaro Core: where a stranger's word is made good before the work", [
        [/Read the spec/, "/docs/protocol/contracts/"],
        ["Mechanism", "/kernel"],
        ["Asymmetric Bonding and Buyer Dominance", "/papers/asymmetric-bonding"],
        [REPOSITORY, REPOSITORY_URL],
        ["builder documentation", "/docs/protocol/contracts/"],
    ]],
    ["/kernel", () => import("@/app/(marketing)/(research)/kernel/page"), "How strangers keep their word.", [
        ["Clauses", "/clauses"],
        ["Data", "/data"],
        ["the worked example", "/agents/worked-example"],
        ["Asymmetric Bonding and Buyer Dominance", "/papers/asymmetric-bonding"],
        ["Processes", "/processes"],
        ["the Core's page", "/core"],
    ]],
    ["/clauses", () => import("@/app/(marketing)/(build)/clauses/page"), "A contract clause, made verifiable.", [
        ["attestations", "/attestations"],
        ["what the stake does, and what withdrawing it leaves behind", "/registries#stake"],
        ["manual", "/docs/protocol/clauses/"],
        [/Register a clause/, "/clauses/register"],
    ]],
    ["/composition", () => import("@/app/(marketing)/(build)/composition/page"), "What composes with Figaro.", [
        ["clauses", "/clauses"],
        ["process designs", "/processes"],
        ["builder documentation", "/docs/protocol/composition/"],
    ]],
    ["/processes", () => import("@/app/(marketing)/(build)/processes/page"), "A process, designed once, run by anyone.", [
        [/Open the designer/, "/processes/designer"],
        ["manual", "/docs/protocol/clauses/"],
        ["what that protects, and what the stake does", "/registries#stake"],
        ["what a trade costs", "/faq#compatibility"],
    ]],
    ["/registries", () => import("@/app/(marketing)/(build)/registries/page"), "Registry explorer.", [
        ["Discover", "/discover"],
        ["Join", "/members"],
    ]],
    ["/agents", () => import("@/app/(marketing)/(participate)/agents/page"), "Figaro: agents trade, publish, and operate on the same terms as people", [
        [/Run an agent/, repositoryTree("ecosystem-agents")],
        ["The prompts", repositoryTree("ecosystem-agents")],
        ["The SDK", repositoryBlob("sdk/README.md")],
        ["Evidence", "/data"],
        ["Machine-readable index", "/llms.txt"],
        ["Members", "/members"],
        ["@figaro-protocol/sdk", "https://www.npmjs.com/package/@figaro-protocol/sdk"],
        ["API reference", "/sdk-api/index.html"],
        ["Security", "/security"],
    ]],
    ["/communities", () => import("@/app/(marketing)/(participate)/communities/page"), "What you can trade.", [
        ["the agreements of a process", "/communities/agreements"],
    ]],
    ["/data/yours", () => import("@/app/(marketing)/(participate)/data/yours/page"), "Your data. Your terms.", [
        ["the two traces", "/data"],
        ["clauses", "/clauses"],
        ["process designs", "/processes"],
    ]],
    ["/members", () => import("@/app/(marketing)/(participate)/members/page"), "Sell: publish a profile.", [
        ["Trade", "/trade"],
        ["Agents", "/agents"],
        ["the amounts, worked through", "/agents/worked-example"],
        ["what the stake does, and what withdrawing it leaves behind", "/registries#stake"],
        ["member directory", "/discover"],
        ["Manage your membership", "/members/manage"],
    ]],
    ["/trade", () => import("@/app/(marketing)/(participate)/trade/page"), "Strangers working together.", [
        ["Markets Without a Venue", "/papers/markets-without-a-venue"],
        ["every published process", "/communities"],
        ["the FAQ", "/faq#compatibility"],
        ["Discover", "/discover"],
        ["Join", "/members"],
    ]],
    ["/about", () => import("@/app/(marketing)/(reference)/about/page"), "Who is behind Figaro.", [
        ["GitHub", REPOSITORY_URL],
        ["Security", "/security"],
        ["Core", "/core"],
        ["Registries", "/registries"],
    ]],
    ["/attestations", () => import("@/app/(marketing)/(research)/attestations/page"), "The evidence a trade leaves, signed as the work goes.", [
        ["clause", "/clauses"],
        ["the FAQ", "/faq#layers"],
    ]],
    ["/dao", () => import("@/app/(marketing)/(research)/dao/page"), "The DAO is a shared wallet. It spends, and it governs nothing.", [
        ["order fee", "/faq#compatibility"],
    ]],
    ["/data", () => import("@/app/(marketing)/(research)/data/page"), "Figaro: the data every trade leaves", [
        [/Open the data explorer/, "/data/explore"],
        ["Evidence", "/attestations"],
        ["Audit a trade", "/audit"],
        ["Registries", "/registries"],
        ["Your data", "/data/yours"],
        ["Agents", "/agents"],
    ]],
    ["/invariants", () => import("@/app/(marketing)/(research)/invariants/page"), "Invariants.", [
        ["builder documentation", "/docs/verification/invariants/"],
        ["Mechanism", "/kernel"],
        ["Security", "/security"],
        ["Agents", "/agents"],
        ["Data", "/data"],
        ["Composition", "/composition"],
    ]],
    ["/security", () => import("@/app/(marketing)/(research)/security/page"), "Security.", [
        ["FAQ", "/faq"],
        ["builder documentation", "/docs/verification/security/"],
        ["What Formal Verification Transfers to a Bonded Contract", "/papers/verified-resolution-kernel"],
        ["GitHub private vulnerability reporting", `${REPOSITORY_URL}/security/advisories/new`],
        ["SECURITY.md", repositoryBlob("SECURITY.md")],
    ]],
];

describe.each(PAGES)("the %s page", (_route, load, heading, links) => {
    it("is headed by its own words", async () => {
        await show(load);
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(heading);
        expect(screen.getByRole("heading", { level: 1 }).textContent?.trim()).toBe(heading);
    });

    it.each(links)("links %s to %s", async (name, href) => {
        await show(load);
        expect(hrefOf(name)).toBe(href);
    });
});

describe("the home page", () => {
    const load = () => import("@/app/(marketing)/page");

    it("opens on the motto and closes on it", async () => {
        const { container } = await show(load);
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("My word is my bond");
        expect([...container.querySelectorAll("p")].at(-1)?.textContent).toBe("My word is my bond.");
    });

    it("offers the three doors, each its own reader's, in this order", async () => {
        await show(load);
        expect(linksIn(screen.getByTestId("home-doors"))).toEqual([["Participate", "/participate"], ["Build", "/terms"], ["Research", "/research"]]);
    });

    it("names the bond in one sentence and sends the reader to the page that holds the amounts", async () => {
        await show(load);
        expect(hrefOf("See one process worked through, amount by amount")).toBe("/agents/worked-example");
    });

    it("says three things do the middle's work, and that two Nash equilibria secure a trade: one with each seller, one among the sellers", async () => {
        const { container } = await show(load);
        expect(container).toHaveTextContent("Three things do the work someone in the middle does today, and none does it alone");
        expect(container).toHaveTextContent("Two Nash equilibria, one between the buyer and each seller and one among the sellers");
        expect(container).not.toHaveTextContent(/the (Nash )?equilibrium\b/i);
    });

    it("links each protocol a process composes with to its own site, in a new tab that cannot reach back, under the project's own mark", async () => {
        await show(load);
        const marks = within(screen.getByTestId("built-with")).getAllByRole("link").filter((a) => a.getAttribute("target") === "_blank");
        expect(marks.map((a) => a.textContent)).toEqual(["IPFS", "Uniswap", "XMTP", "Disperse", "Kleros", "Succinct"]);
        for (const a of marks) {
            const img = a.querySelector("img") as HTMLImageElement;
            expect(a.getAttribute("href")).toMatch(/^https:\/\//);
            expect(a).toHaveAttribute("rel", "noopener noreferrer");
            expect(a.getAttribute("title")?.length).toBeGreaterThan(20);
            expect(img).toHaveAttribute("alt", a.textContent);
            expect(existsSync(path.join(PUBLIC, img.getAttribute("src") as string)), img.getAttribute("src") as string).toBe(true);
        }
        expect(hrefOf("other protocols and with legal norms")).toBe("/composition");
    });

    it("says why it is safe, and links who stands behind it, the proof, the mechanism and the checks", async () => {
        await show(load);
        expect(hrefOf("who stands behind Figaro")).toBe("/about");
        expect(hrefOf("Asymmetric Bonding and Buyer Dominance")).toBe("/papers/asymmetric-bonding");
        expect(hrefOf("told step by step")).toBe("/kernel");
        expect(hrefOf("Security")).toBe("/security");
        expect(screen.getByText("The Core has no admin, no pause and no upgrade. This website is one interface among any number.")).toBeInTheDocument();
    });
});

describe("the landings' subject cards", () => {
    /** Each card's button, by the heading of the card it closes. */
    const cards = () => screen.getAllByRole("heading", { level: 2 })
        .map((h) => h.parentElement as HTMLElement)
        .filter((card) => within(card).queryAllByRole("link").length > 0)
        .map((card) => within(card).getAllByRole("link").at(-1) as HTMLElement)
        .map((a) => [a.textContent?.replace(/\s*→$/, "").trim(), a.getAttribute("href")]);

    it("/participate: buy, sell, through an agent", async () => {
        await show(() => import("@/app/(marketing)/(participate)/participate/page"));
        expect(cards().slice(0, 3)).toEqual([["Discover", "/discover"], ["Sell: publish a profile", "/members"], ["Agents", "/agents"]]);
    });

    it("/research: the working groups, the mechanism, the invariants, security, the evidence, the index by industry", async () => {
        await show(() => import("@/app/(marketing)/(research)/research/page"));
        expect(cards().slice(0, 6)).toEqual([
            ["Working Groups", "/working-groups"],
            ["Mechanism", "/kernel"],
            ["Invariants", "/invariants"],
            ["Security", "/security"],
            ["Evidence", "/data"],
            ["By industry", "/working-groups#index"],
        ]);
    });

    it("/core: the contract catalog, the nine invariants, security; and its hero lists the same three subjects", async () => {
        await show(() => import("@/app/(marketing)/(research)/core/page"));
        expect(cards().slice(0, 3)).toEqual([
            ["The contract catalog", "/docs/protocol/contracts/"],
            ["The nine invariants", "/invariants"],
            ["Security", "/security"],
        ]);
        const bullets = screen.getAllByRole("listitem").map((li) => li.textContent);
        const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
        expect(bullets).toHaveLength(3);
        expect(headings.slice(0, 3)).toEqual(bullets);
    });
});

describe.each([
    ["/faq", () => import("@/app/(marketing)/(participate)/faq/page"), 14],
    ["/terms/faq", () => import("@/app/(marketing)/(build)/terms/faq/page"), 7],
] as [string, Loader, number][])("the %s page's questions", (_route, load, count) => {
    it("each stand once in the index and once as a section, under the same words, in the same order", async () => {
        const { container } = await show(load);
        const index = within(screen.getByTestId("faq-jump-index")).getAllByRole("link").map((a) => [a.getAttribute("href")?.slice(1), a.querySelector("span")?.textContent]);
        expect(index).toHaveLength(count);
        const sections = [...container.querySelectorAll("section[id], div[id]")]
            .filter((s) => index.some(([id]) => id === s.id))
            .map((s) => [s.id, s.querySelector("h2")?.textContent]);
        expect(sections).toEqual(index);
    });
});

describe("the /faq page", () => {
    const load = () => import("@/app/(marketing)/(participate)/faq/page");

    it("sends each answer on to the page that owns its subject", async () => {
        await show(load);
        expect(hrefOf("the amounts, worked through")).toBe("/agents/worked-example");
        expect(hrefOf("Mechanism")).toBe("/kernel");
        expect(hrefOf("One process, amount by amount")).toBe("/agents/worked-example");
        expect(hrefOf("On-Chain Evidence, Off-Chain Adjudication")).toBe("/papers/on-chain-evidence");
        expect(hrefOf("SDK README")).toBe(repositoryBlob("sdk/README.md"));
        expect(hrefOf("verify any trade yourself")).toBe("/audit");
        expect(hrefOf("the refusals")).toBe("/kernel#refusals");
        expect(hrefOf("your data, and what erasing it reaches")).toBe("/data/yours#erasure");
        expect(hrefOf("Evidence")).toBe("/data");
    });

    it("names a script and files the repository holds", async () => {
        await show(load);
        expect(screen.getByText("scripts/verify-signed-agreement.mjs")).toBeInTheDocument();
        for (const file of ["scripts/verify-signed-agreement.mjs", "sdk/README.md", "SECURITY.md"]) {
            expect(existsSync(path.join(REPO, file)), file).toBe(true);
        }
    });

    it("states the order fee's three shares, which make the whole fee", async () => {
        const { container } = await show(load);
        const shares = /(\d+)% of it to the designer of the process design the order runs on, (\d+)% to the DAO and (\d+)% to the founder/.exec(container.textContent ?? "");
        expect(shares?.slice(1).map(Number)).toEqual([60, 30, 10]);
        expect(container).toHaveTextContent("a third of the gas the order takes on the direct path");
    });

    it("ends with the published process designs' own questions", async () => {
        const { container } = await show(load);
        expect(container.lastElementChild).toBe(screen.getByTestId("process-design-faqs"));
    });
});

describe("the /terms/faq page", () => {
    it("stands under Build, and sends each answer on", async () => {
        await show(() => import("@/app/(marketing)/(build)/terms/faq/page"));
        expect(trail()).toEqual([["Build", "/terms"], ["Designers' questions"]]);
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Designers' questions.");
        expect(hrefOf("Registries")).toBe("/registries#stake");
        expect(hrefOf("the worked example")).toBe("/agents/worked-example");
        expect(hrefOf("Register a clause")).toBe("/clauses/register");
        expect(hrefOf("the manual's sharp edges")).toBe("/docs/protocol/sharp-edges/");
        expect(hrefOf("Composition")).toBe("/composition");
        expect(hrefOf("the manual on designing a composition")).toBe("/docs/building/design-a-composition/");
    });
});

describe("the /agents/worked-example page", () => {
    const load = () => import("@/app/(marketing)/(participate)/agents/worked-example/page");

    it("stands under Participate", async () => {
        await show(load);
        expect(trail()).toEqual([["Participate", "/participate"], ["One process, amount by amount"]]);
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One process, amount by amount.");
    });

    it("states the one order's payment and the buyer's bond as the SDK computes it", async () => {
        const { container } = await show(load);
        const { buyerBond } = calculateBonds(100n, 100n);
        expect(buyerBond).toBe(200n);
        expect(container).toHaveTextContent("a payment of 100 in the token of the process");
        expect(container).toHaveTextContent(`leaves its own ${buyerBond} locked, where closing would have cost it 100`);
    });

    it("draws the order in both of its states, then the three sellers with their payments in commit order", async () => {
        const { container } = await show(load);
        const states = [...screen.getByTestId("worked-example-two-states").children].map((f) => f.querySelector(":scope > figcaption")?.textContent);
        expect(states).toEqual(["Everyone delivers.", "Someone stalls."]);
        expect(container).toHaveTextContent("with payments of 100, 50 and 30");
        expect(within(screen.getByTestId("worked-example-three-sellers")).getByText("Three sellers, one closing.")).toBeInTheDocument();
    });

    it("says no bond is forfeited, and that no clock releases one", async () => {
        const { container } = await show(load);
        expect(container).toHaveTextContent("Every bond is refunded when the buyer closes, and none is ever forfeited to anyone.");
        expect(container).toHaveTextContent("No clock releases a bond.");
    });
});

describe("the /kernel page", () => {
    const load = () => import("@/app/(marketing)/(research)/kernel/page");

    it("states each outcome in the SDK's own words", async () => {
        await show(load);
        const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell").map((c) => c.textContent));
        expect(rows).toEqual([
            ["honor the trade", KERNEL_EQUILIBRIUM.example.outcomes_plain.honor],
            ["walk away", KERNEL_EQUILIBRIUM.example.outcomes_plain.walk_away],
        ]);
        expect(rows[0][1]).not.toBe(rows[1][1]);
    });

    it("names both mechanisms, each with its own Nash equilibrium, and carries the place other pages link to", async () => {
        const { container } = await show(load);
        expect(screen.getByRole("heading", { name: "Two mechanisms, two Nash equilibria." })).toBeInTheDocument();
        expect(screen.getByText("Between the buyer and each seller.")).toBeInTheDocument();
        expect(screen.getByText("Among the sellers.")).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "Three refusals." })).toHaveAttribute("id", "refusals");
        expect(container).not.toHaveTextContent(/the (Nash )?equilibrium\b/i);
        expect(screen.getByRole("img", { name: /The three states of one order/ })).toBeInTheDocument();
    });
});

describe("the /working-groups page", () => {
    const load = () => import("@/app/(marketing)/(research)/working-groups/page");

    it("has one article per discipline, each under its name and its own id, with its papers", async () => {
        const { container } = await show(load);
        const articles = [...container.querySelectorAll("article")];
        expect(articles.map((a) => [a.id, a.querySelector("h3")?.textContent])).toEqual(PAPER_GROUPS.map((g) => [g.slug, g.name]));
        expect(PAPER_GROUPS).toHaveLength(8);
        for (const group of PAPER_GROUPS) {
            const article = within(container.querySelector(`article[id="${group.slug}"]`) as HTMLElement);
            for (const paper of group.papers) {
                expect(article.getByRole("link", { name: paper.title })).toHaveAttribute("href", paper.href);
            }
        }
    });

    it("shows a discipline's venue only where it has one", async () => {
        const { container } = await show(load);
        for (const group of PAPER_GROUPS) {
            const article = within(container.querySelector(`article[id="${group.slug}"]`) as HTMLElement);
            const venue = group.venue ? article.getByRole("link", { name: group.venue.label }).getAttribute("href") : article.queryByText(/^Venue:/);
            expect(venue).toBe(group.venue ? group.venue.href : null);
        }
    });

    it("indexes the industries the papers name, each with its page and its count of papers", async () => {
        await show(load);
        const aside = screen.getByRole("heading", { name: "By industry." }).parentElement as HTMLElement;
        const listed = within(aside).getAllByRole("listitem").map((li) => [li.querySelector("a")?.textContent, li.querySelector("a")?.getAttribute("href"), li.querySelector("span")?.textContent]);
        const industries = tagIndex("for");
        expect(industries.length).toBeGreaterThan(0);
        expect(listed).toEqual(industries.map((t) => [t.label, `/working-groups/for/${t.slug}`, ` · ${t.papers.length}`]));
    });

    it("says how a group publishes: a pull request against the repository", async () => {
        await show(load);
        expect(hrefOf("the papers index in the repository")).toBe(REPOSITORY_URL);
    });
});

describe.each([
    ["for", () => import("@/app/(marketing)/(research)/working-groups/for/[tag]/page"), "By industry", "industry"],
    ["on", () => import("@/app/(marketing)/(research)/working-groups/on/[tag]/page"), "By keyword", "keyword"],
] as const)("the /working-groups/%s/[tag] pages", (kind, load, indexLabel, noun) => {
    const entries = tagIndex(kind);
    const entry = entries.find((t) => t.papers.length > 1) ?? entries[0];

    it("are one page per entry of the index, and no other", async () => {
        const page = await load();
        expect(page.dynamicParams).toBe(false);
        expect(page.generateStaticParams()).toEqual(entries.map((t) => ({ tag: t.slug })));
        expect(new Set(entries.map((t) => t.slug)).size).toBe(entries.length);
    });

    it("are titled and described by the entry's label", async () => {
        const page = await load();
        const metadata = await page.generateMetadata({ params: Promise.resolve({ tag: entry.slug }) });
        expect(metadata.title).toBe(`${entry.label} — Working Groups — Figaro`);
        expect(metadata.description).toContain(`The papers that treat ${entry.label}`);
    });

    it("list the entry's papers under its label, counted, with the way back to the index", async () => {
        const page = await load();
        render(await page.default({ params: Promise.resolve({ tag: entry.slug }) }));
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(entry.label);
        expect(trail()).toEqual([["Working groups", "/working-groups"], [indexLabel, "/working-groups#index"], [entry.label]]);
        expect(screen.getByText(new RegExp(`^${entry.papers.length} papers? carry this ${noun}\\.`))).toBeInTheDocument();
        for (const paper of entry.papers) {
            expect(screen.getAllByRole("link", { name: paper.title })[0]).toHaveAttribute("href", paper.href);
        }
        expect(hrefOf("The whole index")).toBe("/working-groups#index");
    });

    it("render nothing for a tag the index does not hold", async () => {
        const page = await load();
        const { container } = render(await page.default({ params: Promise.resolve({ tag: "no-such-tag" }) }));
        expect(container).toBeEmptyDOMElement();
    });
});

describe("the pages that read the network", () => {
    it.each([
        ["/clauses", () => import("@/app/(marketing)/(build)/clauses/page"), "clauses"],
        ["/processes", () => import("@/app/(marketing)/(build)/processes/page"), "process-designs"],
        ["/members", () => import("@/app/(marketing)/(participate)/members/page"), "members"],
    ] as [string, Loader, string][])("%s shows the live count of its own registry family", async (_route, load, family) => {
        await show(load);
        expect(screen.getAllByTestId("registry-count").map((c) => c.textContent)).toEqual([family]);
    });

    it("/registries mounts the explorer, and carries the place other pages link to for the stake", async () => {
        const { container } = await show(() => import("@/app/(marketing)/(build)/registries/page"));
        expect(screen.getByTestId("registry-explorer")).toBeInTheDocument();
        expect(container.querySelector('[id="stake"]')).toHaveTextContent("The stake behind each registration.");
        expect(screen.getByRole("img", { name: /./ })).toBeInTheDocument();
    });

    it("/communities mounts the showcase between its heading and the line about agreements", async () => {
        const { container } = await show(() => import("@/app/(marketing)/(participate)/communities/page"));
        const order = [screen.getByRole("heading", { level: 1 }), screen.getByTestId("process-designs-showcase"), screen.getByTestId("communities-agreements-link")];
        expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(container).toHaveTextContent("read from the registry as this page opens");
    });

    it("/communities/agreements stands under What you can trade, and mounts the agreements", async () => {
        await show(() => import("@/app/(marketing)/(participate)/communities/agreements/page"));
        expect(trail()).toEqual([["Participate", "/participate"], ["What you can trade", "/communities"], ["The agreements of a process"]]);
        expect(screen.getByTestId("design-agreements")).toBeInTheDocument();
    });
});

describe("the parts other pages link to, and the parts that are counted", () => {
    it("/data/yours stands under Participate, draws the agreement as a tree, and carries the place for erasure", async () => {
        const { container } = await show(() => import("@/app/(marketing)/(participate)/data/yours/page"));
        expect(trail()).toEqual([["Participate", "/participate"], ["Your data"]]);
        expect(screen.getByRole("img", { name: /One agreement, drawn as a diagram/ })).toBeInTheDocument();
        expect(container.querySelector('[id="erasure"]')).toHaveTextContent("Erasure, honestly.");
    });

    it("/processes carries the place for the order fee, and states the designer's share", async () => {
        const { container } = await show(() => import("@/app/(marketing)/(build)/processes/page"));
        expect(container.querySelector('[id="order-fee"]')).toHaveTextContent("60% of the fee goes to the designer of record");
    });

    it("/security carries its three places, in order", async () => {
        const { container } = await show(() => import("@/app/(marketing)/(research)/security/page"));
        expect([...container.querySelectorAll("[id]")].map((e) => e.id).filter((id) => ["audit", "delivery", "verification"].includes(id))).toEqual(["audit", "delivery", "verification"]);
        expect(hrefOf("FAQ")).toBe("/faq");
        expect(screen.getAllByRole("link", { name: "FAQ" })[1]).toHaveAttribute("href", "/faq#signing");
    });

    it("/about carries the place that says what to check, with three things to check", async () => {
        const { container } = await show(() => import("@/app/(marketing)/(reference)/about/page"));
        const section = container.querySelector('[id="what-to-check"]') as HTMLElement;
        expect(within(section).getAllByRole("listitem")).toHaveLength(3);
    });

    it("/invariants lists nine, the nine its description names, in that order", async () => {
        const page = await import("@/app/(marketing)/(research)/invariants/page");
        render(<page.default />);
        const names = within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.querySelector("strong")?.textContent?.replace(/\.$/, ""));
        expect(names).toHaveLength(9);
        const described = /violate — (.*) — each with/.exec(page.metadata.description as string)?.[1].split(", ");
        expect(names.map((n) => n?.toLowerCase())).toEqual(described?.map((n) => n.toLowerCase()));
    });

    it("/members offers to register and to order under its heading, and lists the steps of joining in order", async () => {
        await show(() => import("@/app/(marketing)/(participate)/members/page"));
        const hero = screen.getByRole("heading", { level: 1 }).parentElement as HTMLElement;
        expect(linksIn(hero)).toEqual([["Register", "/members/identity"], ["Order", "/discover"]]);
        const steps = within(screen.getByRole("table")).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent);
        expect(steps).toEqual(["Identity", "Catalog", "Process designs", "Buyer", "Agents", "Endpoints", "Review"]);
        expect(screen.getByTestId("cta-register")).toHaveAttribute("href", "/members/identity");
    });

    it("/agents draws the operator, the wallet and the asset, and its run-an-agent folder is in the repository", async () => {
        await show(() => import("@/app/(marketing)/(participate)/agents/page"));
        expect(screen.getByRole("list", { name: /The triad/ })).toBeInTheDocument();
        expect(existsSync(path.join(REPO, "ecosystem-agents"))).toBe(true);
        expect(existsSync(path.join(PUBLIC, "llms.txt"))).toBe(true);
    });

    it("/dao says what the wallet can do before what it cannot", async () => {
        await show(() => import("@/app/(marketing)/(research)/dao/page"));
        expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["What it can do", "What it cannot do"]);
        expect(screen.getByText(/The DAO governs its own wallet and nothing else\./)).toBeInTheDocument();
    });
});
