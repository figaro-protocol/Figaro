/**
 * Every page of `app/(app)` and `app/(tools)` is held to "the wallet signs; it
 * is never a login" (docs/FRONTEND.md § "Wallet-provider scope per route") by
 * a named case, or says why it has none.
 *
 * The routes are read from the directory tree at test time, never from a
 * kept list: a page added under either group fails here until it is placed.
 * Each route is one of:
 *
 * - `case`: a test renders the page's view with no wallet connected and its
 *   network read answering with content, and asserts the content shows and no
 *   prompt to connect stands in for it. The entry names the file and the
 *   case's title, and this test checks the file declares a case of that
 *   title: an `it(…)` or `test(…)` read by parsing the file
 *   (`tests/support/testTitles.ts`), never the words anywhere in it. It also
 *   checks the file imports the route's page, or a module of the app's own
 *   that the page imports, so the case renders what that route renders.
 * - `subject`: the page's subject is the connected wallet itself (an edit of
 *   its own registration); with no wallet it has no subject to read.
 * - `input`: the page reads the network only for what the visitor types or
 *   picks; before that it has nothing of the network's to show.
 * - `finding`: the page withholds content it read until a wallet connects.
 *   The failing case is held out of the tree; the entry says where the page
 *   does it.
 * - `open`: no case renders it here yet; the entry says why.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pageRouteSegments, routeOf } from "../lib/__fixtures__/sourceTree";
import { testCaseTitles } from "../support/testTitles";

const ROOT = path.resolve(process.cwd());

type Coverage =
    | { kind: "case"; file: string; title: string }
    | { kind: "subject" | "input" | "finding" | "open"; why: string };

const NO_WALLET: Record<string, Coverage> = {
    "/audit": { kind: "input", why: "the hash verifier computes the hash of what the visitor pastes in the browser, with no read; its search mode runs over the connected wallet's own orders (useWalletOrders), so with no wallet it searches none; a process's audit opens walletless at /audit/view" },
    "/audit/view": { kind: "case", file: "tests/components/AppPagesReadStates.test.tsx", title: "no wallet, the read present: its content shows" },
    "/contracts": { kind: "case", file: "tests/components/ContractsPageReadStates.test.tsx", title: "the /contracts page, with no wallet connected > says the row's state" },
    "/data/explore": { kind: "case", file: "tests/lib/graphCorpusBatchAttestations.test.tsx", title: "the page's corpus line and attestation layer show the count" },
    "/discover": { kind: "case", file: "tests/components/MemberDiscovery.test.tsx", title: "no wallet, read present: the registry's members show" },
    "/endpoints": { kind: "case", file: "tests/components/EndpointsRoute.test.tsx", title: "a visitor with no wallet and no registration reaches the form from a page outside the member pages, enters an endpoint, reloads, and the page reads through it" },
    "/evidence-display": { kind: "case", file: "tests/components/AppPagesReadStates.test.tsx", title: "no wallet, the read present: its content shows" },
    "/members/agents": { kind: "input", why: "a form of the visitor's own endpoints, filled into the anonymous draft; it reads nothing from the network" },
    "/members/processes": { kind: "case", file: "tests/components/MemberPagesReadStates.test.tsx", title: "no wallet, read present: %s lists the registry's assemblies" },
    "/members/buyer": { kind: "case", file: "tests/components/MemberPagesReadStates.test.tsx", title: "no wallet, read present: %s lists the registry's assemblies" },
    "/members/catalog": { kind: "case", file: "tests/components/OnboardingCatalogNoWallet.test.tsx", title: "no wallet, read present: the item fields the bound assembly's clause asks for show, and no prompt to connect stands in for them" },
    "/members/edit/agents": { kind: "subject", why: "edits the connected wallet's own registration; its profile reads walletless at /s/view?seller=" },
    "/members/edit/processes": { kind: "subject", why: "edits the connected wallet's own registration; its profile reads walletless at /s/view?seller=" },
    "/members/edit/buyer": { kind: "subject", why: "edits the connected wallet's own registration; its profile reads walletless at /s/view?seller=" },
    "/members/edit/catalog": { kind: "subject", why: "edits the connected wallet's own registration; its catalog reads walletless at /s/view?seller=" },
    "/members/edit/identity": { kind: "subject", why: "edits the connected wallet's own registration; its profile reads walletless at /s/view?seller=" },
    "/members/endpoints": { kind: "input", why: "this browser's own endpoints, never pinned or published; it reads nothing from the network" },
    "/members/identity": { kind: "input", why: "a form filled into the anonymous draft; it reads a token's symbol only for an address the visitor enters" },
    "/members/manage": { kind: "subject", why: "the connected wallet's own registration; with no wallet the page sends the visitor to the wizard (components/members/MemberLanding.tsx)" },
    "/members/review": { kind: "case", file: "tests/components/OnboardingReviewNoWallet.test.tsx", title: "no wallet, read present: the draft's name and item and the registration stake show" },
    "/orders": { kind: "case", file: "tests/components/OrdersListFailedRead.test.tsx", title: "no wallet, read present: the named wallet's orders show" },
    "/orders/view": { kind: "case", file: "tests/components/OrderTimelineResolvedBothPaths.test.tsx", title: "no wallet, read present: a visitor with no wallet reads the order" },
    "/rewards": { kind: "case", file: "tests/components/RewardsViewNoWallet.test.tsx", title: "no wallet, read present: each period's minted figure, total count and phase show" },
    "/s/checkout": { kind: "case", file: "tests/components/CheckoutViewRefusedRow.test.tsx", title: "no wallet, read present: the cart, each order's seller and payment and the totals show" },
    "/s/view": { kind: "case", file: "tests/components/MemberDetailViewCartFigures.test.tsx", title: "no wallet, read present: the seller's name and catalog show" },
    "/sign": { kind: "case", file: "tests/components/SignPageFlow.test.tsx", title: "no wallet, read present: the linked order's token, payment and terms check show" },
    "/processes/designer": { kind: "case", file: "tests/components/RegistryListStateNoWallet.test.tsx", title: "%s, a named address: its rows show, read-only, and no hint to connect stands in for them" },
    "/processes/designer/edit": { kind: "case", file: "tests/components/DesignerCanvasReload.test.tsx", title: "/processes/designer/edit — no wallet, read present: the saved draft opens with its name and orders, and no prompt to connect stands in for them" },
    "/processes/designer/new": { kind: "case", file: "tests/components/DesignerCanvasReload.test.tsx", title: "/processes/designer/new — no wallet, read present: the canvas, its editorial inputs and Save show, and no prompt to connect stands in for them" },
    "/processes/designer/view": { kind: "case", file: "tests/components/ViewAssemblyClientFailedRead.test.tsx", title: "no wallet, read present: the published assembly's name shows" },
    "/clauses/register": { kind: "case", file: "tests/components/RegistryListStateNoWallet.test.tsx", title: "%s, a named address: its rows show, read-only, and no hint to connect stands in for them" },
};

/** A source file's module name under the `@/` alias, without its extension. */
const moduleOf = (rel: string): string => `@/${rel.replace(/\.tsx?$/, "")}`;

/** The modules a source file imports, each named under the `@/` alias. */
function importsOf(rel: string): string[] {
    const src = readFileSync(path.join(ROOT, rel), "utf8");
    return [...src.matchAll(/from\s+["']([^"']+)["']/g)].map(([, spec]) =>
        spec.startsWith(".") ? moduleOf(path.normalize(path.join(path.dirname(rel), spec))) : spec.replace(/\.tsx?$/, ""));
}

/** Every page route of the two wallet groups, read from the tree. */
const walletRoutes = (): string[] => pageRouteSegments(path.join(ROOT, "app"), ["(app)", "(tools)"]).map(routeOf).sort();

describe("every wallet-tier page is held to 'the wallet is never a login', or says why not", () => {
    it("each route of app/(app) and app/(tools) has exactly one entry", () => {
        expect(Object.keys(NO_WALLET).sort()).toEqual(walletRoutes());
    });

    it.each(Object.entries(NO_WALLET).filter(([, c]) => c.kind === "case"))("%s — its named case exists", (_route, c) => {
        const { file, title } = c as { file: string; title: string };
        const titles = testCaseTitles(path.join(ROOT, file));
        expect(titles.some((t) => t.includes(title)), `${file} declares a case whose title holds "${title}"`).toBe(true);
    });

    it.each(Object.entries(NO_WALLET).filter(([, c]) => c.kind === "case"))("%s — its case file imports the route's page or the view the page renders", (route, c) => {
        const { file } = c as { file: string };
        const page = ["(app)", "(tools)"].map((g) => path.join("app", g, route, "page.tsx")).find((p) => existsSync(path.join(ROOT, p)));
        expect(page, `${route} has a page file`).toBeDefined();
        // The page itself, and the modules of the app's own it imports: its
        // view, never a shared primitive or a library module.
        const ownViews = new Set([moduleOf(page!), ...importsOf(page!)].filter((m) =>
            m.startsWith("@/app/") || (m.startsWith("@/components/") && !/^@\/components\/(ui|shared)\//.test(m))));
        const imported = importsOf(file);
        expect([...ownViews].filter((m) => imported.includes(m)), `${file} imports none of ${[...ownViews].join(", ")}`).not.toEqual([]);
    });
});
