/**
 * MembersRegistry event reader — the registries' half of the cached indexer.
 *
 * Reads the three surviving MembersRegistry events (registration, profile
 * update, withdrawal) and derives current member state from them. FigaroCore
 * order events (OrderCommitted/OrderResolved) live in FigaroCore indexer;
 * this module reads a REGISTRY, which is the registries' tier, not the Core's.
 *
 * Fetching goes through the cached indexer (`cachedGetLogsMulti`); DECODING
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
import { getAbiItem } from "viem";
import {
    parseMembersRegistryLogs,
    reconstructDiscovery,
    type DiscoveryGraph,
    type MembersRegistryEvents,
    type MemberRegisteredEvent,
} from "@figaro-protocol/sdk";
import { MEMBERS_REGISTRY_ABI, REGISTRY_CONTRACTS } from "@/lib/registries/contracts";
import { cachedGetLogsMulti } from "@/lib/core/indexer";
import { historyRead, type HistoryReadOptions } from "@/lib/core/eventCache";

// Event defs come from the canonical SDK ABI, like the clause/process-design readers.
const EV_MEMBER_REGISTERED = getAbiItem({ abi: MEMBERS_REGISTRY_ABI, name: "MemberRegistered" });
const EV_MEMBER_PROFILE_UPDATED = getAbiItem({ abi: MEMBERS_REGISTRY_ABI, name: "MemberProfileUpdated" });
// The DE-SURFACING event, deliberately NOT `MemberWithdrawn`. Withdrawal is two
// calls now: the request clears the guard immediately while the ETH stays locked
// for the cooldown, and the claim can land much later. Folding the claim here
// would keep a member who has already left showing as registered.
const EV_MEMBER_WITHDRAWAL_REQUESTED = getAbiItem({ abi: MEMBERS_REGISTRY_ABI, name: "MemberWithdrawalRequested" });

/** Fetch one event stream through the cache and decode it with the SDK parser.
 *  The cache stores the full log objects (data/topics survive the IDB
 *  round-trip), so the SDK's raw-log decoder runs directly over cached rows. */
async function fetchMemberEvents(
    chainId: number,
    event: Parameters<typeof cachedGetLogsMulti>[2]["event"],
    eventName: string,
    read: HistoryReadOptions = {},
) {
    if (!REGISTRY_CONTRACTS.membersRegistry) return { registered: [], withdrawn: [] };
    const logs = await cachedGetLogsMulti(chainId, [REGISTRY_CONTRACTS.membersRegistry], { event, eventName }, read);
    return parseMembersRegistryLogs(logs as unknown as Log[]);
}

/** All three streams through the cache, merged into the SDK's per-family
 *  event shape. The cache stays keyed per event; the SDK fold re-orders by
 *  (blockNumber, logIndex), so concatenation order carries no meaning. */
async function fetchAllMemberEvents(chainId: number, read: HistoryReadOptions = {}): Promise<MembersRegistryEvents> {
    const one = await historyRead(read);
    const [registered, profileUpdated, withdrawalRequested] = await Promise.all([
        fetchMemberEvents(chainId, EV_MEMBER_REGISTERED, "MemberRegistered", one),
        fetchMemberEvents(chainId, EV_MEMBER_PROFILE_UPDATED, "MemberProfileUpdated", one),
        fetchMemberEvents(chainId, EV_MEMBER_WITHDRAWAL_REQUESTED, "MemberWithdrawalRequested", one),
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

/** Each address's latest `MemberRegistered` event (a profile update is not
 *  one), by lower-cased address: the later block wins, and within one block
 *  the later log. */
function latestRegistrations(events: MembersRegistryEvents): Map<string, MemberRegisteredEvent> {
    const latest = new Map<string, MemberRegisteredEvent>();
    for (const r of events.registered) {
        if (r.updated) continue;
        const key = r.member.toLowerCase();
        const prev = latest.get(key);
        if (!prev || r.blockNumber > prev.blockNumber || (r.blockNumber === prev.blockNumber && r.logIndex > prev.logIndex)) {
            latest.set(key, r);
        }
    }
    return latest;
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
    return (await fetchMemberEvents(chainId, EV_MEMBER_REGISTERED, "MemberRegistered", read)).registered;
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
