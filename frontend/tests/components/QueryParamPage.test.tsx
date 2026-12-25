/**
 * QueryParamPage — the one shell for a page whose record rides in a query
 * parameter (a process id, a seller wallet, a design's slug). A missing or
 * malformed parameter names no subject: the subject's view never mounts on a
 * value of the wrong shape, and the page says in one line what it shows and
 * that its address names none, with no default subject standing in
 * (docs/OPEN_WORLD.md § 1 "No fallbacks"; the `/orders` pattern).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROCESS, SELLER } from "../support/parties";
import { render, screen } from "@testing-library/react";


const mocks = vi.hoisted(() => ({ params: new URLSearchParams(), suspended: false }));

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/", () => {
    // A read that never settles keeps the page on its Suspense fallback, the
    // HTML the static export writes.
    if (mocks.suspended) throw new Promise<never>(() => {});
    return mocks.params;
}));
vi.mock("@/app/(app)/orders/_components/OrderTimelineView", () => ({
    OrderTimelineView: ({ processId }: { processId: string }) => <div data-testid="record">{processId}</div>,
}));
vi.mock("@/app/(app)/s/view/_components/MemberDetailView", () => ({
    MemberDetailView: ({ sellerAddress }: { sellerAddress: string }) => <div data-testid="record">{sellerAddress}</div>,
}));
vi.mock("@/app/(app)/s/checkout/_components/CheckoutView", () => ({
    CheckoutView: ({ sellerAddress }: { sellerAddress: string }) => <div data-testid="record">{sellerAddress}</div>,
}));
vi.mock("@/app/(app)/audit/_components/ProcessFinancialsView", () => ({
    ProcessFinancialsView: ({ processId }: { processId: string }) => <div data-testid="record">{processId}</div>,
}));
vi.mock("@/app/(app)/audit/_components/ProcessClauseEvidence", () => ({ ProcessClauseEvidence: () => null }));
vi.mock("@/app/(app)/audit/_components/HashVerifier", () => ({ HashVerifier: () => null }));
vi.mock("@/components/runtime/RecoursePanel", () => ({ RecoursePanel: () => null }));
vi.mock("@/components/runtime/AgreementPinErasure", () => ({ AgreementPinErasure: () => null }));
vi.mock("@/hooks/useProcessOrders", () => ({ useProcessOrders: () => ({ status: "present", value: [] }) }));
vi.mock("@/hooks/useProcessAgreements", () => ({ useProcessAgreements: () => new Map() }));
vi.mock("@/app/(tools)/processes/designer/view/ViewProcessDesignClient", () => ({
    ViewProcessDesignClient: ({ slug }: { slug: string }) => <div data-testid="record">{slug}</div>,
}));
vi.mock("@/app/(tools)/processes/designer/edit/EditProcessDesignClient", () => ({
    EditProcessDesignClient: ({ slug }: { slug: string }) => <div data-testid="record">{slug}</div>,
}));

import OrderPage from "@/app/(app)/orders/view/page";
import SellerPage from "@/app/(app)/s/view/page";
import CheckoutPage from "@/app/(app)/s/checkout/page";
import AuditPage from "@/app/(app)/audit/view/page";
import ViewProcessDesignPage from "@/app/(tools)/processes/designer/view/page";
import EditProcessDesignPage from "@/app/(tools)/processes/designer/edit/page";
import { processAuditHref } from "@/lib/data/explorer";

const PAGES = [
    { name: "orders/view", title: "Order status", Page: OrderPage, param: "process", valid: PROCESS, malformed: ["0x1234", "not-a-process", SELLER] },
    { name: "audit/view", title: "Process audit", Page: AuditPage, param: "process", valid: PROCESS, malformed: ["0x1234", "not-a-process", SELLER] },
    { name: "s/view", title: "Member catalog", Page: SellerPage, param: "seller", valid: SELLER, malformed: ["0x1234", "alice", PROCESS] },
    { name: "s/checkout", title: "Checkout", Page: CheckoutPage, param: "seller", valid: SELLER, malformed: ["0x1234", "alice", PROCESS] },
    { name: "designer/view", title: "Process design", Page: ViewProcessDesignPage, param: "slug", valid: "courier-leg", malformed: [] },
    { name: "designer/edit", title: "Edit process design", Page: EditProcessDesignPage, param: "slug", valid: "courier-leg", malformed: [] },
] as const;

describe("query-parameter pages through QueryParamPage", () => {
    beforeEach(() => {
        mocks.params = new URLSearchParams();
        mocks.suspended = false;
    });

    /** The one line a visit that names no subject reads: what the page shows, and the parameter that names it. */
    const expectNoneNamed = (param: string) => {
        const line = screen.getByTestId("query-param-none").textContent ?? "";
        expect(line).toMatch(/^This page shows .+, and its address names none: add \?/);
        expect(line).toContain(`?${param}=`);
        expect(line).not.toMatch(/not found|error|failed/i);
    };

    it.each(PAGES)("$name says in one line what it shows and that its address names none, for a missing parameter", ({ Page, param }) => {
        render(<Page />);
        expect(screen.queryByTestId("record")).toBeNull();
        expectNoneNamed(param);
    });

    /** The words of each top heading the page shows. */
    const topHeadings = () => screen.queryAllByRole("heading", { level: 1 }).map((h) => h.textContent?.trim());

    it.each(PAGES)("$name has its own title, $title, as its one top heading for a missing parameter", ({ Page, title }) => {
        render(<Page />);
        expect(topHeadings()).toEqual([title]);
    });

    it.each(PAGES.flatMap((p) => p.malformed.slice(0, 1).map((value) => ({ ...p, value }))))(
        "$name has its own title as its one top heading for the malformed $param $value",
        ({ Page, param, title, value }) => {
            mocks.params = new URLSearchParams({ [param]: value });
            render(<Page />);
            expect(topHeadings()).toEqual([title]);
        },
    );

    it.each(PAGES)("$name has its own title, $title, as its one top heading above the loading line", ({ Page, title }) => {
        mocks.suspended = true;
        render(<Page />);
        expect(screen.getByTestId("query-param-loading").textContent).toBe("Loading…");
        expect(topHeadings()).toEqual([title]);
    });

    // The views are stand-ins with no heading, but for the audit page's, which
    // is its own and carries the page's heading itself.
    it.each(PAGES)("$name leaves the top heading to the record's view for a well-formed parameter", ({ name, Page, param, valid }) => {
        mocks.params = new URLSearchParams({ [param]: valid });
        render(<Page />);
        expect(screen.getByTestId("record")).toBeInTheDocument();
        expect(topHeadings()).toEqual(name === "audit/view" ? ["Process audit"] : []);
    });

    it.each(PAGES.flatMap((p) => p.malformed.map((value) => ({ ...p, value }))))(
        "$name mounts no view for the malformed $param $value, and says its address names none",
        ({ Page, param, value }) => {
            mocks.params = new URLSearchParams({ [param]: value });
            render(<Page />);
            expect(screen.queryByTestId("record")).toBeNull();
            expectNoneNamed(param);
        },
    );

    it.each(PAGES)("$name mounts the record's view for a well-formed parameter", ({ Page, param, valid }) => {
        mocks.params = new URLSearchParams({ [param]: valid });
        render(<Page />);
        expect(screen.getByTestId("record").textContent).toBe(valid);
        expect(screen.queryByTestId("query-param-none")).toBeNull();
    });

    // The join from the explorer's link to the page it opens: the href the
    // explorer builds for a process is parsed as a browser parses it, and the
    // audit page must find that process in it. A parameter renamed on either
    // side alone leaves the page saying its address names none.
    it("audit/view mounts the process the explorer's own link names", () => {
        const href = new URL(processAuditHref(PROCESS), "https://site.example");
        expect(href.pathname).toBe("/audit/view");
        mocks.params = href.searchParams;
        render(<AuditPage />);
        expect(screen.getByTestId("record").textContent).toBe(PROCESS);
        expect(screen.queryByTestId("query-param-none")).toBeNull();
    });
});
