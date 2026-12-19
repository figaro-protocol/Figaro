/**
 * The designer's two composition surfaces over the list of keys' own logs.
 *
 * The join under test: the list of keys' `Registered` and `DepositWithdrawn`
 * logs → the real `useAllRegisteredClauses` (the SDK's parse, the withdraw
 * fold, the lowercased key) → the real `AgreementDrawer` and the real
 * `AssemblyTermsPanel`. The reader is not doubled: the only stand-in is the
 * node's log read, which answers with encoded logs.
 *
 * What differs on a network differs here: one clause's stake was withdrawn
 * after it was registered, and one key is listed under the agreement kind
 * only.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { AGREEMENT_KIND, CLAUSE_KIND, KEY_REGISTRY_ABI, type Hex } from "@figaro-protocol/sdk";

const net = vi.hoisted(() => ({
    /** The list of keys' logs, by event name; null makes the node's read fail. */
    logs: new Map<string, unknown[]>() as Map<string, unknown[]> | null,
}));

vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    cachedGetContractEvents: async (_chainId: unknown, opts: { eventName: string }) => {
        if (net.logs === null) throw new Error("the node did not answer");
        return net.logs.get(opts.eventName) ?? [];
    },
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getKeyRegistry: () => "0x00000000000000000000000000000000000a9e01",
}));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: { chain: { id: 31337 } } }));
vi.mock("@/lib/registries/useAgreementRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useAgreementRegistry")>()),
    usePublishedAgreements: () => ({ read: { status: "present", value: [] }, refetch: async () => undefined }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true, errors: [] }) }));

import { AgreementDrawer } from "@/app/(tools)/processes/designer/_components/AgreementDrawer";
import { AssemblyTermsPanel } from "@/app/(tools)/processes/designer/_components/AssemblyTermsPanel";
import { createSyntheticRootOrder, startSyntheticSession } from "@/lib/designer/syntheticProcess";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

const DESIGNER = ANVIL_ACCOUNTS[3] as Hex;

function emit(eventName: "Registered" | "DepositWithdrawn", kind: Hex, key: Hex, blockNumber: bigint) {
    const args = { kind, key, registeredBy: DESIGNER };
    const topics = encodeEventTopics({ abi: KEY_REGISTRY_ABI, eventName, args } as Parameters<typeof encodeEventTopics>[0]);
    const data = eventName === "Registered"
        ? encodeAbiParameters([{ type: "string" }], [`ipfs://spec-of-${key.slice(2, 10)}`])
        : encodeAbiParameters([{ type: "uint256" }], [1n]);
    const logs = net.logs!;
    logs.set(eventName, [...(logs.get(eventName) ?? []), { blockNumber, logIndex: 0, topics, data, eventName, args, transactionHash: `0x${"7a".repeat(32)}` }]);
}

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
        net.logs = new Map();
        emit("Registered", CLAUSE_KIND, keyOf("figaro-commerce"), 10n);
        emit("Registered", CLAUSE_KIND, keyOf("figaro-schedule"), 11n);
        emit("Registered", CLAUSE_KIND, keyOf("figaro-applicable-law"), 12n);
        // The same list holds this key under the agreement kind only.
        emit("Registered", AGREEMENT_KIND, keyOf("figaro-acceptance-criteria"), 13n);
        // The schedule clause's designer took its stake back.
        emit("DepositWithdrawn", CLAUSE_KIND, keyOf("figaro-schedule"), 20n);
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
        render(<AssemblyTermsPanel values={{}} onToggleClause={() => {}} onSetClauseField={() => {}} />);
        await waitFor(() => expect(screen.getByTestId(`assembly-terms-clause-${keyOf("figaro-applicable-law")}`)).toBeTruthy());
        expect(screen.queryByTestId(`assembly-terms-clause-${keyOf("figaro-commerce")}`)).toBeNull();
    });

    it("a failed read of the list offers no clause on either surface", async () => {
        net.logs = null;
        renderDrawer();
        render(<AssemblyTermsPanel values={{}} onToggleClause={() => {}} onSetClauseField={() => {}} />);
        await new Promise((r) => setTimeout(r, 50));
        expect(document.querySelector('[data-testid^="drawer-registry-clause-"]')).toBeNull();
        expect(document.querySelector('[data-testid^="assembly-terms-clause-"]')).toBeNull();
    });
});
