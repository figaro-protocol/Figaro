/**
 * The registries' shapes: the events a registration and a withdrawal leave,
 * and the live entries `DiscoveryGraph` (`../discovery.ts`) folds from them.
 */

import type { Address, Hex } from "../types.js";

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
