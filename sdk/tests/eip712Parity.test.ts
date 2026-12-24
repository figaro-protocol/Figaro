/**
 * EIP-712 parity vectors — the UNCONDITIONAL cross-language lock.
 *
 * The SDK computes EIP-712 hashes off-chain (the `typedData` a wallet signs to
 * build a commitment); FigaroCore recomputes them on-chain. If the two ever
 * disagree by a single byte, every signature fails. The skipIf-gated live
 * round-trip (`integration.test.ts`) checks the two hashes match only beside a
 * chain; this file checks them in CI without one.
 *
 * This file freezes a set of SDK-computed vectors into
 * `test/fixtures/eip712-vectors.json`; `test/core/kernel/Eip712ParityTest.t.sol` reads that
 * same file and asserts FigaroCore reproduces every hash. Foundry CI
 * runs it unconditionally — no chain, no skipIf.
 *
 * This test has two jobs:
 *   1. Regenerate the fixture on `HARVEST_EIP712_VECTORS=1` (like the golden
 *      vectors' HARVEST flow).
 *   2. Otherwise, assert the SDK STILL reproduces the frozen fixture bytes — so
 *      the SDK side of the lock cannot silently drift either. FigaroCore is
 *      frozen, so these bytes are constants; a diff here means the SDK's
 *      EIP-712 encoding changed and the fixture must be re-harvested (and the
 *      Foundry side re-checked) deliberately.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    hashCommitmentStruct,
    computeCommitmentProcessId,
    computeOrderHash,
    type Commitment,
} from "../src/index.js";
import { RESOLVE_PROCESS_TYPES, hashResolveProcess } from "../src/commitments.js";
import { ATTEST_BUYER_TYPES, ATTEST_SELLER_TYPES, batchAttestationTypedData } from "../src/agent/sequencer.js";
import { keccak256, encodeAbiParameters, hashStruct, hashTypedData, toBytes, type Hex } from "viem";
import { writeHarvestedFixture } from "./harvest.js";
import { ANVIL_ACCOUNTS } from "../../test/fixtures/anvilAccounts.js";
import { CHAIN_ID } from "./parties.js";

const FIXTURE_PATH = path.resolve(__dirname, "../../test/fixtures/eip712-vectors.json");
const VERIFIER_SOURCE = path.resolve(__dirname, "../../src/core/verifier/FigaroBatchVerifier.sol");

// Foundry's deterministic deployer for FigaroCore in the parity tests — the
// verifyingContract is part of the EIP-712 domain, so it must be pinned.
const VERIFYING_CONTRACT = "0x2e234DAe75C793f67A35089C9d99245E1C58470b" as const;

// The EIP-712 domain separator, computed the way FigaroCore's constructor does
// (EIP712("FigaroCore", "3")). The SDK builds `typedData` from the same domain;
// pinning it here lets the Foundry side assert byte-equality with its own
// DOMAIN_SEPARATOR().
function domainSeparator(chainId: number, verifyingContract: Hex): Hex {
    return keccak256(
        encodeAbiParameters(
            [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
            [
                keccak256(toBytes("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")),
                keccak256(toBytes("FigaroCore")),
                keccak256(toBytes("3")),
                BigInt(chainId),
                verifyingContract,
            ],
        ),
    );
}

const ROOT: Commitment = {
    processId: "0x0000000000000000000000000000000000000000000000000000000000000000",
    buyer: "0x0376AAc07Ad725E01357B1725B5ceC61aE10473c",
    seller: "0xAd29D7a8aD3639F97798c768202F27C1dE81DC55",
    token: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f",
    payment: 100_000_000_000_000_000_000n,
    runningTotal: 100_000_000_000_000_000_000n,
    checkoutHash: keccak256(toBytes("root-agreement")),
    salt: 42n,
    commitDeadline: 2000n,
};

// A sub-order on the root's process: its processId is the digest the SDK
// derives for ROOT, so the order hash uses that processId directly and the
// Core can commit the sub onto the process the root vector opens.
const SUB: Commitment = {
    processId: computeCommitmentProcessId(ROOT, CHAIN_ID, VERIFYING_CONTRACT),
    buyer: "0x0376AAc07Ad725E01357B1725B5ceC61aE10473c",
    seller: "0xC22667C5926d1C9af6C0fa8Cedc4ea3e489F6F70",
    token: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f",
    payment: 50_000_000_000_000_000_000n,
    runningTotal: 150_000_000_000_000_000_000n,
    checkoutHash: keccak256(toBytes("sub-agreement")),
    salt: 43n,
    commitDeadline: 2000n,
};

function commitmentToJson(c: Commitment) {
    return {
        processId: c.processId,
        buyer: c.buyer,
        seller: c.seller,
        token: c.token,
        payment: c.payment.toString(),
        runningTotal: c.runningTotal.toString(),
        checkoutHash: c.checkoutHash,
        salt: c.salt.toString(),
        commitDeadline: c.commitDeadline.toString(),
    };
}

function vectorFor(label: string, c: Commitment) {
    return {
        label,
        commitment: commitmentToJson(c),
        structHash: hashCommitmentStruct(c),
        processId: computeCommitmentProcessId(c, CHAIN_ID, VERIFYING_CONTRACT),
        orderHash: computeOrderHash(c, CHAIN_ID, VERIFYING_CONTRACT),
    };
}

// ── The batch path's three authorizations ──────────────────────────────────
//
// Not FigaroCore types: on the batch path a signature stands where the direct
// path reads `msg.sender`, and the guest checks it
// (`prover/lib/src/eip712.rs`). The domain is the VERIFIER's. The hashes
// below are viem's, from the type strings alone;
// `prover/lib/tests/eip712_vectors.rs` asserts the guest's.
const BATCH_VERIFIER = "0xF62849F9A0B5Bf2913b396098F7c7019b51A820a" as const;

// The three types are the SDK's own (`RESOLVE_PROCESS_TYPES`,
// `ATTEST_SELLER_TYPES`, `ATTEST_BUYER_TYPES`): the fixture's struct hashes are
// computed from them, so a drift of any of the SDK's constants changes the
// harvested bytes and fails the byte-for-byte test below, and the test
// "the SDK's batch types are the verifier's" holds them to the contract's
// type strings.

function batchVectors() {
    const domain = {
        name: "FigaroCore",
        version: "3",
        chainId: CHAIN_ID,
        verifyingContract: BATCH_VERIFIER,
    } as const;
    const processId = keccak256(toBytes("batch-process"));
    const orderHash = keccak256(toBytes("batch-order"));
    const clauseId = keccak256(toBytes("batch-clause"));
    const contentRef = keccak256(toBytes("batch-content"));
    // The cumulative value the buyer accepts: a word past 2^128, so the
    // guest's big-endian uint256 encoding is exercised beyond one limb.
    const resolve = { processId, runningTotal: 2n ** 130n + 1_500n };
    const authorizations = [1, 0, 255].flatMap((stage) => {
        const seller = { orderHash, clauseId, stage, contentRef };
        const buyer = { processId, orderHash, clauseId, stage, contentRef };
        return [
            {
                type: "AttestSeller",
                message: seller,
                structHash: hashStruct({ types: ATTEST_SELLER_TYPES, primaryType: "AttestSeller", data: seller }),
                digest: hashTypedData({ domain, types: ATTEST_SELLER_TYPES, primaryType: "AttestSeller", message: seller }),
            },
            {
                type: "AttestBuyer",
                message: buyer,
                structHash: hashStruct({ types: ATTEST_BUYER_TYPES, primaryType: "AttestBuyer", data: buyer }),
                digest: hashTypedData({ domain, types: ATTEST_BUYER_TYPES, primaryType: "AttestBuyer", message: buyer }),
            },
        ];
    });
    return {
        verifyingContract: BATCH_VERIFIER,
        domainSeparator: domainSeparator(CHAIN_ID, BATCH_VERIFIER),
        authorizations: [
            {
                type: "ResolveProcess",
                message: { processId, runningTotal: resolve.runningTotal.toString() },
                structHash: hashStruct({ types: RESOLVE_PROCESS_TYPES, primaryType: "ResolveProcess", data: resolve }),
                digest: hashTypedData({ domain, types: RESOLVE_PROCESS_TYPES, primaryType: "ResolveProcess", message: resolve }),
            },
            ...authorizations,
        ],
    };
}

function build() {
    return {
        chainId: CHAIN_ID,
        verifyingContract: VERIFYING_CONTRACT,
        domainSeparator: domainSeparator(CHAIN_ID, VERIFYING_CONTRACT),
        vectors: [vectorFor("root", ROOT), vectorFor("sub", SUB)],
        batch: batchVectors(),
    };
}

describe("EIP-712 parity vectors — the cross-language lock", () => {
    if (process.env.HARVEST_EIP712_VECTORS === "1") {
        it("regenerates test/fixtures/eip712-vectors.json", () => {
            writeHarvestedFixture(FIXTURE_PATH, `${JSON.stringify(build(), null, 4)}\n`);
        });
        return;
    }

    it("hashResolveProcess is the ResolveProcess digest the guest and the verifier derive", () => {
        const frozen = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as {
            chainId: number;
            batch: {
                verifyingContract: Hex;
                authorizations: { type: string; message: { processId: Hex; runningTotal: string }; digest: Hex }[];
            };
        };
        const v = frozen.batch.authorizations.find((x) => x.type === "ResolveProcess");
        expect(v, "the fixture carries a ResolveProcess vector").toBeDefined();
        expect(
            hashResolveProcess(v!.message.processId, BigInt(v!.message.runningTotal), {
                chainId: frozen.chainId,
                core: frozen.batch.verifyingContract,
            }),
        ).toBe(v!.digest);
    });

    it("batchAttestationTypedData signs under the verifier's domain, over the order's own id, as the vectors do", () => {
        // The attestation vectors above are built from the domain rule and
        // the types directly. A wallet signs what `batchAttestationTypedData`
        // builds, so the builder is held to the same rule: the domain names
        // the batch verifier, and the message carries the order hash and
        // process id derived under that verifier from the attested commitment.
        const target: Commitment = {
            processId: `0x${"00".repeat(32)}`,
            buyer: ANVIL_ACCOUNTS[1],
            seller: ANVIL_ACCOUNTS[2],
            token: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
            payment: 250n, runningTotal: 250n,
            checkoutHash: keccak256(toBytes("batch-checkout")),
            salt: 9n, commitDeadline: 1_900_000_000n,
        };
        const domain = { name: "FigaroCore", version: "3", chainId: CHAIN_ID, verifyingContract: BATCH_VERIFIER } as const;
        const at = {
            target, clauseId: keccak256(toBytes("batch-clause")), stage: 1,
            contentRef: keccak256(toBytes("batch-content")), clauseDataHash: keccak256(toBytes("batch-data")), proof: [],
        };
        const orderHash = computeOrderHash(target, CHAIN_ID, BATCH_VERIFIER);
        const processId = computeCommitmentProcessId(target, CHAIN_ID, BATCH_VERIFIER);
        const seller = { orderHash, clauseId: at.clauseId, stage: 1, contentRef: at.contentRef };
        const builtSeller = batchAttestationTypedData("seller", at, CHAIN_ID, BATCH_VERIFIER);
        expect(hashTypedData(builtSeller as Parameters<typeof hashTypedData>[0]))
            .toBe(hashTypedData({ domain, types: ATTEST_SELLER_TYPES, primaryType: "AttestSeller", message: seller }));
        const builtBuyer = batchAttestationTypedData("buyer", at, CHAIN_ID, BATCH_VERIFIER);
        expect(hashTypedData(builtBuyer as Parameters<typeof hashTypedData>[0]))
            .toBe(hashTypedData({ domain, types: ATTEST_BUYER_TYPES, primaryType: "AttestBuyer", message: { processId, ...seller } }));
    });

    it("the SDK's batch types are the verifier's and the fixture's, field by field and in order", () => {
        const frozen = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as {
            batch: { authorizations: { type: string; message: Record<string, unknown>; structHash: Hex }[] };
        };
        const verifier = readFileSync(VERIFIER_SOURCE, "utf8");
        const sdkTypes: Record<string, readonly { name: string; type: string }[]> = {
            ResolveProcess: RESOLVE_PROCESS_TYPES.ResolveProcess,
            AttestSeller: ATTEST_SELLER_TYPES.AttestSeller,
            AttestBuyer: ATTEST_BUYER_TYPES.AttestBuyer,
        };
        for (const [primaryType, fields] of Object.entries(sdkTypes)) {
            // The EIP-712 encodeType of the SDK's constant, written out: the
            // verifier hashes this exact string into its typehash.
            const typeString = `${primaryType}(${fields.map((f) => `${f.type} ${f.name}`).join(",")})`;
            expect(verifier, `${primaryType}: the verifier's typehash string`).toContain(`keccak256("${typeString}")`);
            const vectors = frozen.batch.authorizations.filter((v) => v.type === primaryType);
            expect(vectors.length, `${primaryType}: the fixture carries its vectors`).toBeGreaterThan(0);
            for (const v of vectors) {
                // The fixture's message names the struct's fields in the order the type declares them.
                expect(Object.keys(v.message), primaryType).toEqual(fields.map((f) => f.name));
            }
        }
    });

    it("the SDK reproduces the frozen fixture byte-for-byte", () => {
        expect(existsSync(FIXTURE_PATH), "fixture missing — harvest with HARVEST_EIP712_VECTORS=1").toBe(true);
        const frozen = readFileSync(FIXTURE_PATH, "utf8");
        expect(`${JSON.stringify(build(), null, 4)}\n`).toBe(frozen);
    });
});
