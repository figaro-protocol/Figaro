/**
 * The two tool pages that list one address's registrations, rendered from
 * their page files: /processes/designer (its published process designs, its
 * registered agreements and its registered clauses) and /clauses/register
 * (its registered clauses, with the reclaim). Each list reads the registry;
 * the page around it is static copy and the forms that sign.
 *
 * - failed: each list holds the one line that says the network could not be
 *   read, and no row, no loading line and no empty-state sentence;
 * - resolved empty: each list says the address has registered nothing, with
 *   no failure line and no loading line;
 * - in flight: each list shows its loading line, and nothing else of the read;
 * - no wallet, an address named by `?wallet=`: the address's rows show, and no
 *   prompt to connect stands in for them.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/mounted";
import "../support/plainLinks";
import { KEY, ROWS, lists } from "../support/designerListsPage";
import { WALLET } from "../support/parties";
import { act, render, screen } from "@testing-library/react";


type ReadCase = "failed" | "empty" | "pending" | "present";

const m = vi.hoisted(() => ({
    connected: undefined as `0x${string}` | undefined,
    readCase: "pending" as "failed" | "empty" | "pending" | "present",
    /** Whether the address's clause registration has had its stake taken back. */
    takenBack: false,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => m.connected }, {
    useWriteContract: () => ({ writeContractAsync: async () => undefined, isPending: false }),
}));

/** One registry read per list, in the case the test set; each row names the address it was read for. */
lists.read = (row, subject) => ({
    read: m.readCase === "failed" ? { status: "failed" }
        : m.readCase === "pending" ? { status: "pending" }
            : { status: "present", value: m.readCase === "empty" || !subject ? [] : [row === ROWS.clause ? { ...row(subject), stakeWithdrawn: m.takenBack } : row(subject)] },
    refetch: () => {},
});

vi.mock("@/lib/registries/useRegisterClause", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useRegisterClause")>()),
    useRegisteredClausesByWallet: (subject: string | undefined) => lists.read(ROWS.clause, subject),
}));
vi.mock("@/lib/registries/registryWrites", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/registryWrites")>()),
    useRegistryWriteVersion: () => 0,
}));

import DesignerLanding from "@/app/(tools)/processes/designer/page";
import ClauseAuthoring from "@/app/(tools)/clauses/register/page";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";

const NOTICE = /The network could not be read for the registered (clauses|agreements|process designs), so nothing is shown here\./g;
const LOADING = /Loading (the )?registered (clauses|agreements|process designs)…/g;
const EMPTY = /haven.t (registered|published) any/g;

/** Each page: its file, and each list it holds, by the row the list shows for the address. */
const PAGES = [
    ["/processes/designer", DesignerLanding, ["published-row-point-of-sale", `agreement-reclaim-row-${KEY}`, `clause-reclaim-row-${KEY}`]],
    ["/clauses/register", ClauseAuthoring, [`clause-reclaim-row-${KEY}`]],
] as const;

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

async function renderAs(c: ReadCase, Page: () => React.ReactElement) {
    m.readCase = c;
    const utils = render(<Page />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    return { ...utils, text: utils.container.textContent ?? "" };
}

describe("the tool pages that list one address's registrations", () => {
    beforeEach(() => {
        m.connected = WALLET;
        lists.named = undefined;
        m.takenBack = false;
    });

    it.each([false, true])("/processes/designer shows the registrant each clause's stake state (taken back: %s) and offers no reclaim of it, nor a link to one", async (takenBack) => {
        m.takenBack = takenBack;
        await renderAs("present", DesignerLanding);
        const section = screen.getByTestId(`clause-reclaim-row-${KEY}`).closest("section")!;
        expect(screen.getByTestId(`clause-reclaim-state-${KEY}`).textContent).toBe(takenBack ? "stake reclaimed" : "live");
        expect(screen.queryByTestId("clause-withdraw-button")).toBeNull();
        expect(section.textContent).not.toMatch(/reclaims its stake/);
        expect(section.querySelector('a[href^="/clauses/register"]')).toBeNull();
    });

    it.each(PAGES)("%s — the reads fail: each list holds the line that says so, and no row, loading line or empty sentence", async (_route, Page, rows) => {
        const { text } = await renderAs("failed", Page);
        expect(count(text, NOTICE)).toBe(rows.length);
        expect(count(text, LOADING)).toBe(0);
        expect(count(text, EMPTY)).toBe(0);
        for (const id of rows) expect(screen.queryByTestId(id)).toBeNull();
    });

    it.each(PAGES)("%s — the reads resolve empty: each list says so, with no failure line and no loading line", async (_route, Page, rows) => {
        const { text } = await renderAs("empty", Page);
        expect(count(text, EMPTY)).toBe(rows.length);
        expect(count(text, NOTICE)).toBe(0);
        expect(count(text, LOADING)).toBe(0);
    });

    it.each(PAGES)("%s — the reads are in flight: each list shows its loading line, and no row, failure line or empty sentence", async (_route, Page, rows) => {
        const { text } = await renderAs("pending", Page);
        expect(count(text, LOADING)).toBe(rows.length);
        expect(count(text, NOTICE)).toBe(0);
        expect(count(text, EMPTY)).toBe(0);
        for (const id of rows) expect(screen.queryByTestId(id)).toBeNull();
    });

    it.each(PAGES)("%s — no wallet, an address named: each list shows the address's row, and no prompt to connect stands in for it", async (_route, Page, rows) => {
        m.connected = undefined;
        lists.named = WALLET;
        const { text } = await renderAs("present", Page);
        for (const id of rows) {
            const row = screen.getByTestId(id);
            expect(row.closest("section")?.textContent ?? "").not.toMatch(CONNECT_PROMPT);
        }
        expect(count(text, NOTICE) + count(text, LOADING) + count(text, EMPTY)).toBe(0);
    });
});
