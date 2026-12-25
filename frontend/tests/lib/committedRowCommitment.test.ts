/**
 * `committedRowCommitment`: an `OrderCommitted` row a party acts on is taken
 * only when its own fields hash to the order hash it names, under the domain of
 * the path that emitted it, with the SDK's `computeOrderHash`.
 *
 * Proves: a root row and a sub-order row whose fields hash to their order hash
 * give back the signed commitment (the root with its signed process id of
 * zero); a row with one field changed, a row with another order hash, and a
 * row read under the other path's domain give null. Does not prove: which
 * readers call it (`useAttestationCoordinatorActions`, `readFollowedOrders`).
 */
import { describe, expect, it, vi } from "vitest";

const { CORE, VERIFIER } = vi.hoisted(() => ({
    CORE: "0x00000000000000000000000000000000000c0e01" as const,
    VERIFIER: "0x00000000000000000000000000000000000bb001" as const,
}));

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: CORE, batchVerifier: VERIFIER },
        batchVerifier: () => VERIFIER,
    }));

import { computeCommitmentProcessId, computeOrderHash, type Commitment } from "@figaro-protocol/sdk";
import { committedRowCommitment } from "@/lib/core/signedCommitment";
import { madeUpCommitment } from "../support/madeUpCommitment";

const CHAIN = 11155111;
const ZERO = `0x${"00".repeat(32)}` as const;

const signedRoot = madeUpCommitment({
    processId: ZERO,
    buyer: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
    seller: "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc",
    token: "0x00000000000000000000000000000000000070c1",
    payment: 5n, runningTotal: 5n, checkoutHash: `0x${"cc".repeat(32)}`, salt: 7n,
});

/** The row the chain emits for a signed commitment: the derived process id
 *  and the order hash under `contract`'s domain. */
function emitted(signed: Commitment, contract: `0x${string}`) {
    const processId = signed.processId === ZERO ? computeCommitmentProcessId(signed, CHAIN, contract) : signed.processId;
    return { ...signed, processId, orderHash: computeOrderHash(signed, CHAIN, contract) };
}

describe("committedRowCommitment", () => {
    it("gives back a root's signed commitment, its process id restored to zero", () => {
        const row = emitted(signedRoot, CORE);
        expect(row.processId).not.toBe(ZERO);
        expect(committedRowCommitment(row, CHAIN, "direct")).toEqual(signedRoot);
    });

    it("gives back a sub-order as the row carries it", () => {
        const root = emitted(signedRoot, CORE);
        const sub: Commitment = { ...signedRoot, processId: root.processId, payment: 3n, runningTotal: 8n, salt: 9n } as Commitment;
        expect(committedRowCommitment(emitted(sub, CORE), CHAIN, "direct")).toEqual(sub);
    });

    it("refuses a row with one field changed", () => {
        const row = { ...emitted(signedRoot, CORE), payment: 6n };
        expect(committedRowCommitment(row, CHAIN, "direct")).toBeNull();
    });

    it("refuses a row that names another order hash", () => {
        const row = { ...emitted(signedRoot, CORE), orderHash: `0x${"0d".repeat(32)}` };
        expect(committedRowCommitment(row, CHAIN, "direct")).toBeNull();
    });

    it("hashes under the path's own domain: a batched row read as direct is refused, read as batched is taken", () => {
        const row = emitted(signedRoot, VERIFIER);
        expect(committedRowCommitment(row, CHAIN, "direct")).toBeNull();
        expect(committedRowCommitment(row, CHAIN, "batch")).toEqual(signedRoot);
    });
});
