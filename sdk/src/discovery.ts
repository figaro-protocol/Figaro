/**
 * @figaro-protocol/sdk — Discovery Reconstructor
 *
 * The cold-start half of an agent's state. Where `state.ts`/`Topology`
 * reconstructs the processes an agent is ALREADY in, this module reconstructs
 * what EXISTS on the network — the registry families a fresh-key agent has
 * never seen: clauses, members, agreements, process designs.
 *
 * It is a PARALLEL family, deliberately not folded into `Topology`: the
 * registries have no on-chain edges among themselves or to FigaroCore
 * (separation-of-concerns doctrine — each family its own anchor and its own
 * reducer). `DiscoveryGraph` mirrors `Topology`'s shape (applyEvents +
 * getters) so the two read the same way without knowing about each other.
 *
 * Surfacing derives from the LIVE stake (the registries' staked-intent model):
 * an entry whose stake has been withdrawn is de-surfaced. The families
 * withdraw differently, and the reducer honors each:
 *   - clauses/agreements/process-designs — binding permanent, withdraw terminal ⇒
 *     set-difference (a withdrawn agreement stays readable by key, so a
 *     process design composed from it keeps hydrating: `getAgreementBinding`).
 *   - members — requesting withdrawal clears the guard and allows re-registration
 *     ⇒ the live state is order-dependent; the most-recent lifecycle event per
 *     address wins. De-surfacing is the REQUEST, not the later ETH release.
 *
 * Every returned entry is a POINTER (contentURI/metadataURI). Hydrating the
 * pinned document from IPFS is the consumer's job — the SDK is viem-only.
 */

import { hexEqual, type ChainPosition, compareChainOrder, isPlainRecord } from "./types.js";
import { type PublicClient, type Log } from "viem";
import { KEY_REGISTRY_ABI, MEMBERS_REGISTRY_ABI, CLAUSE_KIND, AGREEMENT_KIND, PROCESS_DESIGN_KIND } from "./abis.js";
import { decodeLogs, fetchLogsChunked } from "./events.js";
import type {
    Hex,
    Address,
    FigaroAddresses,
    ClauseRegisteredEvent,
    ClauseWithdrawnEvent,
    MemberRegisteredEvent,
    MemberWithdrawalRequestedEvent,
    ProcessDesignRegisteredEvent,
    ProcessDesignWithdrawnEvent,
    AgreementRegisteredEvent,
    AgreementWithdrawnEvent,
    RegisteredClause,
    RegisteredMember,
    RegisteredProcessDesign,
    AgreementBinding,
} from "./types.js";
import { canonicalContentHash, canonicalize } from "./agreement.js";
import { strippedKeyPath } from "./safeJson.js";

// ── Clause key ───────────────────────────────────────────────────────────────

/** The protocol half of a spec: the document without its top-level `block`.
 *  A value that is not a plain object is returned as it is.
 *
 *  Throws when the protocol half carries a `__proto__`, `constructor` or
 *  `prototype` key at any depth. Every reader parses a fetched spec with
 *  those keys stripped (`strippingReviver`, `anchorClauseSpec`), so a key
 *  computed over them is one no reader anchors: the clause would be
 *  registered and never read. Refusing here refuses it where a registrant
 *  computes the key or the preimage, before anything is pinned or sent; a
 *  spec without those keys hashes exactly as before. */
function protocolHalf(spec: unknown): unknown {
    if (!isPlainRecord(spec)) return spec;
    const half = Object.fromEntries(Object.entries(spec).filter(([name]) => name !== "block"));
    const stripped = strippedKeyPath(half);
    if (stripped !== null) {
        throw new Error(
            `clause spec carries the key ${stripped}: readers parse a spec with __proto__, constructor and prototype keys stripped, so no reader would anchor its clause key`,
        );
    }
    return half;
}

/**
 * The bytes a clause key hashes: the canonical serialization
 * (`canonicalize`) of the spec without its top-level `block`. They cover
 * `clauseId`, `version`, `title`, `description`, `fields`, `stages` and every
 * other top-level attribute; `block` is presentation, which any frontend may
 * replace. A reader that fetched a spec recomputes its key from these bytes.
 */
export function clauseKeyPreimage(spec: unknown): string {
    return canonicalize(protocolHalf(spec));
}

/**
 * The on-chain clause key: `keccak256` of `clauseKeyPreimage(spec)` — the key
 * the list of keys' `register` takes and every leaf and attestation is
 * keyed by. A clause IS the protocol half of its spec: a reader
 * verifies a fetched spec by parsing it, dropping `block`, canonicalizing and
 * hashing (`anchorClauseSpec`), so the bytes pinned may carry any `block` and
 * any byte form. The spec's `clauseId` and `version` are words inside the
 * document; they reach the key only as bytes, like every other attribute.
 */
export function computeClauseKey(spec: unknown): Hex {
    return canonicalContentHash(protocolHalf(spec));
}

// ── Log decoders ─────────────────────────────────────────────────────────────

/** The list of keys' events of one kind, by key. Every kind is one stream from
 *  one address; the kind is an indexed topic of each event, so one decoder
 *  keeps the entries of the kind it is asked for and drops every other. */
export interface KeyRegistryEvents {
    registered: { key: Hex; registeredBy: Address; contentURI: string; blockNumber: number; logIndex: number; transactionHash: Hex | null }[];
    withdrawn: { key: Hex; registeredBy: Address; blockNumber: number; logIndex: number }[];
}

export function parseKeyRegistryLogs(logs: Log[], kind: Hex): KeyRegistryEvents {
    const ofKind = decodeLogs(logs, KEY_REGISTRY_ABI).filter((d) => hexEqual(String(d.args.kind), kind));
    return {
        registered: ofKind.filter((d) => d.eventName === "Registered").map((d) => ({
            key: d.args.key as Hex,
            registeredBy: d.args.registeredBy as Address,
            contentURI: d.args.contentURI as string,
            ...d.at,
        })),
        withdrawn: ofKind.filter((d) => d.eventName === "DepositWithdrawn").map((d) => ({
            key: d.args.key as Hex,
            registeredBy: d.args.registeredBy as Address,
            blockNumber: d.at.blockNumber,
            logIndex: d.at.logIndex,
        })),
    };
}

export interface ClauseRegistryEvents {
    registered: ClauseRegisteredEvent[];
    withdrawn: ClauseWithdrawnEvent[];
}

/** The list of keys' entries of `CLAUSE_KIND`: the clauses, by clause key. */
export function parseClauseRegistryLogs(logs: Log[]): ClauseRegistryEvents {
    const { registered, withdrawn } = parseKeyRegistryLogs(logs, CLAUSE_KIND);
    return {
        registered: registered.map(({ key, ...rest }) => ({ clauseKey: key, ...rest })),
        withdrawn: withdrawn.map(({ key, ...rest }) => ({ clauseKey: key, ...rest })),
    };
}

export interface MembersRegistryEvents {
    registered: MemberRegisteredEvent[];
    withdrawn: MemberWithdrawalRequestedEvent[];
}

export function parseMembersRegistryLogs(logs: Log[]): MembersRegistryEvents {
    const decoded = decodeLogs(logs, MEMBERS_REGISTRY_ABI);
    // De-surfacing is at REQUEST, not at claim: the member leaves the
    // surface the moment they ask to, while the deposit stays locked for the
    // cooldown. Folding `MemberWithdrawn` instead would keep a departed
    // member visible for the whole cooldown.
    return {
        registered: decoded.filter((d) => d.eventName === "MemberRegistered" || d.eventName === "MemberProfileUpdated").map((d) => ({
            member: d.args.member as Address,
            metadataURI: d.args.metadataURI as string,
            updated: d.eventName === "MemberProfileUpdated",
            ...d.at,
        })),
        withdrawn: decoded.filter((d) => d.eventName === "MemberWithdrawalRequested").map((d) => ({
            member: d.args.member as Address,
            blockNumber: d.at.blockNumber,
            logIndex: d.at.logIndex,
        })),
    };
}

export interface ProcessDesignRegistryEvents {
    registered: ProcessDesignRegisteredEvent[];
    withdrawn: ProcessDesignWithdrawnEvent[];
}

/** The list of keys' entries of `PROCESS_DESIGN_KIND`: the process designs, by `processDesignHash`. */
export function parseProcessDesignRegistryLogs(logs: Log[]): ProcessDesignRegistryEvents {
    const { registered, withdrawn } = parseKeyRegistryLogs(logs, PROCESS_DESIGN_KIND);
    return {
        registered: registered.map(({ key, ...rest }) => ({ processDesignHash: key, ...rest })),
        withdrawn: withdrawn.map(({ key, ...rest }) => ({ processDesignHash: key, ...rest })),
    };
}

export interface AgreementRegistryEvents {
    registered: AgreementRegisteredEvent[];
    withdrawn: AgreementWithdrawnEvent[];
}

/** The list of keys' entries of `AGREEMENT_KIND`: the registered agreements, by `agreementHash`. */
export function parseAgreementRegistryLogs(logs: Log[]): AgreementRegistryEvents {
    const { registered, withdrawn } = parseKeyRegistryLogs(logs, AGREEMENT_KIND);
    return {
        registered: registered.map(({ key, ...rest }) => ({ agreementHash: key, ...rest })),
        withdrawn: withdrawn.map(({ key, ...rest }) => ({ agreementHash: key, ...rest })),
    };
}

// ── Bulk fetch ───────────────────────────────────────────────────────────────

export interface DiscoveryEvents {
    clauseRegistered: ClauseRegisteredEvent[];
    clauseWithdrawn: ClauseWithdrawnEvent[];
    memberRegistered: MemberRegisteredEvent[];
    memberWithdrawn: MemberWithdrawalRequestedEvent[];
    processDesignRegistered: ProcessDesignRegisteredEvent[];
    processDesignWithdrawn: ProcessDesignWithdrawnEvent[];
    agreementRegistered: AgreementRegisteredEvent[];
    agreementWithdrawn: AgreementWithdrawnEvent[];
}


/**
 * Fetch registry events across the given block range: the list of keys once,
 * split by kind, and the members registry. Each degrades gracefully: a
 * registry whose address is unconfigured contributes nothing, so an agent
 * pointed at a partial deployment still discovers what it can.
 *
 * `chunkSize` overrides `DEFAULT_LOG_CHUNK_SIZE` for providers with a
 * different (or no) block-range cap — see `fetchLogsChunked` (events.ts).
 */
export async function fetchDiscoveryEvents(
    client: PublicClient,
    addresses: FigaroAddresses,
    fromBlock: bigint = 0n,
    toBlock: bigint | "latest" = "latest",
    chunkSize?: bigint,
): Promise<DiscoveryEvents> {
    const [keyLogs, seller] = await Promise.all([
        addresses.keyRegistry
            ? fetchLogsChunked(client, { address: addresses.keyRegistry, fromBlock, toBlock, chunkSize })
            : Promise.resolve([] as Log[]),
        addresses.membersRegistry
            ? fetchLogsChunked(client, { address: addresses.membersRegistry, fromBlock, toBlock, chunkSize }).then(parseMembersRegistryLogs)
            : Promise.resolve({ registered: [], withdrawn: [] } as MembersRegistryEvents),
    ]);
    const clause = parseClauseRegistryLogs(keyLogs);
    const processDesign = parseProcessDesignRegistryLogs(keyLogs);
    const agreement = parseAgreementRegistryLogs(keyLogs);

    return {
        clauseRegistered: clause.registered,
        clauseWithdrawn: clause.withdrawn,
        memberRegistered: seller.registered,
        memberWithdrawn: seller.withdrawn,
        processDesignRegistered: processDesign.registered,
        processDesignWithdrawn: processDesign.withdrawn,
        agreementRegistered: agreement.registered,
        agreementWithdrawn: agreement.withdrawn,
    };
}

// ── One-shot reconstruction ──────────────────────────────────────────────────

/**
 * Reconstruct the live discovery view from a batch of registry events.
 *
 * A seller's current `metadataURI` is EVENT-DERIVED — `MembersRegistry` exposes
 * `register`/`updateProfile`/`withdraw` and NO view returning a seller's current
 * profile URI. There is no on-chain getter for a profile; the event log is the
 * read path — verify an `updateProfile` landed by re-running discovery (re-fetch
 * events, reconstruct, read the seller's folded latest-wins `metadataURI`).
 */
export function reconstructDiscovery(events: DiscoveryEvents): DiscoveryGraph {
    const graph = new DiscoveryGraph();
    graph.applyEvents(events);
    return graph;
}

// ── Incremental discovery graph ──────────────────────────────────────────────

interface ClauseEntry {
    clause: RegisteredClause;
}

interface AgreementEntry {
    agreement: AgreementBinding;
}

interface ProcessDesignEntry {
    processDesign: RegisteredProcessDesign;
    withdrawn: boolean;
}

/** A member's most-recent lifecycle event, folded in chronological order. */
interface MemberEntry {
    member: Address;
    metadataURI: string;
    live: boolean;
    /** (block, logIndex) of the event that set this state — for latest-wins folding. */
    at: ChainPosition;
}

/**
 * Mutable discovery graph — the "shadow catalog" an agent maintains, sibling
 * to `Topology`. Incrementally updated as new registry events arrive.
 */
export class DiscoveryGraph {
    private readonly clauses = new Map<string, ClauseEntry>(); // key: lowercased clause key
    private readonly processDesigns = new Map<string, ProcessDesignEntry>(); // key: lowercased processDesignHash
    private readonly agreements = new Map<string, AgreementEntry>(); // key: lowercased agreement hash
    private readonly members = new Map<string, MemberEntry>(); // key: lowercased address

    /** Apply a batch of registry events (e.g. from fetchDiscoveryEvents). */
    applyEvents(events: DiscoveryEvents): void {
        this.applyClauseEvents(events.clauseRegistered, events.clauseWithdrawn);
        this.applyProcessDesignEvents(events.processDesignRegistered, events.processDesignWithdrawn);
        this.applyAgreementEvents(events.agreementRegistered ?? [], events.agreementWithdrawn ?? []);
        this.applyMemberEvents(events.memberRegistered, events.memberWithdrawn);
    }

    // ── Live views (deposit-withdrawn entries filtered out) ────────────────

    /** All live-staked clauses. */
    getClauses(): RegisteredClause[] {
        return [...this.clauses.values()].filter((e) => !e.clause.stakeWithdrawn).map((e) => e.clause);
    }

    /** All live-staked process designs. */
    getProcessDesigns(): RegisteredProcessDesign[] {
        return [...this.processDesigns.values()].filter((e) => !e.withdrawn).map((e) => e.processDesign);
    }

    /** All live-staked registered agreements — what a drawer offers for a
     *  new composition. */
    getAgreements(): AgreementBinding[] {
        return [...this.agreements.values()].filter((e) => !e.agreement.stakeWithdrawn).map((e) => e.agreement);
    }

    /** A single registered agreement by key; undefined if unknown or
     *  de-surfaced. */
    getAgreement(agreementHash: Hex): AgreementBinding | undefined {
        const e = this.agreements.get(agreementHash.toLowerCase());
        return e && !e.agreement.stakeWithdrawn ? e.agreement : undefined;
    }

    /** A registered agreement's binding by key WHATEVER its stake — the
     *  binding is never cleared, so hydration of a process design composed from a
     *  withdrawn agreement reads its `contentURI` here; `stakeWithdrawn` says
     *  whether it is still offered. Undefined only if never registered. */
    getAgreementBinding(agreementHash: Hex): AgreementBinding | undefined {
        return this.agreements.get(agreementHash.toLowerCase())?.agreement;
    }

    /** All live-staked members. */
    getMembers(): RegisteredMember[] {
        return [...this.members.values()]
            .filter((e) => e.live)
            .map((e) => ({ member: e.member, metadataURI: e.metadataURI }));
    }

    /** A single clause by its key; undefined if unknown or de-surfaced. */
    getClause(clauseKey: Hex): RegisteredClause | undefined {
        const e = this.clauses.get(clauseKey.toLowerCase());
        return e && !e.clause.stakeWithdrawn ? e.clause : undefined;
    }

    /** A single process design by processDesignHash; undefined if unknown or de-surfaced. */
    getProcessDesign(processDesignHash: Hex): RegisteredProcessDesign | undefined {
        const e = this.processDesigns.get(processDesignHash.toLowerCase());
        return e && !e.withdrawn ? e.processDesign : undefined;
    }

    /** A single member by address; undefined if unknown or de-surfaced. */
    getMember(member: Address): RegisteredMember | undefined {
        const e = this.members.get(member.toLowerCase());
        return e && e.live ? { member: e.member, metadataURI: e.metadataURI } : undefined;
    }

    // ── Internal event handlers ──────────────────────────────────────────────

    private applyClauseEvents(registered: ClauseRegisteredEvent[], withdrawn: ClauseWithdrawnEvent[]): void {
        for (const e of registered) {
            const key = e.clauseKey.toLowerCase();
            // Binding is permanent (registered[key] never cleared); a repeat is
            // impossible on-chain, so first-seen wins and later duplicates are ignored.
            if (!this.clauses.has(key)) {
                this.clauses.set(key, {
                    clause: {
                        clauseKey: e.clauseKey,
                        contentURI: e.contentURI,
                        registeredBy: e.registeredBy,
                        stakeWithdrawn: false,
                    },
                });
            }
        }
        for (const w of withdrawn) {
            const entry = this.clauses.get(w.clauseKey.toLowerCase());
            if (entry) entry.clause = { ...entry.clause, stakeWithdrawn: true }; // withdraw is terminal for a clause key
        }
    }

    private applyProcessDesignEvents(registered: ProcessDesignRegisteredEvent[], withdrawn: ProcessDesignWithdrawnEvent[]): void {
        for (const e of registered) {
            // processDesignHash is first-write-wins and permanent — first-seen wins.
            if (!this.processDesigns.has(e.processDesignHash.toLowerCase())) {
                this.processDesigns.set(e.processDesignHash.toLowerCase(), {
                    processDesign: {
                        processDesignHash: e.processDesignHash,
                        registeredBy: e.registeredBy,
                        contentURI: e.contentURI,
                    },
                    withdrawn: false,
                });
            }
        }
        for (const w of withdrawn) {
            const entry = this.processDesigns.get(w.processDesignHash.toLowerCase());
            if (entry) entry.withdrawn = true; // withdraw is terminal for a composition
        }
    }

    private applyAgreementEvents(registered: AgreementRegisteredEvent[], withdrawn: AgreementWithdrawnEvent[]): void {
        for (const e of registered) {
            const key = e.agreementHash.toLowerCase();
            // agreementHash is first-write-wins and permanent — first-seen wins.
            if (!this.agreements.has(key)) {
                this.agreements.set(key, {
                    agreement: {
                        agreementHash: e.agreementHash,
                        contentURI: e.contentURI,
                        registeredBy: e.registeredBy,
                        registeredAt: e.blockNumber,
                        stakeWithdrawn: false,
                    },
                });
            }
        }
        for (const w of withdrawn) {
            const entry = this.agreements.get(w.agreementHash.toLowerCase());
            if (entry) entry.agreement = { ...entry.agreement, stakeWithdrawn: true }; // withdraw is terminal for an agreement hash
        }
    }

    private applyMemberEvents(registered: MemberRegisteredEvent[], withdrawn: MemberWithdrawalRequestedEvent[]): void {
        // Members cycle: register → update → request withdrawal → re-register.
        // Liveness is whichever lifecycle event is most recent, so fold the two
        // streams together in (block, logIndex) order and let the latest win.
        // Note the second stream is `MemberWithdrawalRequested`, not
        // `MemberWithdrawn` — de-surfacing happens when the member asks to leave,
        // not when the cooldown finally releases their deposit.
        type LC = { member: Address; at: ChainPosition; live: boolean; metadataURI?: string };
        const timeline: LC[] = [
            ...registered.map((e) => ({
                member: e.member,
                at: { blockNumber: e.blockNumber, logIndex: e.logIndex },
                live: true,
                metadataURI: e.metadataURI,
            })),
            ...withdrawn.map((e) => ({
                member: e.member,
                at: { blockNumber: e.blockNumber, logIndex: e.logIndex },
                live: false,
            })),
        ];
        timeline.sort((a, b) => compareChainOrder(a.at, b.at));

        for (const e of timeline) {
            const key = e.member.toLowerCase();
            const existing = this.members.get(key);
            // Only advance state if this event is at-or-after the last one applied —
            // makes re-applying an overlapping batch idempotent.
            if (existing && compareChainOrder(e.at, existing.at) < 0) continue;
            if (e.live) {
                this.members.set(key, { member: e.member, metadataURI: e.metadataURI ?? "", live: true, at: e.at });
            } else {
                // Requesting withdrawal de-surfaces; keep the last metadataURI for
                // reference but mark dead.
                this.members.set(key, {
                    member: e.member,
                    metadataURI: existing?.metadataURI ?? "",
                    live: false,
                    at: e.at,
                });
            }
        }
    }
}
