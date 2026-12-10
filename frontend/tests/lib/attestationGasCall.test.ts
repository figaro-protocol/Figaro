/**
 * The report a page prices before the click is the call the report sends: the
 * AttestationCoordinator's `attestAsBuyer` / `attestAsSeller` over the order's
 * signed commitment, the clause's fingerprint and proof from the signed
 * agreement, and the content reference (`attestationGasCall`). The arguments
 * expected here are the ones `contractWriteSites.test.tsx` holds the submitter
 * to send for the same report.
 *
 * No call is built where none is known before the click: a report whose
 * content the click supplies (a ladder event or a witness), an order on the
 * batch path (a signed operation sent to a relay, which costs the signer no
 * gas), an agreement the page does not hold, or no coordinator.
 */
import { describe, expect, it, vi } from "vitest";
import { keccak256 } from "viem";
import { PROVENANCE_LEAF_KEY, provenanceLeafAttestation, provenanceLeafBytes, type Agreement, type Commitment } from "@figaro-protocol/sdk";

vi.hoisted(() => {
    process.env.NEXT_PUBLIC_FIGARO_CORE = "0x00000000000000000000000000000000000c0e01";
});

import { attestationGasCall } from "@/lib/semantic/createCapabilityExecutors";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import { OrderState, type Order } from "@/lib/core/store";
import type { CapabilityActionDescriptor } from "@/lib/semantic/models";

const CHAIN = 31337;
const COORDINATOR = "0x00000000000000000000000000000000000a7701";
const BUYER = "0x1111111111111111111111111111111111111111";
const KEY = `0x${"ab".repeat(32)}` as `0x${string}`;
// A later order of its process: its signed processId is the one the row carries.
const COMMITMENT: Commitment = {
    processId: `0x${"99".repeat(32)}`,
    buyer: BUYER,
    seller: "0x2222222222222222222222222222222222222222",
    token: "0x3333333333333333333333333333333333333333",
    payment: 100n,
    runningTotal: 200n,
    checkoutHash: `0x${"cc".repeat(32)}`,
    salt: 1n,
    commitDeadline: 9_999_999_999n,
};
const ORDER_HASH = commitmentOrderHash(COMMITMENT, CHAIN);
const order = (over: Partial<Order> = {}): Order => ({
    ...COMMITMENT, orderHash: ORDER_HASH, state: OrderState.Active, sellerBond: 400n, buyerBond: 200n, ...over,
} as Order);
const AGREEMENT = { clauses: [], provenance: { agreementHash: KEY, processDesignHash: KEY } } as unknown as Agreement;
const agreements = new Map<string, Agreement>([[COMMITMENT.checkoutHash, AGREEMENT]]);

const provenance: CapabilityActionDescriptor = {
    executionType: "transaction", kind: "attest-provenance-leaf", orderHash: ORDER_HASH, agreementHash: KEY, processDesignHash: KEY, party: "buyer",
};
const ctx = (over: Partial<Parameters<typeof attestationGasCall>[1]> = {}) => ({
    processOrders: [order()], processAgreements: agreements, chainId: CHAIN, coordinator: COORDINATOR as `0x${string}`, account: BUYER as `0x${string}`, ...over,
});

describe("attestationGasCall — the report's call, built before the click", () => {
    it("builds the provenance leaf's attestAsBuyer exactly as the report sends it", () => {
        const receipt = provenanceLeafAttestation(AGREEMENT);
        const call = attestationGasCall(provenance, ctx());
        expect(call).toMatchObject({
            address: COORDINATOR,
            functionName: "attestAsBuyer",
            account: BUYER,
            args: [COMMITMENT, PROVENANCE_LEAF_KEY, 0, receipt.clauseDataHash, receipt.proof, keccak256(provenanceLeafBytes(KEY, KEY))],
        });
    });

    it("builds a re-assert with the committed leaf's own fingerprint as its content reference", () => {
        const receipt = provenanceLeafAttestation(AGREEMENT);
        const reassert: CapabilityActionDescriptor = {
            executionType: "transaction", kind: "submit-clause-attestation", orderHash: ORDER_HASH, clauseKey: PROVENANCE_LEAF_KEY, stage: 0, party: "seller", reasserts: true,
        };
        expect(attestationGasCall(reassert, ctx({ account: COMMITMENT.seller as `0x${string}` }))).toMatchObject({
            functionName: "attestAsSeller",
            args: [COMMITMENT, PROVENANCE_LEAF_KEY, 0, receipt.clauseDataHash, receipt.proof, receipt.clauseDataHash],
        });
    });

    it("builds nothing for a ladder event, whose content the click supplies", () => {
        const ladder: CapabilityActionDescriptor = {
            executionType: "transaction", kind: "submit-clause-attestation", orderHash: ORDER_HASH, clauseKey: KEY, stage: 0, party: "seller", eventCode: "done", ladderField: "event",
        };
        expect(attestationGasCall(ladder, ctx())).toBeNull();
    });

    it("builds nothing for an order on the batch path", () => {
        expect(attestationGasCall(provenance, ctx({ processOrders: [order({ path: "batch" })] }))).toBeNull();
    });

    it("builds nothing without the signed agreement, a coordinator, or a row that hashes to its order", () => {
        expect(attestationGasCall(provenance, ctx({ processAgreements: new Map() }))).toBeNull();
        expect(attestationGasCall(provenance, ctx({ coordinator: null }))).toBeNull();
        expect(attestationGasCall(provenance, ctx({ processOrders: [order({ payment: 101n })] }))).toBeNull();
    });
});
