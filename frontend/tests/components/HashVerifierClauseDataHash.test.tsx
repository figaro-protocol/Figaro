/**
 * The clause mode of the audit's hash verifier takes a clause's data, or only
 * its `dataHash`: both give the same leaf (`computeClauseLeaf`,
 * `CommitmentTypes.clauseLeaf`). A party that holds only the data hash checks
 * the leaf against the order's checkoutHash by the inclusion proof it pastes
 * (`verifyInclusionProof`). A right data hash rebuilds the root; a wrong one
 * does not; an entry that carries both data and a data hash is refused with
 * the SDK's own message.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/hooks/useProcessOrders", () => ({ useWalletOrders: () => ({ status: "pending" }) }));
vi.mock("@/hooks/useProcessAgreements", () => ({ useAgreementsOfOrders: () => new Map() }));

import { HashVerifier } from "@/app/(app)/audit/_components/HashVerifier";
import {
    buildSignedClauseInclusionProof,
    computeCheckoutHash,
    hashClauseData,
    type Agreement,
    type Hex,
} from "@figaro-protocol/sdk";

const KEY_A = `0x${"a1".repeat(32)}` as Hex;
const KEY_B = `0x${"b2".repeat(32)}` as Hex;
const KEY_C = `0x${"c3".repeat(32)}` as Hex;
const agreement = {
    version: "a1",
    buyer: "0x00000000000000000000000000000000000000b1",
    seller: "0x00000000000000000000000000000000000000a1",
    clauses: [
        { clause: KEY_A, data: { grade: "b" } },
        { clause: KEY_B, data: { term: "net 30" } },
        { clause: KEY_C, data: { place: "port" } },
    ],
} as unknown as Agreement;
const checkoutHash = computeCheckoutHash(agreement);
const dataHash = hashClauseData(agreement.clauses[0]);
const { leaf, proof } = buildSignedClauseInclusionProof(agreement, KEY_A);

afterEach(() => cleanup());

function openClauseMode(entry: unknown) {
    render(<HashVerifier />);
    fireEvent.click(screen.getByTestId("verify-mode-clause"));
    fireEvent.change(screen.getByTestId("verify-clause-input"), { target: { value: JSON.stringify(entry) } });
}

describe("the clause mode accepts a clause's dataHash in place of its data", () => {
    it("a right dataHash gives the clause's leaf, and the leaf rebuilds the order's checkoutHash by its proof", () => {
        openClauseMode({ clause: KEY_A, dataHash });
        expect(screen.getByTestId("verify-result-computed").textContent).toBe(leaf);
        fireEvent.change(screen.getByTestId("verify-clause-checkout-hash"), { target: { value: checkoutHash } });
        fireEvent.change(screen.getByTestId("verify-clause-proof"), { target: { value: JSON.stringify(proof) } });
        expect(screen.getByTestId("verify-clause-inclusion").textContent).toContain("✓");
    });

    it("the same check with the clause's data gives the same leaf", () => {
        openClauseMode(agreement.clauses[0]);
        expect(screen.getByTestId("verify-result-computed").textContent).toBe(leaf);
    });

    it("a wrong dataHash does not rebuild the checkoutHash", () => {
        openClauseMode({ clause: KEY_A, dataHash: `0x${"ee".repeat(32)}` });
        expect(screen.getByTestId("verify-result-computed").textContent).not.toBe(leaf);
        fireEvent.change(screen.getByTestId("verify-clause-checkout-hash"), { target: { value: checkoutHash } });
        fireEvent.change(screen.getByTestId("verify-clause-proof"), { target: { value: proof.join("\n") } });
        expect(screen.getByTestId("verify-clause-inclusion").textContent).toContain("✗");
    });

    it("an entry that carries both data and a dataHash is refused with the SDK's message", () => {
        openClauseMode({ clause: KEY_A, data: { grade: "b" }, dataHash });
        expect(screen.getByTestId("verify-error").textContent).toContain("exactly one is allowed");
        expect(screen.queryByTestId("verify-result")).toBeNull();
    });

    it("an entry with neither data nor a dataHash is refused", () => {
        openClauseMode({ clause: KEY_A });
        expect(screen.getByTestId("verify-error").textContent).toContain("neither a data field nor a dataHash");
    });

    it("a proof entry that is not 32 bytes of hex is refused", () => {
        openClauseMode({ clause: KEY_A, dataHash });
        fireEvent.change(screen.getByTestId("verify-clause-checkout-hash"), { target: { value: checkoutHash } });
        fireEvent.change(screen.getByTestId("verify-clause-proof"), { target: { value: "0x1234" } });
        expect(screen.getByTestId("verify-error").textContent).toContain("not a list of 32-byte hex hashes");
    });
});
