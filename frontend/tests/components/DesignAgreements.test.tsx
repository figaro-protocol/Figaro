/**
 * `/communities/agreements?hash=` renders one registered process design's
 * agreements as terms, with no wallet: no wagmi module is mocked or mounted.
 *
 * Stood in for: the query string, the list of keys' answer for one key
 * (`readRegisteredDesign`), the list of registrations a slug is matched in,
 * and the clause specs' load state. The clause-spec cache (primed from
 * `clauses/`), the projection, `matchDesignSlug` and the component are real.
 *
 * Well-formed: the two answers on closing, each agreement and clause title,
 * who fills each field, the designer's value, and the forum a clause names,
 * found by the article its spec declares. Malformed or failed: a failed
 * list read and a failed clause read each say the network could not be read;
 * a registered design whose document could not be read is never called
 * unregistered; a slug two keys share shows no design. Optional: the
 * designer's own questions and the withdrawn stake show only when present.
 */
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import { hydrateAuthored, keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";

const GEOCODER = "https://geocoder.invalid/search";
const KEY = `0x${"ab".repeat(32)}` as const;
const TWIN = `0x${"ab".repeat(8)}${"cd".repeat(24)}` as const;
const SLUG = `asm-${"ab".repeat(8)}`;

const m = vi.hoisted(() => ({
    query: "",
    design: { status: "pending" } as { status: string; value?: unknown },
    rows: { status: "pending" } as { status: string; value?: unknown[] },
    specs: { loaded: true, failed: false, readFailed: false, version: 1 },
}));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(m.query) }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => m.specs }));
vi.mock("@/lib/registries/useProcessRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessRegistry")>()),
    usePublishedAssemblies: () => ({ read: m.rows, refetch: () => undefined }),
}));
vi.mock("@/lib/checkout/registeredDesign", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/registeredDesign")>()),
    readRegisteredDesign: async () => m.design,
}));

import { DesignAgreements } from "@/components/assemblies/DesignAgreements";

let hydrated: HydratedProcessDesign;
let withForum: HydratedProcessDesign;
const registered = (h: HydratedProcessDesign | null, stakeWithdrawn = false) => ({
    status: "present",
    value: { processDesignHash: KEY, registeredBy: `0x${"11".repeat(20)}`, stakeWithdrawn, hydrated: h },
});

describe("DesignAgreements", () => {
    beforeAll(async () => {
        await primeClauseSpecs(["figaro-geolocation", "figaro-dimweight", "figaro-cold-chain", "figaro-applicable-law"]);
        hydrated = hydrateAuthored({
            agreements: [
                { id: "agreement-0", clauses: { [keyOf("figaro-geolocation")]: { geocoder: GEOCODER } } },
                { id: "agreement-1", follows: ["agreement-0"], clauses: { [keyOf("figaro-dimweight")]: {}, [keyOf("figaro-cold-chain")]: {} } },
            ],
        }, { compose: false });
        withForum = hydrateAuthored({
            processClauses: { [keyOf("figaro-applicable-law")]: {} },
            agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-geolocation")]: { geocoder: GEOCODER } } }],
        }, { compose: false });
    });
    afterEach(() => {
        cleanup();
        m.query = "";
        m.design = { status: "pending" };
        m.rows = { status: "pending" };
        m.specs = { loaded: true, failed: false, readFailed: false, version: 1 };
    });

    it("answers both questions on closing at the top, each of the four statements in its own words", () => {
        m.query = `hash=${KEY}`;
        render(<DesignAgreements />);
        expect(screen.getByTestId("design-close-buyer")).toHaveTextContent(/Only the buyer can close the process/);
        expect(screen.getByTestId("design-close-buyer")).toHaveTextContent(/every commitment of the process/);
        expect(screen.getByTestId("design-close-all")).toHaveTextContent(/every seller is paid and every bond is refunded/);
        expect(screen.getByTestId("design-no-clock")).toHaveTextContent(/every bond stays locked, the buyer.s own included/);
        expect(screen.getByTestId("design-no-clock")).toHaveTextContent(/No clock runs out and releases a bond/);
        expect(screen.getByTestId("design-close-all")).toHaveTextContent(/the smart contract reads no report before it pays/);
        expect(screen.getByTestId("design-no-clock")).toHaveTextContent(/the buyer.s is twice its payment, and each seller.s twice the running total through its order/);
        expect(screen.getByTestId("design-forum")).toHaveTextContent(/forum can still rule on the parties while the process stays open/);
        expect(screen.getByRole("link", { name: "More on a buyer who never closes" })).toHaveAttribute("href", "/agents/worked-example");
    });

    it("well-formed: every agreement and clause title, who fills each field, the designer's value", async () => {
        m.query = `hash=${KEY}`;
        m.design = registered(hydrated);
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getAllByTestId("design-agreement")).toHaveLength(2));
        expect(screen.getAllByTestId("design-clause-title")).toHaveLength(3);
        expect(screen.getByText(/It follows agreement 1\./)).toBeInTheDocument();
        expect(screen.getByText(new RegExp(`Set by the designer, the same in every order: ${GEOCODER}`))).toBeInTheDocument();
        expect(screen.getAllByText(/From the profile of the seller who binds this process design/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Computed at checkout/).length).toBeGreaterThan(0);
        expect(screen.queryByTestId("design-incomplete")).toBeNull();
        expect(screen.queryByTestId("design-withdrawn")).toBeNull();
        expect(screen.queryByText(/connect (a|your) wallet/i)).toBeNull();
    });

    it("the forum: a clause whose spec declares the dispute-resolution article is named; with none, the page says none is named", async () => {
        m.query = `hash=${KEY}`;
        m.design = registered(withForum);
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getByTestId("design-forum-named")).toHaveTextContent("Applicable law and forum"));
        expect(screen.queryByTestId("design-forum-none")).toBeNull();
        cleanup();
        m.design = registered(hydrated);
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getByTestId("design-forum-none")).toBeInTheDocument());
        expect(screen.queryByTestId("design-forum-named")).toBeNull();
    });

    it("failed: a failed clause read names no forum, and never says none is named", async () => {
        m.query = `hash=${KEY}`;
        m.design = registered(withForum);
        m.specs = { loaded: false, failed: true, readFailed: true, version: 0 };
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getByTestId("design-unread")).toBeInTheDocument());
        expect(screen.queryByTestId("design-forum-named")).toBeNull();
        expect(screen.queryByTestId("design-forum-none")).toBeNull();
    });

    it("optional: the designer's questions and a withdrawn stake show only when present", async () => {
        m.query = `hash=${KEY}`;
        const withFaq = { ...hydrated, assembly: { ...hydrated.assembly, faq: [{ question: "Who carries it?", answer: "The second seller." }] } };
        m.design = registered(withFaq, true);
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getByText("The designer's answers.")).toBeInTheDocument());
        expect(screen.getByText("Who carries it?")).toBeInTheDocument();
        expect(screen.getByTestId("design-withdrawn")).toBeInTheDocument();
    });

    it("failed: a failed list read says the network could not be read, and shows no terms", async () => {
        m.query = `hash=${KEY}`;
        m.design = { status: "failed" };
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getByTestId("design-unread")).toHaveTextContent("The network could not be read"));
        expect(screen.queryByTestId("design-agreement")).toBeNull();
        expect(screen.queryByTestId("design-none")).toBeNull();
    });

    it("failed: a registered design whose document could not be read is never called unregistered", async () => {
        m.query = `hash=${KEY}`;
        m.design = registered(null);
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getByTestId("design-doc-unread")).toHaveTextContent("A process design is registered under this key"));
        expect(screen.queryByTestId("design-none")).toBeNull();
        expect(screen.queryByTestId("design-agreement")).toBeNull();
    });

    it("failed: a failed clause read shows no terms", async () => {
        m.query = `hash=${KEY}`;
        m.design = registered(hydrated);
        m.specs = { loaded: false, failed: true, readFailed: true, version: 0 };
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getByTestId("design-unread")).toBeInTheDocument());
        expect(screen.queryByTestId("design-clause-title")).toBeNull();
    });

    it("absent: a key the list holds nothing under says so", async () => {
        m.query = `hash=${KEY}`;
        m.design = { status: "absent" };
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getByTestId("design-none")).toHaveTextContent("No process design is registered under this key"));
    });

    it("a slug resolves to its one key, and a slug two keys share shows no design", async () => {
        m.query = `slug=${SLUG}`;
        m.design = registered(hydrated);
        m.rows = { status: "present", value: [{ slug: SLUG, processDesignHash: KEY }] };
        render(<DesignAgreements />);
        await waitFor(() => expect(screen.getAllByTestId("design-agreement")).toHaveLength(2));
        cleanup();
        m.rows = { status: "present", value: [{ slug: SLUG, processDesignHash: KEY }, { slug: SLUG, processDesignHash: TWIN }] };
        render(<DesignAgreements />);
        expect(screen.getByTestId("design-slug-many")).toBeInTheDocument();
        expect(screen.queryByTestId("design-agreement")).toBeNull();
    });

    it("an address that names no design says so, and reads nothing", () => {
        m.query = "hash=0x12";
        render(<DesignAgreements />);
        expect(screen.getByTestId("query-param-none")).toBeInTheDocument();
        expect(screen.queryByTestId("design-close-buyer")).toBeNull();
    });
});
