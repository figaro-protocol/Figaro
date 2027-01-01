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
 *  (shape only; no checksum verification). The scripts that run without a built
 *  SDK have the same test in `scripts/same-hex.mjs`. */
export function isAddressHex(value: unknown): value is Address {
    return typeof value === "string" && ADDRESS_HEX_RE.test(value);
}

/** True for `0x` followed by whole bytes of hex, possibly none: the form of
 *  code, of a call's data and of content. */
export function isBytesHex(value: unknown): value is Hex {
    return typeof value === "string" && BYTES_HEX_RE.test(value);
}

const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;

/** True for a quantity as JSON-RPC writes one (a chain id, a block number):
 *  `0x` and one hex digit or more, an odd count included. Bytes are
 *  `isBytesHex`'s. */
export function isHexQuantity(value: unknown): value is Hex {
    return typeof value === "string" && HEX_QUANTITY_RE.test(value);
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

/** The state to name an order by: Active while it is open (`isOrderOpen`), and
 *  Resolved otherwise. `Order.state` alone says only whether the order's own
 *  `OrderResolved` was read. */
export function orderStateOf(order: Parameters<typeof isOrderOpen>[0]): OrderState {
    return isOrderOpen(order) ? OrderState.Active : OrderState.Resolved;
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
    /** True once the process is known resolved (`Process.resolved`). A process
     *  resolves every order at once, so the order is closed even where its own
     *  `OrderResolved` was not read and `state` still says Active. */
    processResolved?: boolean;
    /** `Process.resolutionUnread` of the order's process, where it is true. */
    processResolutionUnread?: boolean;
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
    /** True once the process's `ProcessResolved` or the `OrderResolved` of any
     *  of its orders was read: both contracts resolve every order of a process
     *  in one call, so one order's event proves the process resolved. */
    resolved: boolean;
    /** True where the process is known resolved by an order's event alone:
     *  its own `ProcessResolved` is missing from the logs read. */
    resolutionUnread?: boolean;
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

/** Does `value` hold a UTF-16 surrogate that is not half of a pair? */
export function hasLoneSurrogate(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code < 0xd800 || code > 0xdfff) continue;
        if (code >= 0xdc00) return true;
        const next = value.charCodeAt(i + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
        i++;
    }
    return false;
}
