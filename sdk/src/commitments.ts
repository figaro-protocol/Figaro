/**
 * @figaro-protocol/sdk — Commitment Builder
 *
 * Produces the EIP-712 typed data of the unified Commitment struct, for any
 * wallet to sign (MetaMask, Safe, a programmatic signer) — AFTER the sign
 * gate: no signature leaves without `assertAgreementSignable` over the
 * agreement the struct's `checkoutHash` roots (the clause checks, the
 * denomination pin, the designer's values, the merkle root). The agent helpers
 * (`@figaro-protocol/sdk/agent`: `originate`, `counterSignOffer`,
 * `counterSignDraft`, `quoteDraft`) and the frontend's sign step run that gate
 * for you; a caller that signs `typedData` itself runs it first.
 *
 * The builder handles:
 *   - the salt (a random uint256, or the one given)
 *   - the deadline you pass in CHAIN time (`computeDeadline(await
 *     readChainTimestamp(client))`) — never the machine clock
 *   - the sub-order's cumulative value (`buildCommitmentSafe`: the process's
 *     current cumulative value plus this order's payment, what FigaroCore
 *     checks at commit)
 *
 * Usage:
 *   const { commitment, typedData } = buildCommitment({ ... }, domain);
 *   assertAgreementSignable(agreement, commitment.checkoutHash, specs, commitment, design);
 *   const sig = await walletClient.signTypedData(typedData);
 */

import type { PublicClient } from "viem";
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex, hexToBigInt, keccak256, encodeAbiParameters, encodePacked, hashTypedData, parseSignature, toBytes, verifyTypedData } from "viem";
import { readProcessState, type ProcessReadOptions } from "./events.js";
import { hexEqual } from "./types.js";
import type {
    Hex,
    Address,
    Commitment,
    Order,
    EIP712Domain,
    FigaroAddresses,
} from "./types.js";

// ── EIP-712 type definitions (match CommitmentTypes.sol) ────────────────────

export const COMMITMENT_TYPES = {
    Commitment: [
        { name: "processId", type: "bytes32" },
        { name: "buyer", type: "address" },
        { name: "seller", type: "address" },
        { name: "token", type: "address" },
        { name: "payment", type: "uint256" },
        { name: "runningTotal", type: "uint256" },
        { name: "checkoutHash", type: "bytes32" },
        { name: "salt", type: "uint256" },
        { name: "commitDeadline", type: "uint256" },
    ],
} as const;

// ── Domain constructor ──────────────────────────────────────────────────────

export function buildDomain(chainId: number, coreAddress: Address): EIP712Domain {
    return {
        name: "FigaroCore",
        version: "3",
        chainId,
        verifyingContract: coreAddress,
    };
}

// ── Order-hash derivation (mirrors CommitmentTypes.sol + FigaroCore) ──────────
//
// Single source for the on-chain order id. The EIP-712 typehash and the struct
// encoding are DERIVED from COMMITMENT_TYPES above, so they can never drift from
// the type the parties sign. Frontends import these — they do not re-implement.

/** The zero bytes32 sentinel — the ONE home for `0x` + 64 zeros (merkle
 *  zero-hash padding, the unsigned root processId). */
export const ZERO_BYTES32 = `0x${"0".repeat(64)}` as Hex;

/** FigaroCore's zero processId — what a ROOT commitment signs before FigaroCore
 *  derives the real id. The semantically-named alias of `ZERO_BYTES32`;
 *  exported so reconstruction callers can restore it. */
export const ZERO_PROCESS_ID: Hex = ZERO_BYTES32;

/** Whether a commitment's `processId` opens a new process: the zero id, 32
 *  bytes of it. A shorter zero is no process id and opens none. */
export function isNewProcessId(processId: string | null | undefined): boolean {
    return hexEqual(processId, ZERO_PROCESS_ID);
}

/** The EIP-712 type string, derived from COMMITMENT_TYPES (single source). */
const COMMITMENT_TYPE_STRING =
    `Commitment(${COMMITMENT_TYPES.Commitment.map((f) => `${f.type} ${f.name}`).join(",")})`;

/** keccak256 of the EIP-712 type string — matches `CommitmentTypes.COMMITMENT_TYPEHASH`. */
export const COMMITMENT_TYPEHASH = keccak256(toBytes(COMMITMENT_TYPE_STRING));

/** EIP-712 hashStruct of a Commitment (NO domain separator) — mirrors
 *  `CommitmentTypes.hashStruct`: keccak256(abi.encode(TYPEHASH, ...fields)). */
export function hashCommitmentStruct(c: Commitment): Hex {
    const params = [
        { type: "bytes32" },
        ...COMMITMENT_TYPES.Commitment.map((f) => ({ type: f.type })),
    ];
    const values = [
        COMMITMENT_TYPEHASH,
        ...COMMITMENT_TYPES.Commitment.map((f) => c[f.name as keyof Commitment]),
    ];
    return keccak256(encodeAbiParameters(params, values as never));
}

/** Is the signature in the one form FigaroCore accepts: 65 bytes, a last
 *  byte of 27 or 28, and `s` in the lower half of the curve order? Every
 *  signature has a twin (`n - s`, the other parity) that recovers to the same
 *  signer, and the same signature can be written with a last byte of 0 or 1.
 *  FigaroCore (OpenZeppelin's `ECDSA`) and the proof refuse both, and viem's
 *  recovery accepts both, so the checks below refuse them here. Throws on
 *  bytes that are no signature; `verifiesInCoreForm` answers `false` for that. */
function hasCoreSignatureForm(signature: Hex): boolean {
    const v = signature.length === 132 ? signature.slice(130) : "";
    return (v === "1b" || v === "1c") && hexToBigInt(parseSignature(signature).s) <= secp256k1.CURVE.n / 2n;
}

/** `verify`'s answer for a signature in the form FigaroCore accepts
 *  (`hasCoreSignatureForm`); `false` for any other, and when either throws. A
 *  predicate: a structurally-malformed signature (e.g. r=0) makes
 *  verifyTypedData THROW during recovery — for a "did this verify?" check
 *  that is a `false`, not an exception the caller must guard. */
async function verifiesInCoreForm(signature: Hex, verify: () => Promise<boolean>): Promise<boolean> {
    try {
        return hasCoreSignatureForm(signature) && (await verify());
    } catch {
        return false;
    }
}

/** The EIP-712 typed data a party signs for a commitment. */
export function commitmentTypedData(domain: EIP712Domain, commitment: Commitment) {
    return { domain, types: COMMITMENT_TYPES, primaryType: "Commitment" as const, message: commitment };
}

/** The EIP-712 typed data the buyer signs for a batch-path resolve. */
export function resolveTypedData(domain: EIP712Domain, processId: Hex, runningTotal: bigint) {
    return { domain, types: RESOLVE_PROCESS_TYPES, primaryType: "ResolveProcess" as const, message: { processId, runningTotal } };
}

/**
 * Does `signature` over `commitment` recover to `signer`, in the one form
 * FigaroCore accepts (`hasCoreSignatureForm`)? The canonical
 * EIP-712 Commitment signature check — FigaroCore re-verifies on-chain, so a
 * caller uses this to REFUSE early (a relayed payload carrying a forged or
 * unsigned counterparty signature) rather than pay gas on a guaranteed revert,
 * or to gate a side effect (an IPFS pin) on a real counterparty having signed.
 * `verifyRaceReply`/`verifyQuoteReply` inline the same three fields; this is the
 * shared home so no site re-wires the domain/types.
 */
export async function verifyCommitmentSignature(
    commitment: Commitment,
    signature: Hex,
    signer: Address,
    ctx: { chainId: number; core: Address },
): Promise<boolean> {
    return verifiesInCoreForm(signature, () => verifyTypedData({
        address: signer,
        ...commitmentTypedData(buildDomain(ctx.chainId, ctx.core), commitment),
        signature,
    }));
}

// ── Batch-path resolve authorization ────────────────────────────────────────
//
// Not a FigaroCore type. On the direct path FigaroCore enforces buyer dominance
// with `msg.sender == rootBuyer`; there is no signature to check. The BATCH
// path has no sender, so the buyer signs this instead, and the proof checks it
// (`prover/lib/src/eip712.rs::resolve_struct_hash`). It signs the process id
// and the process's cumulative value as the buyer accepts it; the proof
// refuses it unless the process holds that value when it applies, so it
// resolves exactly the prefix of the process whose cumulative value the buyer
// signed. A value the process has passed is refused, and the buyer signs again
// over the new one; a value not yet reached pre-authorizes exactly the orders
// that bring the process there. Its domain is the VERIFIER's — pass the verifier
// address as `core`.
//
// The authorization comes in two forms, as the direct path's `msg.sender ==
// rootBuyer` admits the buyer's key and any code the buyer's EOA carries through
// an EIP-7702 delegation installed while it held the key, carrying the wallet's
// own guardian authorization (a commit recovers the buyer by ECDSA, so a contract
// wallet is never a buyer). The first is the buyer's ECDSA
// signature over this type, made with `signTypedData` and checked by the proof.
// The second is bytes the buyer's own account code validates for the digest
// (`hashResolveProcess`) through ERC-1271's `isValidSignature`: the wallet's
// code produces them, never `signTypedData`, the proof publishes them unchecked
// in the batch's operation stream, and `FigaroBatchVerifier` asks the buyer's
// code at resolution, reverting the batch on any answer but the magic value.
// Submit them with `SequencerClient.submitResolveByWalletCode`.

/** EIP-712 types for the batch path's `ResolveProcess` authorization —
 *  the signed form of FigaroCore's `msg.sender == rootBuyer`, bound to the
 *  process's cumulative value at the signature. */
export const RESOLVE_PROCESS_TYPES = {
    ResolveProcess: [
        { name: "processId", type: "bytes32" },
        { name: "runningTotal", type: "uint256" },
    ],
} as const;

/**
 * The digest a batch-path resolve authorizes: `ResolveProcess(processId,
 * runningTotal)` under the verifier's domain. The buyer's wallet code
 * validates its wallet-code authorization against this digest, and the verifier
 * derives the same one at resolution from the process and the listed payments.
 * `ctx.core` is the FigaroBatchVerifier.
 */
export function hashResolveProcess(
    processId: Hex,
    runningTotal: bigint,
    ctx: { chainId: number; core: Address },
): Hex {
    return hashTypedData(resolveTypedData(buildDomain(ctx.chainId, ctx.core), processId, runningTotal));
}

/**
 * Does `signature` authorize resolving `processId` at `runningTotal`, from
 * `signer`? The batch-path counterpart of {@link verifyCommitmentSignature}:
 * a reader of a batched resolution uses it to check that the buyer really did
 * authorize the resolution of the process at that value before believing the
 * payouts. Read from the chain, a resolve entry of the verifier's
 * `BatchOperations` stream carries no word for the value: pass the sum of the
 * `payment`s of the commitments the entry lists, which is the value the proof
 * applied it at.
 *
 * `ctx.core` is the EIP-712 `verifyingContract` — for batched trade that is
 * the FigaroBatchVerifier, NOT FigaroCore.
 *
 * This checks the first form, an ECDSA signature. A resolve entry of the
 * wallet-code form carries bytes the buyer's code validated at resolution (the
 * verifier reverts the batch otherwise); a reader who asks again calls the
 * buyer's `isValidSignature(hashResolveProcess(…), bytes)` through a client.
 */
export async function verifyResolveProcessSignature(
    processId: Hex,
    runningTotal: bigint,
    signature: Hex,
    signer: Address,
    ctx: { chainId: number; core: Address },
): Promise<boolean> {
    return verifiesInCoreForm(signature, () => verifyTypedData({
        address: signer,
        ...resolveTypedData(buildDomain(ctx.chainId, ctx.core), processId, runningTotal),
        signature,
    }));
}

/** The order's process id: a root order (processId == 0) uses the full EIP-712
 *  digest FigaroCore derives; a sub-order keeps its target processId. */
export function computeCommitmentProcessId(
    c: Commitment,
    chainId: number,
    coreAddress: Address,
): Hex {
    return isNewProcessId(c.processId)
        ? hashTypedData(commitmentTypedData(buildDomain(chainId, coreAddress), c))
        : c.processId;
}

/** The on-chain order hash: keccak256(abi.encodePacked(processId, hashStruct(c))).
 *  Mirrors FigaroCore's order-id derivation — the single canonical implementation. */
export function computeOrderHash(c: Commitment, chainId: number, coreAddress: Address): Hex {
    return keccak256(
        encodePacked(
            ["bytes32", "bytes32"],
            [computeCommitmentProcessId(c, chainId, coreAddress), hashCommitmentStruct(c)],
        ),
    );
}

/** The value a presentation is bound to, and the audience it is made for:
 *  see `presentationChallenge`. */
export interface PresentationChallenge {
    /** The order's orderHash, `computeOrderHash(c, chainId, contract)`. */
    challenge: Hex;
    /** `eip155:<chainId>:<contract>`, the contract lower-cased. */
    audience: string;
}

/**
 * The challenge a credential presentation for one order is bound to: the
 * order's `orderHash` under the contract the parties sign for, `FigaroCore`
 * on the direct path or `FigaroBatchVerifier` on the batch path, each under
 * its own EIP-712 domain. The `orderHash` covers the chain id and that
 * contract through the process id, and the order's parties, token, amounts,
 * `checkoutHash`, salt and deadline through the struct hash, so it is fixed
 * once the struct is, before either signature, and differs for any other
 * order. `checkoutHash` covers the committed request and never attested
 * content, so the presentation made against it does not change it. The
 * audience names the chain and the contract for a standard that takes one
 * apart from the challenge. Where each standard places the two values is
 * the verifier's: this function only derives them.
 */
export function presentationChallenge(c: Commitment, chainId: number, contract: Address): PresentationChallenge {
    return {
        challenge: computeOrderHash(c, chainId, contract),
        audience: `eip155:${chainId}:${contract.toLowerCase()}`,
    };
}

/**
 * Rebuild the Commitment struct from an event-derived Order. `Order` carries
 * every Commitment field (the OrderCommitted event emits all of them), so an
 * agent can reconstruct what to pass to `resolveProcess` without having stored
 * the original structs. `runningTotal` is the order's committed
 * `runningTotal`.
 *
 * NOTE: a ROOT order's `processId` here is the DERIVED id (what the event
 * carries), not the `0` the party signed. Pass the result through
 * `restoreSignedProcessId` before hashing/submitting, or FigaroCore's recomputed
 * orderHash will miss. This function stays chain-free so it can be pure.
 */
export function orderToCommitment(order: Order | Commitment): Commitment {
    return {
        processId: order.processId,
        buyer: order.buyer,
        seller: order.seller,
        token: order.token,
        payment: order.payment,
        runningTotal: order.runningTotal,
        checkoutHash: order.checkoutHash,
        salt: order.salt,
        commitDeadline: order.commitDeadline,
    };
}

/**
 * Recover the SIGNED commitment from an event-derived one. A ROOT order was
 * signed with `processId = 0`; FigaroCore derives the real id as the root's
 * EIP-712 digest and emits THAT. Every path that recomputes an order's hash
 * (`resolveProcess`, the attestation coordinator) needs the signed struct, so
 * the root must carry `processId = 0`. If treating the commitment as a root
 * reproduces its own processId, it WAS a root → return it with `processId = 0`;
 * otherwise it is a sub-order and is returned unchanged. THE one home for this
 * logic — the frontend's `signedCommitment.ts` wraps it with the configured
 * deployment (core address); nothing reimplements it.
 */
export function restoreSignedProcessId(c: Commitment, chainId: number, coreAddress: Address): Commitment {
    const asRoot: Commitment = { ...c, processId: ZERO_PROCESS_ID };
    return hexEqual(computeCommitmentProcessId(asRoot, chainId, coreAddress), c.processId)
        ? asRoot
        : c;
}

// ── Salt generation ─────────────────────────────────────────────────────────

/** 32 random bytes from Web Crypto, as `0x` and 64 lowercase hex characters. */
export function random32Bytes(): Hex {
    return bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Generate a salt: 32 bytes from Web Crypto, read as a uint256.
 * Throws where Web Crypto is absent, since a guessable salt is never returned.
 */
export function generateSalt(): bigint {
    if (typeof globalThis.crypto?.getRandomValues !== "function") {
        throw new Error("generateSalt: Web Crypto (globalThis.crypto.getRandomValues) is required");
    }
    return BigInt(random32Bytes());
}

// ── Deadline computation ────────────────────────────────────────────────────

/** Default commitment TTL: 1 hour. */
const DEFAULT_TTL_SECONDS = 3600;

/**
 * The CHAIN's clock — `block.timestamp` of the latest block. Protocol time
 * variables MUST come from here, never from the machine clock (maintainer
 * rule): FigaroCore's DeadlineExpired guard compares against
 * `block.timestamp`, so a wall-clock deadline silently expires — or silently
 * over-lives — whenever the device clock and the chain disagree (a skewed
 * device on mainnet; a time-traveled devnet).
 */
export async function readChainTimestamp(client: {
    getBlock(args?: { blockTag?: "latest" }): Promise<{ timestamp: bigint }>;
}): Promise<bigint> {
    return (await client.getBlock({ blockTag: "latest" })).timestamp;
}

/**
 * Compute a deadline timestamp (seconds since epoch) from CHAIN time.
 * @param nowSeconds The chain's current `block.timestamp` — read it with
 *        `readChainTimestamp(client)`. Required: there is deliberately no
 *        wall-clock fallback.
 * @param ttlSeconds How long the commitment remains valid. Default: 1 hour.
 */
export function computeDeadline(nowSeconds: bigint, ttlSeconds: number | bigint = DEFAULT_TTL_SECONDS): bigint {
    return nowSeconds + BigInt(ttlSeconds);
}

// ── Running total fetcher ──────────────────────────────────────────────────

/**
 * Read a process's current runningTotal from the chain, whichever path made
 * it (`readProcessState`). Call it before building a sub-order commitment, so
 * the commitment is not refused for a running total that does not match.
 *
 * A process made on the batch path is read from the verifier's logs, so pass
 * `options.batchVerifier` and `options.fromBlock` (the deployment record's
 * `batchVerifier` and `deploymentBlock`). Without them only the direct path
 * is read, and a batched process reads as zero.
 *
 * The total is the LANDED one: an order a relay holds and has not landed is
 * not on the chain. A party whose own earlier order of the process is still
 * in a relay's queue builds its next order on that order's `runningTotal`,
 * which it signed, or waits until the order lands.
 */
export async function fetchRunningTotal(
    client: PublicClient,
    coreAddress: Address,
    processId: Hex,
    options?: ProcessReadOptions,
): Promise<bigint> {
    return (await readProcessState(client, coreAddress, processId, options)).runningTotal;
}

// ── Typed data builder ──────────────────────────────────────────────────────

export interface CommitmentParams {
    /** Process ID. Use 0x0 for root orders (FigaroCore derives processId from hash). */
    processId: Hex;
    buyer: Address;
    seller: Address;
    token: Address;
    payment: bigint;
    /**
     * Expected cumulative value of the process after this order.
     * For root orders: equals payment (first order sets the baseline).
     * For sub-orders: the process's current on-chain runningTotal PLUS
     * this order's payment — what FigaroCore checks at commit
     * (`runningTotal == the process's runningTotal + payment`).
     */
    runningTotal: bigint;
    checkoutHash: Hex;
    /** Override random salt. Useful for deterministic testing. */
    salt?: bigint;
    /** Deadline in CHAIN time — `computeDeadline(await readChainTimestamp(client))`.
     *  REQUIRED: there is deliberately no machine-clock default (maintainer
     *  rule — FigaroCore checks `block.timestamp`, not your clock). */
    commitDeadline: bigint;
}

/**
 * Build a Commitment and its EIP-712 typed data.
 * Returns both the commitment struct and the signable typed data.
 */
export function buildCommitment(params: CommitmentParams, domain: EIP712Domain) {
    const commitment: Commitment = {
        processId: params.processId,
        buyer: params.buyer,
        seller: params.seller,
        token: params.token,
        payment: params.payment,
        runningTotal: params.runningTotal,
        checkoutHash: params.checkoutHash,
        salt: params.salt ?? generateSalt(),
        commitDeadline: params.commitDeadline,
    };

    return { commitment, typedData: commitmentTypedData(domain, commitment) };
}

/**
 * Convenience: fetch the process's current cumulative value and build a
 * sub-order commitment in one call, its `runningTotal` the value
 * FigaroCore will check — the process's running total PLUS this order's
 * payment — so the struct cannot revert `RunningTotalMismatch` against
 * the state it was built on.
 *
 * The process is read on either path: when `addresses.batchVerifier` is set,
 * a process the Core does not know is read from the verifier's logs, from
 * `read.fromBlock` (the deployment record's `deploymentBlock`). A further
 * order of a batched process is then signed under the verifier's domain.
 * The total read is the landed one (`fetchRunningTotal`).
 */
export async function buildCommitmentSafe(
    client: PublicClient,
    addresses: FigaroAddresses,
    params: Omit<CommitmentParams, "runningTotal">,
    domain: EIP712Domain,
    read: Omit<ProcessReadOptions, "batchVerifier" | "retiredBatchVerifiers"> = {},
) {
    const currentRunningTotal = await fetchRunningTotal(
        client,
        addresses.core,
        params.processId,
        { ...read, batchVerifier: addresses.batchVerifier, retiredBatchVerifiers: addresses.retiredBatchVerifiers },
    );

    return buildCommitment(
        { ...params, runningTotal: currentRunningTotal + params.payment },
        domain,
    );
}
