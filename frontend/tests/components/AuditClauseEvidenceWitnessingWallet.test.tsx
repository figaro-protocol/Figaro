/**
 * The audit's clause evidence reads each order's committed agreement at the
 * address the connected wallet itself keeps.
 *
 * A process of two orders: the buyer signs both, so it keeps the address of
 * both agreements; the second order's seller keeps only its own. The address
 * is the witnessing wallet's own, under its chain and address
 * (`agreementFetch.ts`), and `useProcessAgreementReads` reads it for the wallet
 * connected:
 *
 * - the buyer sees the committed clauses of both orders;
 * - the second seller sees its own order's clauses, and the list of what the
 *   evidence lacks names the first order's agreement as not loaded;
 * - a visitor with no wallet sees no committed clause, and both agreements
 *   are named as not loaded.
 *
 * Fails under the mutation that reads the agreements with no holder
 * (`fetchAgreement(hash, null, { holder: store.holder })` becomes
 * `fetchAgreement(hash)` in `hooks/useProcessAgreements.ts`): the buyer then
 * sees no committed clause.
 *
 * Stood in for: the order read, the attestation and signature reads, and the
 * IPFS read of a body (`fetchAgreement` answers the agreement for an address
 * the real pointer store holds for the holder it is given, and absent
 * otherwise). The pointer store and the agreement store are the real ones.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const BUYER = "0x00000000000000000000000000000000000000b1";
const MERCHANT = "0x00000000000000000000000000000000000000a1";
const COURIER = "0x00000000000000000000000000000000000000c1";
const ORDER_A = `0x${"0a".repeat(32)}`;
const ORDER_B = `0x${"0b".repeat(32)}`;
const PROCESS = `0x${"ab".repeat(32)}`;
const CHAIN = 31337;

const { wallet, orders, bodies } = vi.hoisted(() => ({
    wallet: { address: undefined as string | undefined },
    orders: { status: "present", value: [] as unknown[] },
    bodies: new Map<string, unknown>(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => wallet.address, chainId: 31337 }));
vi.mock("@/hooks/useProcessOrders", () => ({ useProcessOrders: () => orders }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true, errors: [] }) }));
vi.mock("@/lib/core/attestationIndexer", () => ({ getAttestationsByOrder: async () => [] }));
vi.mock("@/lib/data/audit/signatureVerdicts", () => ({ verifyOrderCommitSignatures: async () => { throw new Error("no verdict"); } }));
vi.mock("@/components/runtime/WitnessPinErasure", () => ({ WitnessPinErasure: () => null }));
vi.mock("@/lib/core/agreementFetch", async (importOriginal) => {
    const real = await importOriginal<typeof import("@/lib/core/agreementFetch")>();
    return {
        ...real,
        fetchAgreement: async (hash: string, uri: string | null | undefined, options: { holder?: { address: string; chainId: number } | null } = {}) => {
            const address = uri ?? real.witnessedAgreementUri(options.holder, hash);
            const body = address ? bodies.get(hash) : undefined;
            return body ? { status: "present", value: body } : { status: "absent" };
        },
    };
});

import { ProcessClauseEvidence } from "@/app/(app)/audit/_components/ProcessClauseEvidence";
import { saveAgreementUri } from "@/lib/core/agreementFetch";
import { buildOrderAgreement } from "@figaro-protocol/sdk";
import { loadClauseSpec, setClauseSpecFetcher, specSource } from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "../lib/primeClauseSpecs";

const clause = (clauseId: string, title: string) => pinSpec({
    clauseId,
    version: 1,
    title,
    description: "A made-up clause with one public committed value.",
    fields: [{ name: "term", type: "string", required: true }],
});
const ITEM = clause("figaro-test-item-terms", "Item terms");
const DELIVERY = clause("figaro-test-delivery-terms", "Delivery terms");

let checkoutA = "";
let checkoutB = "";

beforeAll(async () => {
    const byKey = new Map([[ITEM.clauseKey, ITEM.bytes], [DELIVERY.clauseKey, DELIVERY.bytes]]);
    setClauseSpecFetcher(async (uri: string) => byKey.get(uri.replace("mem://", "") as `0x${string}`) ?? "");
    await loadClauseSpec(ITEM.clauseKey, `mem://${ITEM.clauseKey}`);
    await loadClauseSpec(DELIVERY.clauseKey, `mem://${DELIVERY.clauseKey}`);
    const a = buildOrderAgreement(BUYER, MERCHANT, { [ITEM.clauseKey]: { term: "paperback" } }, specSource());
    const b = buildOrderAgreement(BUYER, COURIER, { [DELIVERY.clauseKey]: { term: "same day" } }, specSource());
    checkoutA = a.checkoutHash;
    checkoutB = b.checkoutHash;
    bodies.set(checkoutA, a.agreement);
    bodies.set(checkoutB, b.agreement);
    orders.value = [
        { orderHash: ORDER_A, processId: PROCESS, checkoutHash: checkoutA, buyer: BUYER, seller: MERCHANT },
        { orderHash: ORDER_B, processId: PROCESS, checkoutHash: checkoutB, buyer: BUYER, seller: COURIER },
    ];
});

beforeEach(() => {
    window.localStorage.clear();
    delete (window as unknown as { __FIGARO_AGREEMENT_STORES__?: unknown }).__FIGARO_AGREEMENT_STORES__;
    // The buyer signed both orders; the courier received its own.
    saveAgreementUri({ address: BUYER, chainId: CHAIN }, checkoutA, "ipfs://QmItem");
    saveAgreementUri({ address: BUYER, chainId: CHAIN }, checkoutB, "ipfs://QmDelivery");
    saveAgreementUri({ address: COURIER, chainId: CHAIN }, checkoutB, "ipfs://QmDelivery");
});

afterEach(() => {
    cleanup();
    wallet.address = undefined;
});

const notLoaded = (checkoutHash: string) => `the agreement under checkoutHash ${checkoutHash} was not loaded`;

describe("the audit's clause evidence reads the agreements the connected wallet witnessed", () => {
    it("the buyer, a party to every order, sees the committed clauses of both", async () => {
        wallet.address = BUYER;
        render(<ProcessClauseEvidence processId={PROCESS} />);
        await screen.findByTestId(`audit-clause-${ITEM.clauseKey}`);
        await screen.findByTestId(`audit-clause-${DELIVERY.clauseKey}`);
        const evidence = screen.getByTestId("audit-clause-evidence").textContent ?? "";
        expect(evidence).toContain("Item terms");
        expect(evidence).toContain("Delivery terms");
        expect(evidence).not.toContain("was not loaded");
    });

    it("a seller sees its own order's clauses; the other order's agreement is named as not loaded", async () => {
        wallet.address = COURIER;
        render(<ProcessClauseEvidence processId={PROCESS} />);
        await screen.findByTestId(`audit-clause-${DELIVERY.clauseKey}`);
        await waitFor(() => expect(screen.getByTestId("audit-clause-evidence").textContent).toContain(notLoaded(checkoutA)));
        expect(screen.queryByTestId(`audit-clause-${ITEM.clauseKey}`)).toBeNull();
        expect(screen.getByTestId("audit-clause-evidence").textContent).not.toContain(notLoaded(checkoutB));
    });

    it("a visitor with no wallet sees no committed clause; both agreements are named as not loaded", async () => {
        render(<ProcessClauseEvidence processId={PROCESS} />);
        await waitFor(() => {
            const text = screen.getByTestId("audit-clause-evidence").textContent ?? "";
            expect(text).toContain(notLoaded(checkoutA));
            expect(text).toContain(notLoaded(checkoutB));
        });
        expect(screen.queryByTestId(`audit-clause-${ITEM.clauseKey}`)).toBeNull();
        expect(screen.queryByTestId(`audit-clause-${DELIVERY.clauseKey}`)).toBeNull();
    });
});
