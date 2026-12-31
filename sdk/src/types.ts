/**
 * @figaro-protocol/sdk — Types
 *
 * Domain types for the Figaro protocol. No runtime dependencies — pure type
 * definitions plus the two dependency-free hex shape predicates.
 */

import type { ResolutionUniverse } from "./events.js";

// ── Hex-branded type (matches viem's convention) ────────────────────────────

export type Hex = `0x${string}`;
export type Address = `0x${string}`;

// ── Hex shape predicates (the ONE home for these regexes) ───────────────────

const BYTES32_HEX_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS_HEX_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES_HEX_RE = /^0x([0-9a-fA-F]{2})*$/;

/** True for a 32-byte hex string (`0x` + 64 hex chars) — order hashes,
 *  process ids, content fingerprints, process design hashes. */
export function isBytes32Hex(value: unknown): value is Hex {
    return typeof value === "string" && BYTES32_HEX_RE.test(value);
}

/** True for a 20-byte hex string (`0x` + 40 hex chars) — an EVM address
 *  (shape only; no checksum verification). */
export function isAddressHex(value: unknown): value is Address {
    return typeof value === "string" && ADDRESS_HEX_RE.test(value);
}

/** True for `0x` followed by whole bytes of hex, possibly none: the form of
 *  code, of a call's data and of content. */
export function isBytesHex(value: unknown): value is Hex {
    return typeof value === "string" && BYTES_HEX_RE.test(value);
}

/** Two hex values (addresses, hashes, keys, ids) are the same, whatever the
 *  case of their digits or of the `0x` prefix. A missing value equals nothing,
 *  itself included: a check that compares a value it never received fails
 *  instead of passing or throwing. Shape is not checked; that is the
 *  predicates' job above. */
export function hexEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
}

/** Two byte arrays hold the same bytes. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** A `JSON.stringify` replacer that writes a bigint as its decimal string,
 *  which JSON has no number for. Reading one back is the reader's job: the
 *  text does not say which strings were bigints. */
export function bigintAsDecimal(_key: string, value: unknown): unknown {
    return typeof value === "bigint" ? value.toString() : value;
}

/** The bigint grammar: a plain decimal integer, optionally negative.
 *  Deliberately TIGHTER than bare `BigInt()` (which coerces `""`, `"0x10"`,
 *  and padded whitespace) — the published format's contract is "decimal
 *  string" (`clause-spec.schema.json`, a field's `type`), so a reader's tool
 *  in any language applies the same grammar. */
const DECIMAL_INTEGER_RE = /^-?[0-9]+$/;

/** True for an integer written as a decimal string (`"-12"`, `"0"`); never
 *  a number, never hex, never a leading plus or a fraction. */
export function isDecimalIntegerString(value: unknown): value is string {
    return typeof value === "string" && DECIMAL_INTEGER_RE.test(value);
}

/** The amount grammar: a non-negative decimal in whole units of a token,
 *  with an optional fraction (`"180"`, `"0.25"`). TIGHTER than viem's
 *  `parseUnits`, which also takes `""`, `"."`, `".5"`, `"5."` and a sign. A
 *  catalog item's price is published in this grammar, so a reader's tool in
 *  any language applies the same one. No grouping separator and no exponent:
 *  `"1,000"` and `"1e3"` are refused, never read as 1000. */
const DECIMAL_AMOUNT_RE = /^[0-9]+(\.[0-9]+)?$/;

/** True for an amount written in the amount grammar. The shape only: how
 *  many fraction digits a token holds is its `decimals()`, read where the
 *  amount is priced (`resolveSubOrderPricing`). */
export function isDecimalAmountString(value: unknown): value is string {
    return typeof value === "string" && DECIMAL_AMOUNT_RE.test(value);
}

/** True for a plain object read from JSON: an object that is not `null` and
 *  not an array (a class instance passes too, as `typeof` reads it). */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True for a 65-byte signature as 0x hex: r, s and v. */
export function isSignature65Hex(value: unknown): value is Hex {
    return typeof value === "string" && /^0x[0-9a-fA-F]{130}$/.test(value);
}

/** True for a quantity written as text: digits, in decimal or 0x hex. */
export function isQuantityString(value: unknown): value is string {
    return typeof value === "string" && /^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value);
}

/** The order the chain emitted two events in: block, then the log's index in
 *  it. An event whose source carried no index keeps its place in the input. */
export function compareChainOrder(a: ChainPosition, b: ChainPosition): number {
    const ab = BigInt(a.blockNumber ?? 0);
    const bb = BigInt(b.blockNumber ?? 0);
    if (ab !== bb) return ab < bb ? -1 : 1;
    return (a.logIndex ?? 0) - (b.logIndex ?? 0);
}

/** Where an event stands on the chain, as a log or a parsed event carries it. */
export interface ChainPosition {
    blockNumber: bigint | number | null;
    logIndex?: number | null;
}

/** The short text of a thrown value: an error's message, or the value itself. */
export function errorMessage(thrown: unknown): string {
    return thrown instanceof Error ? thrown.message : String(thrown);
}

// ── Order state ─────────────────────────────────────────────────────────────

export enum OrderState {
    Active = 0,
    Resolved = 1,
}

/** Whether an order's bonds are still held: neither its own resolution nor its
 *  process's was read. The one rule for every reader of an order's figures. */
export function isOrderOpen(order: { state: OrderState; processResolved?: boolean }): boolean {
    return order.state === OrderState.Active && order.processResolved !== true;
}

// ── On-chain order (reconstructed from events) ──────────────────────────────

export interface Order {
    /** bytes32 commitment hash (content-addressed from EIP-712 struct). */
    orderHash: Hex;
    /** bytes32 process identifier. */
    processId: Hex;
    buyer: Address;
    seller: Address;
    token: Address;
    payment: bigint;
    runningTotal: bigint;
    checkoutHash: Hex;
    /** Salt from the commitment (for full reconstruction at resolution). */
    salt: bigint;
    /** commitDeadline from the commitment (for full reconstruction at resolution). */
    commitDeadline: bigint;
    state: OrderState;
    /** Block number when committed. */
    blockNumber: number;
    /** The commit's log index in that block, when its event carried it. */
    logIndex?: number;
    /** True once the process's `ProcessResolved` was read. A process resolves
     *  every order at once, so the order is closed even where its own
     *  `OrderResolved` was not read and `state` still says Active. */
    processResolved?: boolean;
    /** Set when resolved. */
    sellerPayout?: bigint;
    /** Set when resolved. */
    buyerPayout?: bigint;
    /** The path whose contract emitted the order's `OrderCommitted`:
     *  "direct" for `FigaroCore`, "batch" for `FigaroBatchVerifier`. Derived
     *  from the emitter's address by a reader that fetched each emitter
     *  apart (`FigaroContext.sync`); absent where the events were folded
     *  without their emitter. */
    path?: ResolutionUniverse;
}

// ── Process (aggregated from orders) ────────────────────────────────────────

/**
 * A process aggregated from its orders. `rootBuyer` is the process-level
 * resolver — the one party who can call `resolveProcess` (FigaroCore star shape).
 * This field is deliberately NOT named `buyer`: `Commitment.buyer` / `Order.buyer`
 * is the per-order party, and on a root order the two coincide. Filtering
 * processes on `p.buyer` silently matches nothing — use `p.rootBuyer`.
 */
export interface Process {
    processId: Hex;
    rootBuyer: Address;
    token: Address;
    runningTotal: bigint;
    orders: Map<Hex, Order>;
    resolved: boolean;
    /** The path the process runs on, read from the emitter of its first
     *  commit, as for `Order.path`. The two paths share no state, so every
     *  order of one process is on that one path. */
    path?: ResolutionUniverse;
    /** The batch verifier that holds a process on the batch path: the one
     *  that emitted its first commit, which is the deployment's live verifier
     *  or one it replaced (`FigaroAddresses.retiredBatchVerifiers`). A
     *  process's acts are signed for it and land there. Set by a reader that
     *  fetched each verifier apart (`FigaroContext.sync`). */
    batchVerifier?: Address;
}

// ── Parsed event types ──────────────────────────────────────────────────────

export interface OrderCommittedEvent {
    orderHash: Hex;
    processId: Hex;
    buyer: Address;
    seller: Address;
    token: Address;
    payment: bigint;
    runningTotal: bigint;
    checkoutHash: Hex;
    salt: bigint;
    commitDeadline: bigint;
    blockNumber: number;
    /** The log's index in its block, when the source log carries it. */
    logIndex?: number;
    /** The commit transaction — its receipt carries any funding legs
     *  (`readFundingLegs`, `@figaro-protocol/sdk/derive`). */
    transactionHash: Hex | null;
}

export interface OrderResolvedEvent {
    orderHash: Hex;
    processId: Hex;
    sellerPayout: bigint;
    buyerPayout: bigint;
    blockNumber: number;
    /** The log's index in its block, when the source log carries it
     *  (`parseOrderResolvedLogs` sets it). */
    logIndex?: number;
    /** The resolving transaction, when the source log carries it. */
    transactionHash?: Hex | null;
}

export interface ProcessResolvedEvent {
    processId: Hex;
    buyer: Address;
    orderCount: bigint;
    blockNumber: number;
    /** The log's index in its block, when the source log carries it
     *  (`parseProcessResolvedLogs` sets it). */
    logIndex?: number;
    /** The resolving transaction, when the source log carries it. */
    transactionHash?: Hex | null;
}

export interface AttestationEvent {
    orderHash: Hex;
    processId: Hex;
    attester: Address;
    clauseId: Hex;
    stage: number;
    contentRef: Hex;
    blockNumber: number;
    /** The log's index in its block, when the source log carries it. */
    logIndex?: number;
    /** The transaction that emitted the log; set when the source log
     *  carries it, else null. */
    transactionHash: Hex | null;
}

// ── Discovery: registry events (the registry families) ───────────────────────
//
// Parallel to the core process events above. A cold-start agent folds these to
// learn what clauses, members, agreements and process designs EXIST — the registries are the
// network's catalog. Every event carries `logIndex` because member liveness
// is order-dependent within a block (see DiscoveryGraph), unlike the core
// process events whose block-ordering suffices.

/** The list of keys' `Registered`. `clauseKey` is the clause's identity,
 *  `keccak256` of the canonical spec without `block` (`computeClauseKey`). */
export interface ClauseRegisteredEvent {
    clauseKey: Hex;
    contentURI: string;
    registeredBy: Address;
    blockNumber: number;
    logIndex: number;
    /** Set when the source log carries it. */
    transactionHash: Hex | null;
}

/** The list of keys' `WithdrawalRequested`, keyed by the same clause key. */
export interface ClauseWithdrawnEvent {
    clauseKey: Hex;
    registeredBy: Address;
    blockNumber: number;
    logIndex: number;
}

/** MembersRegistry `MemberRegistered` OR `MemberProfileUpdated` — one shape, the
 *  `updated` flag distinguishing them. Current metadataURI = most-recent of the
 *  two for an address. */
export interface MemberRegisteredEvent {
    member: Address;
    metadataURI: string;
    /** false = MemberRegistered; true = MemberProfileUpdated. */
    updated: boolean;
    blockNumber: number;
    logIndex: number;
    /** Set when the source log carries it. */
    transactionHash: Hex | null;
}

/** MembersRegistry `MemberWithdrawalRequested` — the DE-SURFACING event, not
 *  `MemberWithdrawn`. Requesting clears the dedup guard immediately (the deposit
 *  stays locked for the cooldown), so this is what removes a member from the live
 *  set; a later re-registration re-surfaces them. */
export interface MemberWithdrawalRequestedEvent {
    member: Address;
    blockNumber: number;
    logIndex: number;
}

/** The list of keys' `Registered`. Identity IS
 *  `processDesignHash`; the human slug is derived off-chain
 *  (`deriveProcessDesignSlug`). */
export interface ProcessDesignRegisteredEvent {
    processDesignHash: Hex;
    registeredBy: Address;
    contentURI: string;
    blockNumber: number;
    logIndex: number;
    /** Set when the source log carries it. */
    transactionHash: Hex | null;
}

/** The list of keys' `WithdrawalRequested` — keyed by `processDesignHash` directly. */
export interface ProcessDesignWithdrawnEvent {
    processDesignHash: Hex;
    registeredBy: Address;
    blockNumber: number;
    logIndex: number;
}

/** The list of keys' `Registered`. Identity IS `agreementHash`
 *  (`agreementHashOf`, the merkle root over the clauses composed for one
 *  agreement). */
export interface AgreementRegisteredEvent {
    agreementHash: Hex;
    registeredBy: Address;
    contentURI: string;
    blockNumber: number;
    logIndex: number;
    /** Set when the source log carries it. */
    transactionHash: Hex | null;
}

/** The list of keys' `WithdrawalRequested` — keyed by `agreementHash` directly. */
export interface AgreementWithdrawnEvent {
    agreementHash: Hex;
    registeredBy: Address;
    blockNumber: number;
    logIndex: number;
}

// ── Discovery: live views (deposit-withdrawn entries filtered out) ─────────
//
// What `getClauses/getMembers/getProcessDesigns` return: the LIVE-staked set, each
// a pointer (contentURI/metadataURI) the consumer hydrates from IPFS itself —
// the SDK stays viem-only and never fetches off-chain documents.

export interface RegisteredClause {
    /** The clause key — `keccak256` of the canonical bytes of the spec at
     *  `contentURI` without its top-level `block` (`computeClauseKey`); a
     *  reader verifies the fetched spec against it (`anchorClauseSpec`). */
    clauseKey: Hex;
    contentURI: string;
    registeredBy: Address;
    /** True once the registrant asked for the stake back (`WithdrawalRequested`). */
    stakeWithdrawn: boolean;
}

export interface RegisteredMember {
    member: Address;
    /** Current metadataURI — most-recent `MemberRegistered`/`MemberProfileUpdated`. */
    metadataURI: string;
}

export interface RegisteredProcessDesign {
    processDesignHash: Hex;
    registeredBy: Address;
    contentURI: string;
}

export interface AgreementBinding {
    /** The agreement hash — `agreementHashOf` of the pinned document at
     *  `contentURI`; a reader verifies the fetched document against it
     *  (`anchorRegisteredAgreement`). */
    agreementHash: Hex;
    contentURI: string;
    registeredBy: Address;
    /** The block the `Registered` event landed in — the event
     *  carries no timestamp; `bindings(agreementHash).registeredAt` holds the
     *  chain time. */
    registeredAt: number;
    /** True once the registrant asked for the stake back (`WithdrawalRequested`). */
    stakeWithdrawn: boolean;
}



// ── EIP-712 commitment type (unified — matches CommitmentTypes.sol) ─────────

export interface Commitment {
    processId: Hex;
    buyer: Address;
    seller: Address;
    token: Address;
    payment: bigint;
    runningTotal: bigint;
    checkoutHash: Hex;
    salt: bigint;
    commitDeadline: bigint;
}

export interface EIP712Domain {
    name: "FigaroCore";
    version: "3";
    chainId: number;
    verifyingContract: Address;
}

// ── Contract addresses configuration ────────────────────────────────────────

export interface FigaroAddresses {
    core: Address;
    token?: Address;
    attestationCoordinator?: Address;
    /** KeyRegistry — the one list of keys: clauses, agreements and process
     *  designs, each entry under its kind (`CLAUSE_KIND`, `AGREEMENT_KIND`,
     *  `PROCESS_DESIGN_KIND`). */
    keyRegistry?: Address;
    membersRegistry?: Address;
    /** FigaroBatchVerifier — the batch path: resolves a proven batch of commits, resolutions and attestations. */
    batchVerifier?: Address;
    /** Batch verifiers this deployment replaced. A verifier accepts proofs for
     *  one program key for good, so a new program is a new verifier, and the
     *  processes committed through the earlier one stay there until their
     *  buyers resolve them. Every reader reads these beside `batchVerifier`;
     *  no new process is begun through them. */
    retiredBatchVerifiers?: readonly Address[];
    /** WitnessSwapAndCommitCoordinator — off-protocol multi-token bond funding via Permit2 witness + swap + commit. */
    witnessSwapAndCommitCoordinator?: Address;
    /** The DAO's multisig treasury. */
    daoTreasury?: Address;
}

/** The key names a PUBLISHED DEPLOYMENT RECORD uses (`deployments/<chainId>.json`).
 *  The record names what Figaro's deploy deployed: the chain, Figaro's own
 *  contracts, the block of the deploy, the program key its batch verifier
 *  pins and the DAO's treasury. It names no contract Figaro
 *  did not deploy and no endpoint: a swap coordinator's router and Permit2 are
 *  read from the coordinator (`readSwapCoordinatorContracts`), and a reader
 *  brings its own endpoint.
 *  The keys are NOT the `FigaroAddresses` field names — `figaroCore` vs `core`,
 *  `tokenAddress` vs `token` — so a record spread verbatim into an SDK call
 *  yields undefined contract addresses. Map it through
 *  `addressesFromDeploymentRecord` instead. Core reads require only the five —
 *  `figaroCore`, `tokenAddress`, `attestationCoordinator`, `keyRegistry`,
 *  `membersRegistry`. The rest are optional and pass through only when present. */
export interface FigaroDeploymentRecord {
    /** The chain the deployment is on. With `figaroCore` it is the
     *  deployment's identity: the pair every EIP-712 domain is bound to. */
    chainId?: number;
    figaroCore: Address;
    /** The guest fingerprint the batch verifier pins. */
    programVKey?: `0x${string}`;
    /** The block the deploy read just before broadcasting: an event scan of
     *  this deployment starts here. */
    deploymentBlock?: number;
    tokenAddress?: Address;
    attestationCoordinator?: Address;
    keyRegistry?: Address;
    membersRegistry?: Address;
    batchVerifier?: Address;
    /** The batch verifiers a verifier-only redeploy replaced
     *  (`scripts/deploy-sepolia.sh`, `VERIFIER_ONLY`). */
    retiredBatchVerifiers?: readonly Address[];
    witnessSwapAndCommitCoordinator?: Address;
    daoTreasury?: Address;
}

/** Map a published deployment record to the SDK's `FigaroAddresses` — the
 *  ONE place the two vocabularies meet. Throws when `figaroCore` is absent:
 *  nothing works without the FigaroCore address, and a silent undefined here
 *  surfaces later as an opaque transport error. */
export function addressesFromDeploymentRecord(record: FigaroDeploymentRecord): FigaroAddresses {
    if (!record.figaroCore) {
        throw new Error("Deployment record has no figaroCore address — not a Figaro deployment record?");
    }
    return {
        core: record.figaroCore,
        ...(record.tokenAddress ? { token: record.tokenAddress } : {}),
        ...(record.attestationCoordinator ? { attestationCoordinator: record.attestationCoordinator } : {}),
        ...(record.keyRegistry ? { keyRegistry: record.keyRegistry } : {}),
        ...(record.membersRegistry ? { membersRegistry: record.membersRegistry } : {}),
        ...(record.batchVerifier ? { batchVerifier: record.batchVerifier } : {}),
        ...(record.retiredBatchVerifiers?.length ? { retiredBatchVerifiers: record.retiredBatchVerifiers } : {}),
        ...(record.witnessSwapAndCommitCoordinator ? { witnessSwapAndCommitCoordinator: record.witnessSwapAndCommitCoordinator } : {}),
        ...(record.daoTreasury ? { daoTreasury: record.daoTreasury } : {}),
    };
}

// ── Bond breakdown ──────────────────────────────────────────────────────────

export interface BondBreakdown {
    /** Seller bond = 2× runningTotal. */
    sellerBond: bigint;
    /** Buyer bond = 2× payment. */
    buyerBond: bigint;
    /** Total locked capital for this order. */
    totalLocked: bigint;
}

export interface ResolutionBreakdown {
    /** Seller receives: payment + sellerBond. */
    sellerPayout: bigint;
    /** Buyer receives: buyerBond - payment = payment (net: paid for value received). */
    buyerPayout: bigint;
    /** Net transfer from buyer to seller. */
    netTransfer: bigint;
}

// ── Agent context (the JSON briefing an agent receives) ─────────────────────

export interface AgentProcessContext {
    processId: Hex;
    rootBuyer: Address;
    token: Address;
    runningTotal: bigint;
    activeOrderCount: number;
    resolved: boolean;
    orders: AgentOrderContext[];
    /** The path the process runs on (`Process.path`), where the reader knew it. */
    path?: ResolutionUniverse;
}

export interface AgentOrderContext {
    orderHash: Hex;
    buyer: Address;
    seller: Address;
    payment: bigint;
    runningTotal: bigint;
    state: "Active" | "Resolved";
}
