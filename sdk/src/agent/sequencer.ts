/**
 * @figaro-protocol/sdk/agent — Sequencer Client
 *
 * Submits signed FigaroCore operations to the off-chain batch sequencer
 * for proof-based resolution via FigaroBatchVerifier.
 *
 * The sequencer is a coordination convenience, not a trust assumption.
 * Each operation carries an EIP-712 signature or bytes the party's wallet code
 * validates: the sequencer cannot fabricate one or break FigaroCore invariants.
 * It can leave one out; anyone may run a relay and land a batch.
 *
 * The batched surface is FigaroCore + attestation ops only. Registry
 * mutations (clause/seller/process-design registration) are once-per-registration
 * ETH-staked intents that stay on the direct path.
 *
 * A batched attestation carries exactly what `AttestationCoordinator`
 * takes on the direct path: the `clauseDataHash`, the agreement inclusion
 * proof and the `contentRef` — fingerprints only, so the relay and the
 * proving network see what the chain sees and never the parties' data.
 * No operation carries a party's content.
 */

import { isPlainRecord, isSignature65Hex, isAddressHex, isBytes32Hex, isQuantityString, type Hex, type Address, type Commitment, type EIP712Domain } from "../types.js";
import { buildDomain, computeCommitmentProcessId, computeOrderHash } from "../commitments.js";
import { buildProvenanceInclusionProof, type Agreement } from "../agreement.js";
import { readCappedBytes } from "../cappedRead.js";
import { strippingReviver } from "../safeJson.js";

// ── Sequencer operation types (match Rust KernelOp variants) ────────────────

export interface SequencerSignature {
    v: number;
    r: Hex;
    s: Hex;
}

/** What a batched attestation carries — the Rust `AttestationWitness`:
 *  the coordinator's arguments beside the signed `contentRef`. */
export interface SequencerAttestationWitness {
    /** `keccak256` of the committed clauseData. */
    clause_data_hash: Hex;
    /** Sorted-pair Merkle proof binding the clause leaf to the target
     *  order's signed checkoutHash. Empty for a single-clause agreement. */
    inclusion_proof: Hex[];
}

export type SequencerOp =
    | {
        type: "Commit";
        commitment: SequencerCommitment;
        buyer_sig: SequencerSignature;
        seller_sig: SequencerSignature;
    }
    | {
        type: "Resolve";
        process_id: Hex;
        /** The cumulative value the buyer's signature accepts (decimal
         *  string): the proof applies the resolve only while the process
         *  holds it. */
        running_total: string;
        commitments: SequencerCommitment[];
        buyer_sig: SequencerSignature;
    }
    | {
        type: "ResolveByWalletCode";
        process_id: Hex;
        /** The cumulative value the authorization accepts (decimal string),
         *  as for `Resolve`. */
        running_total: string;
        commitments: SequencerCommitment[];
        /** Bytes the buyer's own account code validates for
         *  `hashResolveProcess(process_id, running_total)` (ERC-1271). */
        authorization: Hex;
    }
    | {
        type: "AttestAsSeller";
        target: SequencerCommitment;
        clause_id: Hex;
        stage: number;
        content_ref: Hex;
        seller_sig: SequencerSignature;
        proof: SequencerAttestationWitness;
    }
    | {
        type: "AttestAsBuyer";
        target: SequencerCommitment;
        clause_id: Hex;
        stage: number;
        content_ref: Hex;
        buyer_sig: SequencerSignature;
        proof: SequencerAttestationWitness;
    }
    | {
        type: "AttestByWalletCode";
        /** The attesting party: the target's seller or its buyer. */
        role: "Seller" | "Buyer";
        target: SequencerCommitment;
        clause_id: Hex;
        stage: number;
        content_ref: Hex;
        /** Bytes the party's own account code validates for the role's
         *  `AttestSeller` / `AttestBuyer` digest under the verifier's domain
         *  (ERC-1271). */
        authorization: Hex;
        proof: SequencerAttestationWitness;
    };

/** Commitment in the sequencer's wire format (snake_case, string-encoded bigints). */
export interface SequencerCommitment {
    process_id: Hex;
    buyer: Address;
    seller: Address;
    token: Address;
    payment: string;
    running_total: string;
    checkout_hash: Hex;
    salt: string;
    commit_deadline: string;
}

// ── The typed data a batched attestation is signed over ─────────────────────

/** EIP-712 types of the seller's batch-path attestation authorization, the
 *  signed form of the coordinator's `msg.sender == target.seller`. Signed
 *  under the verifier's domain (`buildDomain(chainId, batchVerifier)`);
 *  `orderHash` is the order's id there (`computeOrderHash` with the verifier's
 *  address). The proof recovers the signer from the same struct
 *  (`prover/lib/src/eip712.rs`). */
export const ATTEST_SELLER_TYPES = {
    AttestSeller: [
        { name: "orderHash", type: "bytes32" },
        { name: "clauseId", type: "bytes32" },
        { name: "stage", type: "uint8" },
        { name: "contentRef", type: "bytes32" },
    ],
} as const;

/** EIP-712 types of the buyer's batch-path attestation authorization, as
 *  {@link ATTEST_SELLER_TYPES} with the order's process id first. */
export const ATTEST_BUYER_TYPES = {
    AttestBuyer: [
        { name: "processId", type: "bytes32" },
        { name: "orderHash", type: "bytes32" },
        { name: "clauseId", type: "bytes32" },
        { name: "stage", type: "uint8" },
        { name: "contentRef", type: "bytes32" },
    ],
} as const;

/** One attestation a party files on the batch path: the attested order as
 *  signed (a root's processId 0) and the coordinator's arguments, the same
 *  on both paths. `clauseDataHash` and `contentRef` are fingerprints, never
 *  the preimages. */
export interface BatchAttestation {
    target: Commitment;
    clauseId: Hex;
    stage: number;
    contentRef: Hex;
    clauseDataHash: Hex;
    proof: readonly Hex[];
}

/** The attesting party's role in the attested order. */
export type BatchAttestationRole = "seller" | "buyer";

/** The EIP-712 typed data of one batch-path attestation, typed loosely so
 *  one value serves either role's signer: `types` and `primaryType` are
 *  {@link ATTEST_SELLER_TYPES} and `AttestSeller`, or
 *  {@link ATTEST_BUYER_TYPES} and `AttestBuyer`. */
export interface BatchAttestationTypedData {
    domain: EIP712Domain;
    types: Record<string, readonly { name: string; type: string }[]>;
    primaryType: string;
    message: Record<string, unknown>;
}

/**
 * The typed data the attesting party signs for `at` on the batch path:
 * `AttestSeller` or `AttestBuyer` under the verifier's domain
 * (`buildDomain(chainId, verifier)`), over the order's id there
 * (`computeOrderHash` with the verifier's address) and, for the buyer, the
 * order's process id there. The caller signs it with its own wallet and
 * hands the signature to {@link SequencerClient.submitSignedAttestation}.
 */
export function batchAttestationTypedData(
    role: BatchAttestationRole,
    at: BatchAttestation,
    chainId: number,
    verifier: Address,
): BatchAttestationTypedData {
    const domain = buildDomain(chainId, verifier);
    const orderHash = computeOrderHash(at.target, chainId, verifier);
    const signed = { orderHash, clauseId: at.clauseId, stage: at.stage, contentRef: at.contentRef };
    if (role === "seller") {
        return { domain, types: ATTEST_SELLER_TYPES, primaryType: "AttestSeller", message: signed };
    }
    const processId = computeCommitmentProcessId(at.target, chainId, verifier);
    return { domain, types: ATTEST_BUYER_TYPES, primaryType: "AttestBuyer", message: { processId, ...signed } };
}

// ── What pays for a batched commit ──────────────────────────────────────────

/** The agreement's provenance leaf, opened, in the wire format: the two
 *  registered hashes and the leaf's Merkle proof under the signed
 *  `checkoutHash`. */
export interface SequencerProvenance {
    agreement_hash: Hex;
    process_design_hash: Hex;
    inclusion_proof: Hex[];
}

/** What a commit's sender hands the relay beside the operation. */
export interface SequencerPayment {
    /** Names the process design whose designer is paid; absent, the
     *  designer's share goes to the DAO. */
    provenance?: SequencerProvenance;
    /** The delegation a party of the order granted the relay's operator
     *  (`requestOrderAllowance`). Not needed, and not redeemed, where the
     *  operator is itself the order's buyer or its seller. */
    delegation?: Hex;
}

/** The payment of an order over `agreement`: its provenance leaf opened,
 *  when the agreement names its design, and the delegation. */
export function batchPayment(agreement: Agreement | undefined, delegation?: Hex): SequencerPayment {
    const payment: SequencerPayment = {};
    if (agreement?.provenance !== undefined) {
        const { agreementHash, processDesignHash } = agreement.provenance;
        payment.provenance = {
            agreement_hash: agreementHash,
            process_design_hash: processDesignHash,
            inclusion_proof: buildProvenanceInclusionProof(agreement).proof,
        };
    }
    if (delegation !== undefined) payment.delegation = delegation;
    return payment;
}

/** The operator's terms for a commit, as `GET /quote` serves them, its
 *  amounts read as numbers. */
export interface SequencerQuote {
    /** The account the allowance is granted to: it draws the payment and
     *  lands the batch. */
    operator: Address;
    /** The DelegationManager the relay redeems at. */
    delegation_manager: Address;
    /** The recipients of the DAO's and the founder's shares. */
    dao: Address;
    founder: Address;
    /** The latest block's base fee, in wei per gas. */
    base_fee_per_gas: bigint;
    /** The highest base fee the quote holds for. */
    max_base_fee_per_gas: bigint;
    /** The most gas an order is charged as its share of its batch. */
    max_gas_share: number;
    /** How long the allowance has to stand for the order to land, in seconds. */
    landing_secs: number;
}

/** A `/quote` body read as {@link SequencerQuote}, or a SequencerError. */
export function parseSequencerQuote(body: unknown, statusCode = 200): SequencerQuote {
    const refuse = (what: string): never => {
        throw new SequencerError(`the relay's /quote answer ${what}`, statusCode);
    };
    if (!isPlainRecord(body)) return refuse("is not an object");
    const address = (field: string): Address => {
        const value = body[field];
        return isAddressHex(value) ? value : refuse(`names no ${field} address`);
    };
    const wei = (field: string): bigint => {
        const value = body[field];
        return isQuantityString(value) ? BigInt(value) : refuse(`carries no ${field}`);
    };
    const count = (field: string): number => {
        const value = body[field];
        return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : refuse(`carries no ${field}`);
    };
    const quote: SequencerQuote = {
        operator: address("operator"),
        delegation_manager: address("delegation_manager"),
        dao: address("dao"),
        founder: address("founder"),
        base_fee_per_gas: wei("base_fee_per_gas"),
        max_base_fee_per_gas: wei("max_base_fee_per_gas"),
        max_gas_share: count("max_gas_share"),
        landing_secs: count("landing_secs"),
    };
    if (quote.max_base_fee_per_gas < quote.base_fee_per_gas) refuse("holds for less than the latest base fee");
    return quote;
}

// ── Response types ──────────────────────────────────────────────────────────

export interface SubmitResult {
    id: number;
}

/**
 * The version of the relay's HTTP interface this client speaks, published as
 * `relay-wire.schema.json` beside this file. A relay serves its own on
 * `/status` (`wire_format_version`); `status()` refuses any other.
 */
export const RELAY_WIRE_FORMAT_VERSION = 1;

/** One operation a relay dropped without resolving, as `/status` serves it. */
export interface SequencerDroppedOp {
    /** The id `/submit` answered for the operation ({@link SubmitResult}). */
    id: number;
    /** Why the relay dropped it. */
    reason: string;
}

export interface SequencerStatus {
    /** The version of the relay's HTTP interface ({@link RELAY_WIRE_FORMAT_VERSION}). */
    wire_format_version: number;
    /** The chain the relay reads, as its RPC answers. */
    chain_id: number;
    /** The `FigaroBatchVerifier` the relay lands its batches at. A wallet compares it
     *  with the verifier it reads from the deployment before sending. */
    batch_verifier: Address;
    /** The fingerprint of the guest the relay proves with. A proof verifies
     *  only when the verifier holds the same value as its `programVKey`. */
    program_vkey: Hex;
    /** The page origins the relay's operator lets submit from a browser
     *  (`BROWSER_SUBMIT_ORIGINS`); empty, none. A page whose origin is not
     *  listed cannot POST to this relay from a browser. */
    browser_submit_origins: string[];
    state_root: string;
    pending_ops: number;
    batches_settled: number;
    /** Cumulative ops the relay dropped without resolving (deterministic
     *  resolve revert, prove failure). A GROWING figure during a wait means
     *  the wait is over, whatever `batches_settled` says — poll this beside
     *  it. Absent on a relay predating the failure surface. */
    dead_lettered_ops?: number;
    /** The most recent dead-letter reason, verbatim; null while clean. */
    last_settle_error?: string | null;
    /** The operations the relay dropped without resolving, oldest first, each
     *  by the id `/submit` answered with its own reason: a party finds its own
     *  operation by its id, within one run of the relay: the ids count from 1
     *  at each start. The relay keeps the latest of them;
     *  `dead_lettered_ops` counts every one. Absent on a relay that does not
     *  serve the list. */
    dropped_ops?: SequencerDroppedOp[];
    /** Operations waiting in the isolation: a refused batch whose revert
     *  named nobody is split until the operation that reverts alone is
     *  found, and the queue waits meanwhile. A non-zero figure means the
     *  relay is isolating, not stalled for another reason. Absent on a relay
     *  predating the isolation. */
    isolating_ops?: number;
}

/**
 * A `/status` body read as {@link SequencerStatus}, or a SequencerError.
 * Refused: a body that is not an object; a `wire_format_version` other than
 * {@link RELAY_WIRE_FORMAT_VERSION}; a `chain_id` that is not a positive
 * integer; a `batch_verifier` that is not a 20-byte hex address; a
 * `program_vkey` that is not 32 bytes of hex; a `browser_submit_origins`
 * that is not a list of strings; a `state_root` that is not a
 * string; a queue count that is not a non-negative integer; a `dropped_ops`
 * that is not a list of entries, each a non-negative integer `id` and a
 * string `reason`.
 */
export function parseSequencerStatus(body: unknown, statusCode = 200): SequencerStatus {
    const refuse = (what: string): never => {
        throw new SequencerError(`the relay's /status answer ${what}`, statusCode);
    };
    if (!isPlainRecord(body)) refuse("is not an object");
    const s = body as Record<string, unknown>;
    if (s.wire_format_version !== RELAY_WIRE_FORMAT_VERSION) {
        refuse(`names wire format version ${String(s.wire_format_version)}, and this client speaks ${RELAY_WIRE_FORMAT_VERSION}`);
    }
    if (typeof s.chain_id !== "number" || !Number.isSafeInteger(s.chain_id) || s.chain_id <= 0) refuse("names no chain id");
    if (!isAddressHex(s.batch_verifier)) refuse("names no batch verifier address");
    if (!isBytes32Hex(s.program_vkey)) refuse("names no 32-byte program key");
    if (!Array.isArray(s.browser_submit_origins) || !s.browser_submit_origins.every((o) => typeof o === "string")) {
        refuse("names no list of browser origins");
    }
    if (typeof s.state_root !== "string") refuse("names no state root");
    for (const count of ["pending_ops", "batches_settled"] as const) {
        const n = s[count];
        if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) refuse(`carries no ${count} count`);
    }
    if (s.dropped_ops !== undefined) {
        const entries = s.dropped_ops;
        const isEntry = (e: unknown): boolean => {
            if (!isPlainRecord(e)) return false;
            const { id, reason } = e as Record<string, unknown>;
            return typeof id === "number" && Number.isSafeInteger(id) && id >= 0 && typeof reason === "string";
        };
        if (!Array.isArray(entries) || !entries.every(isEntry)) refuse("carries a dropped_ops that is not a list of ids with reasons");
    }
    return s as unknown as SequencerStatus;
}

export function toSequencerCommitment(c: Commitment): SequencerCommitment {
    return {
        process_id: c.processId,
        buyer: c.buyer,
        seller: c.seller,
        token: c.token,
        payment: c.payment.toString(),
        running_total: c.runningTotal.toString(),
        checkout_hash: c.checkoutHash,
        salt: c.salt.toString(),
        commit_deadline: c.commitDeadline.toString(),
    };
}

/** Convert an EIP-712 signature hex (65 bytes) to the sequencer's {v, r, s} format. */
export function toSequencerSig(sig: Hex): SequencerSignature {
    const clean = sig.startsWith("0x") ? sig.slice(2) : sig;
    if (clean.length !== 130) {
        throw new Error(`Invalid signature length: expected 130 hex chars, got ${clean.length}`);
    }
    if (!isSignature65Hex(`0x${clean}`)) throw new Error("Invalid signature: not hex");
    return {
        r: `0x${clean.slice(0, 64)}` as Hex,
        s: `0x${clean.slice(64, 128)}` as Hex,
        v: parseInt(clean.slice(128, 130), 16),
    };
}

/** The fields both forms of a resolve carry, in their wire order. */
function resolveFields(processId: Hex, runningTotal: bigint, commitments: Commitment[]) {
    return {
        process_id: processId,
        running_total: runningTotal.toString(),
        commitments: commitments.map(toSequencerCommitment),
    };
}

/** The witness a convenience submission carries. */
function attestationWitness(args: { clauseDataHash: Hex; inclusionProof: Hex[] }): SequencerAttestationWitness {
    return { clause_data_hash: args.clauseDataHash, inclusion_proof: args.inclusionProof };
}

// ── Response reads ──────────────────────────────────────────────────────────

/**
 * Byte ceiling on any sequencer response. A sequencer is anyone's (the
 * client takes whatever URL its caller names), so its body is
 * attacker-sizable: read whole, an oversized one exhausts the agent's memory.
 * Every answer the API gives is bytes-scale (an id, a pending count, the
 * status figures and one error string); 1 MiB clears them with margin.
 */
export const MAX_SEQUENCER_RESPONSE_BYTES = 1024 * 1024;

/** The body's text under `MAX_SEQUENCER_RESPONSE_BYTES`, or a SequencerError
 *  carrying the response's status. */
async function readSequencerText(res: Response): Promise<string> {
    const bytes = await readCappedBytes(res, MAX_SEQUENCER_RESPONSE_BYTES);
    if (bytes === null) {
        throw new SequencerError(`sequencer response exceeds the ${MAX_SEQUENCER_RESPONSE_BYTES}-byte cap`, res.status);
    }
    return new TextDecoder().decode(bytes);
}

/** A successful response's JSON, read under the cap. */
async function readSequencerJson<T>(res: Response): Promise<T> {
    return JSON.parse(await readSequencerText(res), strippingReviver) as T;
}

/** The refusal a non-ok response carries: its JSON body's `error` field, or
 *  "Sequencer returned <status>" when the JSON names none, or the status text
 *  when the body is not JSON. A body over the cap throws the cap's refusal
 *  instead. */
async function sequencerRefusal(res: Response): Promise<SequencerError> {
    const text = await readSequencerText(res);
    let body: { error?: string } | null;
    try {
        body = JSON.parse(text, strippingReviver) as { error?: string } | null;
    } catch {
        return new SequencerError(res.statusText, res.status);
    }
    return new SequencerError(body?.error ?? `Sequencer returned ${res.status}`, res.status);
}

// ── Sequencer client ────────────────────────────────────────────────────────

export interface SequencerClientConfig {
    /** Base URL of the sequencer HTTP API (e.g. "http://127.0.0.1:3001"). */
    url: string;
    /** Optional fetch implementation (defaults to global fetch). */
    fetch?: typeof globalThis.fetch;
}

export class SequencerClient {
    private readonly url: string;
    private readonly _fetch: typeof globalThis.fetch;

    constructor(config: SequencerClientConfig) {
        let url = config.url;
        while (url.endsWith("/")) url = url.slice(0, -1);
        this.url = url;
        this._fetch = config.fetch ?? globalThis.fetch.bind(globalThis);
    }

    /**
     * Submit a signed FigaroCore operation to the sequencer.
     * Returns the operation ID assigned by the sequencer's mempool.
     * `payment` comes with a Commit alone: the relay refuses it beside any
     * other operation.
     */
    async submit(op: SequencerOp, payment?: SequencerPayment): Promise<SubmitResult> {
        // The Rust API expects { "operation": <KernelOp> } where KernelOp
        // is a tagged enum serialized as { "Commit": { ... } }.
        const operation = SequencerClient.toRustEnum(op);
        const res = await this._fetch(`${this.url}/submit`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payment === undefined ? { operation } : { operation, payment }),
        });
        if (!res.ok) throw await sequencerRefusal(res);
        const body = await readSequencerJson<{ id: number }>(res);
        return { id: body.id };
    }

    /**
     * Submit a Commit operation using SDK types.
     * Convenience wrapper that converts Commitment + signatures. `payment`
     * is what the order is paid by ({@link batchPayment}): a relay that lands
     * batches refuses a commit that none of the order's parties pays for.
     */
    async submitCommit(
        commitment: Commitment,
        buyerSig: Hex,
        sellerSig: Hex,
        payment?: SequencerPayment,
    ): Promise<SubmitResult> {
        return this.submit({
            type: "Commit",
            commitment: toSequencerCommitment(commitment),
            buyer_sig: toSequencerSig(buyerSig),
            seller_sig: toSequencerSig(sellerSig),
        }, payment);
    }

    /**
     * Submit a Resolve operation using SDK types.
     * Convenience wrapper that converts commitments + buyer signature.
     * `buyerSig` is the buyer's `ResolveProcess` signature over `processId`
     * and `runningTotal`, the process's cumulative value when the buyer
     * signed; the proof refuses the resolve unless the process still holds
     * it, so a later commit calls for a new signature.
     */
    async submitResolve(
        processId: Hex,
        runningTotal: bigint,
        commitments: Commitment[],
        buyerSig: Hex,
    ): Promise<SubmitResult> {
        return this.submit({
            type: "Resolve",
            ...resolveFields(processId, runningTotal, commitments),
            buyer_sig: toSequencerSig(buyerSig),
        });
    }

    /**
     * Submit a resolve authorized by the buyer's wallet code: `authorization`
     * is bytes the buyer's own account code validates for
     * `hashResolveProcess(processId, runningTotal, { chainId, core:
     * verifier })` through ERC-1271's `isValidSignature` — the form a wallet
     * whose key is lost resolves with, through code it installed while it held
     * the key. The wallet's code validates the bytes; the wallet's signer or
     * its session key produces them, never this SDK's `signTypedData`. The
     * proof checks the process, the value and the order list and publishes the
     * bytes; `FigaroBatchVerifier` asks the buyer's code at resolution and
     * reverts the batch on any answer but the magic value. The relay asks the
     * same code at its door and refuses bytes the code does not validate.
     */
    async submitResolveByWalletCode(
        processId: Hex,
        runningTotal: bigint,
        commitments: Commitment[],
        authorization: Hex,
    ): Promise<SubmitResult> {
        return this.submit({
            type: "ResolveByWalletCode",
            ...resolveFields(processId, runningTotal, commitments),
            authorization,
        });
    }

    /**
     * Submit a seller attestation using SDK types. `target` is the seller's
     * own order — the signer must be `target.seller` — and carries the
     * checkoutHash the inclusion proof opens against.
     *
     * The submission carries the coordinator's arguments alone:
     * `clauseDataHash` and `inclusionProof`, with `contentRef` under the
     * signature.
     */
    async submitAttestAsSeller(args: {
        target: Commitment;
        clauseId: Hex;
        stage: number;
        contentRef: Hex;
        sellerSig: Hex;
        clauseDataHash: Hex;
        inclusionProof: Hex[];
    }): Promise<SubmitResult> {
        return this.submit({
            type: "AttestAsSeller",
            target: toSequencerCommitment(args.target),
            clause_id: args.clauseId,
            stage: args.stage,
            content_ref: args.contentRef,
            seller_sig: toSequencerSig(args.sellerSig),
            proof: attestationWitness(args),
        });
    }

    /** Submit a buyer attestation using SDK types, as
     *  {@link SequencerClient.submitAttestAsSeller} does for the seller. */
    async submitAttestAsBuyer(args: {
        target: Commitment;
        clauseId: Hex;
        stage: number;
        contentRef: Hex;
        buyerSig: Hex;
        clauseDataHash: Hex;
        inclusionProof: Hex[];
    }): Promise<SubmitResult> {
        return this.submit({
            type: "AttestAsBuyer",
            target: toSequencerCommitment(args.target),
            clause_id: args.clauseId,
            stage: args.stage,
            content_ref: args.contentRef,
            buyer_sig: toSequencerSig(args.buyerSig),
            proof: attestationWitness(args),
        });
    }

    /** Submit `at` as `role`, with the party's
     *  signature over {@link batchAttestationTypedData} for the same role. */
    async submitSignedAttestation(role: BatchAttestationRole, at: BatchAttestation, signature: Hex): Promise<SubmitResult> {
        const witness = {
            target: at.target,
            clauseId: at.clauseId,
            stage: at.stage,
            contentRef: at.contentRef,
            clauseDataHash: at.clauseDataHash,
            inclusionProof: [...at.proof],
        };
        return role === "seller"
            ? this.submitAttestAsSeller({ ...witness, sellerSig: signature })
            : this.submitAttestAsBuyer({ ...witness, buyerSig: signature });
    }

    /**
     * Submit an attestation authorized by the attesting party's wallet code:
     * `authorization` is bytes the party's own account code validates for the
     * role's digest (`AttestSeller(orderHash, clauseId, stage, contentRef)` for
     * the seller, `AttestBuyer(processId, orderHash, clauseId, stage,
     * contentRef)` for the buyer, under the verifier's domain) through
     * ERC-1271's `isValidSignature` — the form a wallet whose key is lost
     * attests with, through code it installed while it held the key. The
     * wallet's code validates the bytes; the wallet's signer or its session
     * key produces them, never this SDK's `signTypedData`. The proof runs
     * every check of the signed form but the signer's recovery and publishes
     * the bytes; `FigaroBatchVerifier` asks the party's code and emits the
     * `Attestation` on the magic value; any other answer, a call that ran out
     * of gas included, reverts the whole batch, so a batch that lands carries
     * the attestation. The relay asks the same code at its door and refuses bytes
     * the code does not validate. The witness is that of
     * {@link SequencerClient.submitAttestAsSeller}.
     */
    async submitAttestByWalletCode(args: {
        role: "Seller" | "Buyer";
        target: Commitment;
        clauseId: Hex;
        stage: number;
        contentRef: Hex;
        authorization: Hex;
        clauseDataHash: Hex;
        inclusionProof: Hex[];
    }): Promise<SubmitResult> {
        return this.submit({
            type: "AttestByWalletCode",
            role: args.role,
            target: toSequencerCommitment(args.target),
            clause_id: args.clauseId,
            stage: args.stage,
            content_ref: args.contentRef,
            authorization: args.authorization,
            proof: attestationWitness(args),
        });
    }

    /**
     * The relay's state and what it proves for: the chain, the batch verifier
     * and the guest fingerprint. Refuses an answer that lacks any of the
     * three or speaks another wire format version
     * ({@link parseSequencerStatus}).
     */
    async status(): Promise<SequencerStatus> {
        const res = await this._fetch(`${this.url}/status`, {
            method: "GET",
            headers: { "Accept": "application/json" },
        });
        if (!res.ok) {
            await res.body?.cancel().catch(() => {});
            throw new SequencerError(
                `Status request failed: ${res.statusText}`,
                res.status,
            );
        }
        return parseSequencerStatus(await readSequencerJson<unknown>(res), res.status);
    }

    /**
     * The operator's terms for a commit at the latest base fee: the account
     * to grant the allowance to and the most an order's share of the gas
     * comes to. A relay whose operator configured no payment refuses, and
     * takes no commit.
     */
    async quote(): Promise<SequencerQuote> {
        const res = await this._fetch(`${this.url}/quote`, {
            method: "GET",
            headers: { "Accept": "application/json" },
        });
        if (!res.ok) throw await sequencerRefusal(res);
        return parseSequencerQuote(await readSequencerJson<unknown>(res), res.status);
    }

    /** Check if the sequencer is reachable (returns true/false, never throws). */
    async isAvailable(): Promise<boolean> {
        try {
            const res = await this._fetch(`${this.url}/status`, {
                method: "GET",
                signal: AbortSignal.timeout(3000),
            });
            return res.ok;
        } catch {
            return false;
        }
    }

    /**
     * Convert a typed SequencerOp to the Rust serde enum format.
     * Rust expects: { "Commit": { commitment, buyer_sig, seller_sig } }
     */
    static toRustEnum(op: SequencerOp): Record<string, unknown> {
        const { type: tag, ...fields } = op;
        return { [tag]: fields };
    }
}

// ── Error type ──────────────────────────────────────────────────────────────

export class SequencerError extends Error {
    constructor(
        message: string,
        public readonly statusCode: number,
    ) {
        super(message);
        this.name = "SequencerError";
    }
}
