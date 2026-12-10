/**
 * `presentationChallenge` — the orderHash a credential presentation is bound
 * to, and its audience, on both paths. The direct path is held against the
 * frozen vectors `test/fixtures/eip712-vectors.json`, whose `orderHash` the
 * Foundry side reproduces from `FigaroCore`; the batch path against the same
 * fixture's batch domain separator, which the Foundry side reproduces from
 * `FigaroBatchVerifier`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { concat, encodePacked, keccak256, type Hex } from "viem";
import { hashCommitmentStruct, presentationChallenge, type Commitment } from "../src/index.js";

const FIXTURE = JSON.parse(readFileSync(path.resolve(__dirname, "../../test/fixtures/eip712-vectors.json"), "utf8"));

function commitmentOf(raw: Record<string, string>): Commitment {
    return {
        processId: raw.processId as Hex, buyer: raw.buyer as Hex, seller: raw.seller as Hex, token: raw.token as Hex,
        payment: BigInt(raw.payment!), runningTotal: BigInt(raw.runningTotal!), checkoutHash: raw.checkoutHash as Hex,
        salt: BigInt(raw.salt!), commitDeadline: BigInt(raw.commitDeadline!),
    };
}

const vector = (label: string) => FIXTURE.vectors.find((v: { label: string }) => v.label === label);
const ROOT = commitmentOf(vector("root").commitment);
const SUB = commitmentOf(vector("sub").commitment);
const CORE = FIXTURE.verifyingContract as Hex;
const VERIFIER = FIXTURE.batch.verifyingContract as Hex;
const CHAIN = FIXTURE.chainId as number;

describe("presentationChallenge — the direct path, against FigaroCore's frozen orderHash", () => {
    it("a root order's challenge is the orderHash FigaroCore derives", () => {
        expect(presentationChallenge(ROOT, CHAIN, CORE).challenge).toBe(vector("root").orderHash);
    });

    it("a later order's challenge is the orderHash FigaroCore derives", () => {
        expect(presentationChallenge(SUB, CHAIN, CORE).challenge).toBe(vector("sub").orderHash);
    });

    it("the audience names the chain and the contract, lower-cased", () => {
        expect(presentationChallenge(ROOT, CHAIN, CORE).audience).toBe(`eip155:${CHAIN}:${CORE.toLowerCase()}`);
    });

    it("any change to the order moves the challenge", () => {
        const base = presentationChallenge(ROOT, CHAIN, CORE).challenge;
        expect(presentationChallenge({ ...ROOT, salt: ROOT.salt + 1n }, CHAIN, CORE).challenge).not.toBe(base);
        expect(presentationChallenge({ ...ROOT, payment: ROOT.payment + 1n, runningTotal: ROOT.runningTotal + 1n }, CHAIN, CORE).challenge).not.toBe(base);
        expect(presentationChallenge(ROOT, CHAIN + 1, CORE).challenge).not.toBe(base);
    });
});

describe("presentationChallenge — the batch path, under FigaroBatchVerifier's domain", () => {
    it("a root order's challenge is keccak(digest under the verifier's domain ‖ structHash), and differs from the direct path's", () => {
        const structHash = hashCommitmentStruct(ROOT);
        const digest = keccak256(concat(["0x1901", FIXTURE.batch.domainSeparator as Hex, structHash]));
        const expected = keccak256(encodePacked(["bytes32", "bytes32"], [digest, structHash]));
        const batch = presentationChallenge(ROOT, CHAIN, VERIFIER);
        expect(batch.challenge).toBe(expected);
        expect(batch.challenge).not.toBe(vector("root").orderHash);
        expect(batch.audience).toBe(`eip155:${CHAIN}:${VERIFIER.toLowerCase()}`);
    });

    it("a later order's challenge is keccak(its signed process id ‖ structHash) on the batch path too", () => {
        const expected = keccak256(encodePacked(["bytes32", "bytes32"], [SUB.processId, hashCommitmentStruct(SUB)]));
        expect(presentationChallenge(SUB, CHAIN, VERIFIER).challenge).toBe(expected);
    });
});
