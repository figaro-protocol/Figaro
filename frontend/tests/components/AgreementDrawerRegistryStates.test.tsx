/**
 * The designer drawer's two registry reads and its one write.
 *
 * Each list (the registered agreements, the registered clauses) says one thing
 * per state of its read: a read that failed, a read in flight, a read that
 * answered with nothing. Registering an agreement on its own that does not
 * happen says why in the site's failure colour, and the button stands again.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const reads = vi.hoisted(() => ({
    agreements: { status: "present", value: [] } as unknown,
    clauses: { status: "present", value: [] } as unknown,
    refetch: vi.fn(async () => undefined),
}));

vi.mock("@/lib/registries/useAgreementRegistry", async () =>
    (await import("../support/designerRegistriesMock")).listedAgreementsMock(() => ({ read: reads.agreements, refetch: reads.refetch })));
vi.mock("@/lib/registries/useClauseRegistry", () => ({ useAllRegisteredClauses: () => ({ read: reads.clauses }) }));

import { AgreementDrawer } from "@/app/(tools)/processes/designer/_components/AgreementDrawer";
import { createSyntheticRootOrder, startSyntheticSession } from "@/lib/designer/syntheticProcess";

const COMPOSED = { [`0x${"c1".repeat(32)}`]: {} };

function renderDrawer(tab: "agreements" | "registry", onRegisterAgreement?: () => Promise<`0x${string}`>) {
    const order = createSyntheticRootOrder(startSyntheticSession()).order;
    render(<AgreementDrawer embedded order={order} onClose={() => {}} selectedClauseValues={COMPOSED} onRegisterAgreement={onRegisterAgreement} />);
    fireEvent.click(screen.getByTestId(`drawer-tab-${tab}`));
}

beforeEach(() => {
    reads.agreements = { status: "present", value: [] };
    reads.clauses = { status: "present", value: [] };
    reads.refetch.mockClear();
});

describe.each([
    ["agreements", "drawer-agreements", "agreements", "the registered agreements", "No agreements registered on the network this site is reading."],
    ["registry", "drawer-registry", "clauses", "the registered clauses", "No clauses registered on the network this site is reading."],
] as const)("AgreementDrawer — the %s tab says one thing per state of its read", (tab, testId, which, what, emptyLine) => {
    const others = (state: string) => ["read-failed", "loading", "empty", "list"].filter((s) => s !== state).map((s) => `${testId}-${s}`);

    it("a read that failed: the line that says the network could not be read, and no list", () => {
        reads[which] = { status: "failed" };
        renderDrawer(tab);
        expect(screen.getByTestId(`${testId}-read-failed`).textContent).toContain(what);
        for (const id of others("read-failed")) expect(screen.queryByTestId(id)).toBeNull();
    });

    it("a read in flight: the reading line alone", () => {
        reads[which] = { status: "pending" };
        renderDrawer(tab);
        expect(screen.getByTestId(`${testId}-loading`).textContent).toBe("Reading the registry…");
        for (const id of others("loading")) expect(screen.queryByTestId(id)).toBeNull();
    });

    it("a read that answered with nothing: the line that says none is registered", () => {
        renderDrawer(tab);
        expect(screen.getByTestId(`${testId}-empty`).textContent).toBe(emptyLine);
        for (const id of others("empty")) expect(screen.queryByTestId(id)).toBeNull();
    });

    it("a network with no registry named: no line and no list", () => {
        reads[which] = { status: "absent" };
        renderDrawer(tab);
        for (const id of others("none")) expect(screen.queryByTestId(id)).toBeNull();
    });
});

describe("AgreementDrawer — registering an agreement on its own", () => {
    it("a registration that does not happen: its reason in the failure colour, and the button stands again", async () => {
        renderDrawer("agreements", async () => { throw new Error("The pin was refused."); });
        fireEvent.click(screen.getByTestId("drawer-register-agreement"));
        const line = await screen.findByTestId("drawer-register-agreement-error");
        expect(line.textContent).toBe("The pin was refused.");
        expect(line.getAttribute("role")).toBe("alert");
        expect(line.className.split(" ")).toContain("text-error-fg");
        await waitFor(() => expect(screen.getByTestId("drawer-register-agreement")).not.toBeDisabled());
        expect(screen.getByTestId("drawer-register-agreement").textContent).toBe("Register this agreement on its own");
        expect(reads.refetch).not.toHaveBeenCalled();
    });

    it("a refusal that carries no message: the line says the agreement was not registered", async () => {
        renderDrawer("agreements", async () => { throw { code: 4001 }; });
        fireEvent.click(screen.getByTestId("drawer-register-agreement"));
        expect((await screen.findByTestId("drawer-register-agreement-error")).textContent).toBe("The agreement was not registered.");
    });

    it("a registration that happens: the registered agreements are read again, and no failure line", async () => {
        renderDrawer("agreements", async () => `0x${"a1".repeat(32)}`);
        fireEvent.click(screen.getByTestId("drawer-register-agreement"));
        await waitFor(() => expect(reads.refetch).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.getByTestId("drawer-register-agreement")).not.toBeDisabled());
        expect(screen.queryByTestId("drawer-register-agreement-error")).toBeNull();
    });
});
