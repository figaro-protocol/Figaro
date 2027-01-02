/**
 * MembersRegistry event reader — the registries' half of the cached indexer.
 *
 * Reads the three surviving MembersRegistry events (registration, profile
 * update, withdrawal) and derives current member state from them. FigaroCore
 * order events (OrderCommitted/OrderResolved) live in FigaroCore indexer;
 * this module reads a REGISTRY, which is the registries' tier, not the Core's.
 *
 * Fetching goes through the event cache (`cachedGetContractEvents`); DECODING
 * and the LIVENESS FOLD are the SDK's (`parseMembersRegistryLogs` +
 * `reconstructDiscovery` — the one parse and the one fold per family, in
 * (blockNumber, logIndex) order). The readers below are projections over
 * that fold, never a second fold.
 *
 * Lifecycle flags (deactivate/reactivate) and on-chain role tracking remain
 * stripped — availability is signal-by-availability, and there is no
 * categorization field at any layer (no archetype, no role, no serviceType).
 * What an address does is reconstructed from the events it has emitted
 * (registrations, clause attestations, signed commitments).
 */

import type { Address, Log } from "viem";
import {
    parseMembersRegistryLogs,
    reconstructDiscovery,
    type DiscoveryGraph,
    type MembersRegistryEvents,
    type MemberRegisteredEvent,
} from "@figaro-protocol/sdk";
import { MEMBERS_REGISTRY_ABI, getMembersRegistry } from "@/lib/registries/contracts";
import { cachedGetContractEvents, historyRead, type HistoryReadOptions } from "@/lib/core/eventCache";

// The DE-SURFACING event, deliberately NOT `MemberWithdrawn`. Withdrawal is two
// calls now: the request clears the guard immediately while the ETH stays locked
// for the cooldown, and the claim can land much later. Folding the claim here
// would keep a member who has already left showing as registered.
const DE_SURFACING_EVENT = "MemberWithdrawalRequested";

/** One event stream read through the cache and decoded with the SDK parser.
 *  The cache stores the full log objects (data/topics survive the IDB
 *  round-trip), so the SDK's raw-log decoder runs directly over cached rows. */
async function fetchMemberEvents(chainId: number, eventName: string, read: HistoryReadOptions = {}) {
    const address = getMembersRegistry();
    if (!address) return { registered: [], withdrawn: [] };
    const logs = await cachedGetContractEvents(chainId, { address, abi: MEMBERS_REGISTRY_ABI, eventName }, await historyRead(read));
    return parseMembersRegistryLogs(logs as unknown as Log[]);
}

/** All three streams through the cache, merged into the SDK's per-family
 *  event shape. The cache stays keyed per event; the SDK fold re-orders by
 *  (blockNumber, logIndex), so concatenation order carries no meaning. */
async function fetchAllMemberEvents(chainId: number, read: HistoryReadOptions = {}): Promise<MembersRegistryEvents> {
    const one = await historyRead(read);
    const [registered, profileUpdated, withdrawalRequested] = await Promise.all([
        fetchMemberEvents(chainId, "MemberRegistered", one),
        fetchMemberEvents(chainId, "MemberProfileUpdated", one),
        fetchMemberEvents(chainId, DE_SURFACING_EVENT, one),
    ]);
    return {
        registered: [...registered.registered, ...profileUpdated.registered],
        withdrawn: withdrawalRequested.withdrawn,
    };
}

/** The SDK's latest-lifecycle-event-wins liveness fold over the members
 *  family (the other registry families contribute nothing here — each
 *  family has its own reader). */
function foldMembers(events: MembersRegistryEvents): DiscoveryGraph {
    return reconstructDiscovery({
        clauseRegistered: [],
        clauseWithdrawn: [],
        memberRegistered: events.registered,
        memberWithdrawn: events.withdrawn,
        processDesignRegistered: [],
        processDesignWithdrawn: [],
        agreementRegistered: [],
        agreementWithdrawn: [],
    });
}

/** Each address's last row, by lower-cased address: the later block wins,
 *  and within one block the later log. */
export function latestRows<Row extends Pick<MemberRegisteredEvent, "member" | "blockNumber" | "logIndex">>(rows: readonly Row[]): Map<string, Row> {
    const latest = new Map<string, Row>();
    for (const row of rows) {
        const key = row.member.toLowerCase();
        const prev = latest.get(key);
        if (!prev || row.blockNumber > prev.blockNumber || (row.blockNumber === prev.blockNumber && row.logIndex > prev.logIndex)) {
            latest.set(key, row);
        }
    }
    return latest;
}

/** Each address's latest `MemberRegistered` event (a profile update is not
 *  one; `latestRows`). */
function latestRegistrations(events: MembersRegistryEvents): Map<string, MemberRegisteredEvent> {
    return latestRows(events.registered.filter((r) => !r.updated));
}

/** One registration the members registry holds, as its events fold it. */
export interface MemberRegistration {
    address: `0x${string}`;
    /** The live profile pointer (a profile update moves it), or the latest
     *  registration's pointer once the stake is withdrawn. */
    metadataURI: string;
    /** The block of the member's LATEST registration event. */
    blockNumber: bigint;
    /** The transaction of that registration, when the log carries it. */
    transactionHash: `0x${string}` | null;
    stakeWithdrawn: boolean;
}

/** The one fold of the members registry's events into one row per address
 *  that ever registered. The SDK's fold decides liveness and the live profile
 *  pointer; the block is the address's latest `MemberRegistered`
 *  (`latestRegistrations`). */
export function foldMemberRegistrations(events: MembersRegistryEvents): MemberRegistration[] {
    const liveUri = new Map(foldMembers(events).getMembers().map((m) => [m.member.toLowerCase(), m.metadataURI]));
    return Array.from(latestRegistrations(events), ([key, r]) => ({
        address: r.member,
        metadataURI: liveUri.get(key) ?? r.metadataURI,
        blockNumber: BigInt(r.blockNumber),
        transactionHash: r.transactionHash,
        stakeWithdrawn: !liveUri.has(key),
    }));
}

/** All `MemberRegistered` rows (SDK-decoded; `updated === false`), without the
 *  profile updates: a reader of a member's profile takes `getMemberRegistrations`. */
export async function getAllMemberRegistered(chainId: number, read: HistoryReadOptions = {}): Promise<MemberRegisteredEvent[]> {
    return (await fetchMemberEvents(chainId, "MemberRegistered", read)).registered;
}

/** What the registry holds, from one read: `rows`, every registration and
 *  every profile update, for a reader that asks which profile stood at a
 *  block; and `members`, the one fold of them (`foldMemberRegistrations`). */
export async function getMemberRegistrations(
    chainId: number,
    read: HistoryReadOptions = {},
): Promise<{ rows: MemberRegisteredEvent[]; members: MemberRegistration[] }> {
    const events = await fetchAllMemberEvents(chainId, read);
    return { rows: events.registered, members: foldMemberRegistrations(events) };
}

/**
 * Get the latest metadataURI for a specific member address.
 * Returns null if not currently registered (never registered, or withdrawn
 * after most recent registration).
 */
export async function getMemberMetadataURI(chainId: number, member: string, read: HistoryReadOptions = {}) {
    // `read.ownAct`: the read serves a party's own act (`HistoryReadOptions`).
    const graph = foldMembers(await fetchAllMemberEvents(chainId, read));
    return graph.getMember(member as Address)?.metadataURI ?? null;
}

/**
 * Full state for a single member, derived from events.
 * Returns null if the member has never registered or has left after
 * the most recent registration (the SDK fold's verdict). `registeredBlock`
 * backs the deposit lock-expiry computation and is projected from the
 * member's most recent `MemberRegistered` event; `metadataURI` is the
 * fold's current value (registration, or any subsequent ProfileUpdated).
 */
export async function getMemberState(
    chainId: number,
    member: string,
    read: HistoryReadOptions = {},
): Promise<{ metadataURI: string; registeredBlock: bigint | null } | null> {
    const events = await fetchAllMemberEvents(chainId, read);
    const live = foldMembers(events).getMember(member as Address);
    if (!live) return null;

    // The surviving registration's block. A block of 0 is no block: the SDK
    // parser coerces a log with no block number to 0.
    const regBlock = latestRegistrations(events).get(member.toLowerCase())?.blockNumber ?? 0;

    return {
        metadataURI: live.metadataURI,
        registeredBlock: regBlock > 0 ? BigInt(regBlock) : null,
    };
}
