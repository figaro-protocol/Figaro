/**
 * verifyCommitmentSignature.test.ts — the canonical EIP-712 Commitment
 * signature check (the primitive the frontend pin-gate and acceptOrder
 * hardenings depend on). A real signature recovers to its
 * signer; a forged one, a cross-party one, or one against a tampered struct
 * does not.
 */
import { describe, it, expect } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { hexToBigInt, numberToHex, parseSignature, serializeSignature, verifyTypedData, type Address, type Hex } from "viem";
import { buildDomain, COMMITMENT_TYPES, RESOLVE_PROCESS_TYPES, verifyCommitmentSignature, verifyResolveProcessSignature } from "../src/commitments.js";
import type { Commitment } from "../src/types.js";
import { BUYER, SELLER, buyerW } from "./offerHandshake.js";
import { CORE, CHAIN_ID } from "./parties.js";

const CTX = { chainId: CHAIN_ID, core: CORE };


const commitment: Commitment = {
    processId: `0x${"00".repeat(32)}`,
    buyer: BUYER.address,
    seller: SELLER.address,
    token: "0x000000000000000000000000000000000000ca11" as Address,
    payment: 1000n,
    runningTotal: 1000n,
    commitDeadline: 9_999_999_999n,
    checkoutHash: `0x${"ab".repeat(32)}`,
    salt: 42n,
};

async function sign(c: Commitment) {
    return buyerW.signTypedData({
        account: BUYER,
        domain: buildDomain(CHAIN_ID, CORE),
        types: COMMITMENT_TYPES,
        primaryType: "Commitment",
        message: c,
    });
}

/** The high-s twin of a signature: (r, n - s, the other parity). It recovers
 *  to the same signer, and FigaroCore and the proof refuse it
 *  (docs/THREAT_MODEL.md C-8). */
function highSTwin(signature: Hex): Hex {
    const n = secp256k1.CURVE.n;
    const { r, s, yParity } = parseSignature(signature);
    expect(hexToBigInt(s)).toBeLessThanOrEqual(n / 2n);
    return serializeSignature({ r, s: numberToHex(n - hexToBigInt(s), { size: 32 }), yParity: yParity === 0 ? 1 : 0 });
}

describe("verifyCommitmentSignature", () => {
    it("recovers a genuine signature to its signer", async () => {
        const sig = await sign(commitment);
        expect(await verifyCommitmentSignature(commitment, sig, BUYER.address, CTX)).toBe(true);
    });

    it("rejects a signature checked against the WRONG party (the pin-gate forgery case)", async () => {
        const sig = await sign(commitment);
        // The buyer really signed, but we ask whether the SELLER did — a
        // targeted attacker who signs their own payload naming the victim.
        expect(await verifyCommitmentSignature(commitment, sig, SELLER.address, CTX)).toBe(false);
    });

    it("rejects a signature against a tampered commitment (payment moved)", async () => {
        const sig = await sign(commitment);
        const tampered = { ...commitment, payment: 999_999n };
        expect(await verifyCommitmentSignature(tampered, sig, BUYER.address, CTX)).toBe(false);
    });

    it("refuses the high-s twin of a genuine signature, as FigaroCore does, though viem recovers the signer from it", async () => {
        const twin = highSTwin(await sign(commitment));
        const recovered = await verifyTypedData({
            address: BUYER.address,
            domain: buildDomain(CHAIN_ID, CORE),
            types: COMMITMENT_TYPES,
            primaryType: "Commitment",
            message: commitment,
            signature: twin,
        });
        expect(recovered).toBe(true);
        expect(await verifyCommitmentSignature(commitment, twin, BUYER.address, CTX)).toBe(false);
    });

    it("refuses a genuine signature written with a last byte of 0 or 1, as FigaroCore does", async () => {
        const sig = await sign(commitment);
        const zeroOrOne = `${sig.slice(0, 130)}${sig.endsWith("1b") ? "00" : "01"}` as Hex;
        expect(await verifyTypedData({
            address: BUYER.address,
            domain: buildDomain(CHAIN_ID, CORE),
            types: COMMITMENT_TYPES,
            primaryType: "Commitment",
            message: commitment,
            signature: zeroOrOne,
        })).toBe(true);
        expect(await verifyCommitmentSignature(commitment, zeroOrOne, BUYER.address, CTX)).toBe(false);
    });

    it("rejects a garbage signature", async () => {
        expect(await verifyCommitmentSignature(commitment, `0x${"00".repeat(65)}`, BUYER.address, CTX)).toBe(false);
    });

    it("rejects a signature bound to a different domain (chainId)", async () => {
        const sig = await sign(commitment);
        expect(await verifyCommitmentSignature(commitment, sig, BUYER.address, { chainId: 1, core: CORE })).toBe(false);
    });
});

describe("verifyResolveProcessSignature — the batch path's signed resolve", () => {
    // For batched trade the EIP-712 verifyingContract is the FigaroBatchVerifier.
    const VERIFIER = "0x0000000000000000000000000000000000ba7c00" as Address;
    const VCTX = { chainId: CHAIN_ID, core: VERIFIER };
    const PROCESS = `0x${"09".repeat(32)}` as const;

    async function signResolve(processId: `0x${string}`, runningTotal: bigint) {
        return buyerW.signTypedData({
            account: BUYER,
            domain: buildDomain(CHAIN_ID, VERIFIER),
            types: RESOLVE_PROCESS_TYPES,
            primaryType: "ResolveProcess",
            message: { processId, runningTotal },
        });
    }

    it("recovers the buyer's resolve signature over the process and its cumulative value", async () => {
        const sig = await signResolve(PROCESS, 1000n);
        expect(await verifyResolveProcessSignature(PROCESS, 1000n, sig, BUYER.address, VCTX)).toBe(true);
    });

    it("rejects it against another signer", async () => {
        const sig = await signResolve(PROCESS, 1000n);
        expect(await verifyResolveProcessSignature(PROCESS, 1000n, sig, SELLER.address, VCTX)).toBe(false);
    });

    it("rejects it at another cumulative value (an order added after the signature)", async () => {
        const sig = await signResolve(PROCESS, 1000n);
        expect(await verifyResolveProcessSignature(PROCESS, 1001n, sig, BUYER.address, VCTX)).toBe(false);
    });

    it("rejects it for another process", async () => {
        const sig = await signResolve(PROCESS, 1000n);
        expect(await verifyResolveProcessSignature(`0x${"0a".repeat(32)}`, 1000n, sig, BUYER.address, VCTX)).toBe(false);
    });

    it("rejects it under FigaroCore's domain rather than the verifier's", async () => {
        const sig = await signResolve(PROCESS, 1000n);
        expect(await verifyResolveProcessSignature(PROCESS, 1000n, sig, BUYER.address, CTX)).toBe(false);
    });

    it("refuses the high-s twin of the buyer's resolve signature, as the proof does", async () => {
        const sig = await signResolve(PROCESS, 1000n);
        expect(await verifyResolveProcessSignature(PROCESS, 1000n, highSTwin(sig), BUYER.address, VCTX)).toBe(false);
    });

    it("returns false on a malformed signature, never a throw", async () => {
        expect(await verifyResolveProcessSignature(PROCESS, 1000n, "0x1234", BUYER.address, VCTX)).toBe(false);
    });
});
