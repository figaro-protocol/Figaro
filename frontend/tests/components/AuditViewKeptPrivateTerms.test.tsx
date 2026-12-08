/**
 * The audit view shows the connected party its own private committed terms.
 *
 * The party keeps its private clauses when it signs (`keepCommittedPrivateClauses`,
 * the real store in this browser's local storage). The agreement the page reads
 * from the network is its public form, which carries each private clause's data
 * hash alone. Connected as that party, the page puts the clause's values back
 * from the kept copy (`readHeldAgreement`, checked against the data hash) and
 * marks them as held by this wallet in this browser, published nowhere. A
 * visitor with no wallet, and a wallet that keeps no copy, see the clause
 * withheld, as today: its place empty, and the list of what the evidence lacks
 * naming it.
 *
 * Stood in for: the order read, the agreement read (the public form, served as
 * the network serves it), the attestation and signature reads, which this test
 * does not read.
 */
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const BUYER = "0x00000000000000000000000000000000000000b1";
const SELLER = "0x00000000000000000000000000000000000000a1";
const OTHER = "0x00000000000000000000000000000000000000e1";
const ORDER = `0x${"0a".repeat(32)}`;
const PROCESS = `0x${"ab".repeat(32)}`;

const { wallet, orders, agreementReads } = vi.hoisted(() => ({
    wallet: { address: undefined as string | undefined },
    orders: { status: "present", value: [] as unknown[] },
    agreementReads: new Map<string, unknown>(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => wallet.address }));
vi.mock("@/hooks/useProcessOrders", () => ({ useProcessOrders: () => orders }));
vi.mock("@/hooks/useProcessAgreements", () => ({ useProcessAgreementReads: () => agreementReads }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true, errors: [] }) }));
vi.mock("@/lib/core/attestationIndexer", () => ({ getAttestationsByOrder: async () => [] }));
vi.mock("@/lib/data/audit/signatureVerdicts", () => ({ verifyOrderCommitSignatures: async () => { throw new Error("no verdict"); } }));
vi.mock("@/components/runtime/WitnessPinErasure", () => ({ WitnessPinErasure: () => null }));

import { ProcessClauseEvidence } from "@/app/(app)/audit/_components/ProcessClauseEvidence";
import { buildOrderAgreement, computeCheckoutHash, publicForm } from "@figaro-protocol/sdk";
import { loadClauseSpec, setClauseSpecFetcher, specSource } from "@/lib/shared/clauseSpecSource";
import { keepCommittedPrivateClauses } from "@/lib/core/witnessContent";
import { present } from "@/lib/shared/networkRead";
import { pinSpec } from "../lib/primeClauseSpecs";

const privateSpec = pinSpec({
    clauseId: "figaro-test-kept-term",
    version: 1,
    title: "Kept term",
    description: "A made-up clause with a private committed value.",
    fields: [
        { name: "grade", type: "string", required: true, disposition: "private" },
        { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
    ],
});

beforeAll(async () => {
    setClauseSpecFetcher(async () => privateSpec.bytes);
    await loadClauseSpec(privateSpec.clauseKey, `mem://${privateSpec.clauseKey}`);
    // The buyer signs: it keeps its private clause in this browser, and the
    // network serves the agreement's public form.
    const { agreement } = buildOrderAgreement(BUYER, SELLER, {
        [privateSpec.clauseKey]: { grade: "grade-b-kept", blinding: `0x${"3c".repeat(32)}` },
    }, specSource());
    expect(keepCommittedPrivateClauses({ address: BUYER, chainId: 31337 }, agreement)).toBe("kept");
    const checkoutHash = computeCheckoutHash(agreement);
    const pinned = publicForm(agreement, specSource());
    expect(pinned.clauses[0].dataHash).toBeDefined();
    orders.value = [{ orderHash: ORDER, processId: PROCESS, checkoutHash, buyer: BUYER, seller: SELLER }];
    agreementReads.set(checkoutHash, present(pinned));
});

afterEach(() => cleanup());

describe("the audit view shows a party its own kept private terms", () => {
    it("the connected party that keeps the copy sees its values, marked as held in this browser and published nowhere", async () => {
        wallet.address = BUYER;
        render(<ProcessClauseEvidence processId={PROCESS} />);
        const field = await screen.findByTestId(`audit-field-${privateSpec.clauseKey}-grade`);
        expect(field.textContent).toContain("grade-b-kept");
        expect(field.textContent).toContain("this wallet's own copy in this browser");
        expect(screen.getByTestId(`audit-clause-kept-${privateSpec.clauseKey}`).textContent).toContain("published");
        expect(screen.queryByTestId("audit-missing-parts")?.textContent ?? "").not.toContain("Content of private clause");
    });

    it("a visitor with no wallet sees the clause withheld: no value, and the list of what the evidence lacks names it", async () => {
        wallet.address = undefined;
        render(<ProcessClauseEvidence processId={PROCESS} />);
        await screen.findByTestId(`audit-clause-${privateSpec.clauseKey}`);
        expect(screen.queryByTestId(`audit-field-${privateSpec.clauseKey}-grade`)).toBeNull();
        expect(screen.queryByTestId(`audit-clause-kept-${privateSpec.clauseKey}`)).toBeNull();
        expect(screen.getByTestId("audit-clause-evidence").textContent).not.toContain("grade-b-kept");
        expect(screen.getByTestId("audit-missing-parts").textContent).toContain(`Content of private clause ${privateSpec.clauseKey}`);
    });

    it("a wallet that keeps no copy sees the clause withheld", async () => {
        wallet.address = OTHER;
        render(<ProcessClauseEvidence processId={PROCESS} />);
        await screen.findByTestId(`audit-clause-${privateSpec.clauseKey}`);
        expect(screen.queryByTestId(`audit-field-${privateSpec.clauseKey}-grade`)).toBeNull();
        expect(screen.getByTestId("audit-clause-evidence").textContent).not.toContain("grade-b-kept");
        expect(screen.getByTestId("audit-missing-parts").textContent).toContain(`Content of private clause ${privateSpec.clauseKey}`);
    });
});
