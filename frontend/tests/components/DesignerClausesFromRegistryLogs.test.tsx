/**
 * The designer's two composition surfaces over the list of keys' own logs.
 *
 * The join under test: the list of keys' `Registered` and `WithdrawalRequested`
 * logs → the real `useAllRegisteredClauses` (the SDK's parse, the withdraw
 * fold, the lowercased key) → the real `AgreementDrawer` and the real
 * `ProcessDesignClausesPanel`. The reader is not doubled: the only stand-in is the
 * node's log read, which answers with encoded logs.
 *
 * What differs on a network differs here: one clause's stake was withdrawn
 * after it was registered, and one key is listed under the agreement kind
 * only.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import { CLIENT } from "../support/parties";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AGREEMENT_KIND, CLAUSE_KIND, type Hex } from "@figaro-protocol/sdk";

vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/registryNet")).logReads(),
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).registryContracts(await importOriginal<typeof import("@/lib/registries/contracts")>()));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
vi.mock("@/lib/registries/useAgreementRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useAgreementRegistry")>()),
    usePublishedAgreements: () => ({ read: { status: "present", value: [] }, refetch: async () => undefined }),
}));

import { AgreementDrawer } from "@/app/(tools)/processes/designer/_components/AgreementDrawer";
import { ProcessDesignClausesPanel } from "@/app/(tools)/processes/designer/_components/ProcessDesignClausesPanel";
import { createSyntheticRootOrder, startSyntheticSession } from "@/lib/designer/syntheticProcess";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { clearNet, keyRegistered, keyWithdrawn, net } from "../support/registryNet";

/** The list of keys registers `key` under `kind`, at a made-up URI. */
const registered = (kind: Hex, key: Hex, blockNumber: bigint) => keyRegistered(kind, key, `ipfs://spec-of-${key.slice(2, 10)}`, blockNumber);

function renderDrawer() {
    const order = createSyntheticRootOrder(startSyntheticSession()).order;
    render(<AgreementDrawer embedded order={order} onClose={() => {}} />);
    fireEvent.click(screen.getByTestId("drawer-tab-registry"));
}

describe("the designer's surfaces offer what the list of keys holds under the clause kind", () => {
    beforeAll(async () => {
        await primeClauseSpecs(["figaro-commerce", "figaro-schedule", "figaro-applicable-law", "figaro-acceptance-criteria"]);
    });

    beforeEach(() => {
        cleanup();
        clearNet();
        registered(CLAUSE_KIND, keyOf("figaro-commerce"), 10n);
        registered(CLAUSE_KIND, keyOf("figaro-schedule"), 11n);
        registered(CLAUSE_KIND, keyOf("figaro-applicable-law"), 12n);
        // The same list holds this key under the agreement kind only.
        registered(AGREEMENT_KIND, keyOf("figaro-acceptance-criteria"), 13n);
        // The schedule clause's designer took its stake back.
        keyWithdrawn(CLAUSE_KIND, keyOf("figaro-schedule"), 20n);
    });

    it("the drawer offers a clause the list holds live", async () => {
        renderDrawer();
        await waitFor(() => expect(screen.getByTestId(`drawer-registry-clause-${keyOf("figaro-commerce")}`)).toBeTruthy());
    });

    it("the drawer offers no clause whose stake was withdrawn, and none listed under another kind", async () => {
        renderDrawer();
        await waitFor(() => expect(screen.getByTestId(`drawer-registry-clause-${keyOf("figaro-commerce")}`)).toBeTruthy());
        expect(screen.queryByTestId(`drawer-registry-clause-${keyOf("figaro-schedule")}`)).toBeNull();
        expect(screen.queryByTestId(`drawer-registry-clause-${keyOf("figaro-acceptance-criteria")}`)).toBeNull();
    });

    it("the terms panel offers the clause of process-design scope the list holds, and none of agreement scope", async () => {
        render(<ProcessDesignClausesPanel values={{}} onToggleClause={() => {}} onSetClauseField={() => {}} />);
        await waitFor(() => expect(screen.getByTestId(`process-design-clauses-clause-${keyOf("figaro-applicable-law")}`)).toBeTruthy());
        expect(screen.queryByTestId(`process-design-clauses-clause-${keyOf("figaro-commerce")}`)).toBeNull();
    });

    it("a failed read of the list offers no clause on either surface", async () => {
        net.logsFail = true;
        renderDrawer();
        render(<ProcessDesignClausesPanel values={{}} onToggleClause={() => {}} onSetClauseField={() => {}} />);
        await new Promise((r) => setTimeout(r, 50));
        expect(document.querySelector('[data-testid^="drawer-registry-clause-"]')).toBeNull();
        expect(document.querySelector('[data-testid^="process-design-clauses-clause-"]')).toBeNull();
    });
});
