"use client";

/**
 * useRpgfRewards — read + act on `RpgfMinter` (the designer rewards, the 600M).
 * The designer rewards: the minter and the counter read the Core and the
 * registries; no Core contract names them.
 *
 * THERE IS NOTHING TO POST AND NOTHING TO DISPUTE. `UsageCounter` counts each
 * seller of each resolved process as ONE count of the one process design its
 * first order names — a resolved order plus merkle inclusion of the
 * provenance leaf in the agreement both parties signed — once that seller's
 * member stake, and the process design's registration, have stood the
 * counter's seasoning time. A period's counts stop moving the moment it ends.
 * The minter then writes each closed period's allocation in order: a period
 * with counted use releases a fixed fraction (`1 / divisor`) of the florins
 * still in the reserve, and a period with none releases nothing. Each
 * designer of record is minted `allocation · tally / total`. The one act is `claim`.
 *
 * Every figure is read from the chain, or derived from what was read: the
 * open period from the counter's `genesis`, `periodLength` and the latest
 * block's time; each finalized period's sum released from its
 * `PeriodFinalized` event; a period not yet finalized from the SDK's walk of
 * the minter's own rule (`finalizeRpgfPeriods`) from the minter's present
 * `released`.
 * The wallet's process designs are DISCOVERED from the process registry's
 * event stream (keyed by registeredBy) — the same open-world read the minter's
 * `_isDesigner` performs on chain, never a bundled list.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import type { Abi } from "viem";
import { cachedGetContractEvents, openHistoryView, scanClient, type HistoryRead, type HistoryView } from "@/lib/core/eventCache";
import { getCoreEvents, walletOrders } from "@/lib/core/indexer";
import { OrderState } from "@/lib/core/store";
import { hexEqual } from "@/lib/shared/evm";
import {
    MEMBERS_REGISTRY_ABI,
    RPGF_MINTER_ABI,
    USAGE_COUNTER_ABI,
    finalizeRpgfPeriods,
    usageDeferral,
    type UsageDeferral,
} from "@figaro-protocol/sdk";
import { KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, REGISTRY_CONTRACTS } from "@/lib/registries/contracts";
import { getRpgfMinter, getUsageCounter } from "@/lib/rewards/contracts";
import { simulateWriteVerify, type ContractCall } from "@/lib/shared/contractWrite";
import { truncateHex } from "@/lib/shared/formatHex";
import { ABSENT, FAILED, PENDING, present, readNetwork, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";

type Hex = `0x${string}`;
const ZERO_HASH: Hex = `0x${"00".repeat(32)}`;

/** One process design the address is designer of record for, with the
 *  tally it carried in a given period: one count for each seller of each
 *  resolved process run from it, the figure the minter divides by. */
export interface RpgfProcessDesignAccrual {
    processDesignHash: Hex;
    /** The truncated hash: a process design has no name on the chain. */
    label: string;
    /** `tallyOf` — the one tally, path-blind. */
    tally: bigint;
    /** `claimed(period, processDesignHash)` — true once it has been claimed
     *  for the period. The minter rewards each process design once per period. */
    claimed: boolean;
}

export interface RpgfPeriodState {
    periodId: number;
    /** Florins already minted from the period's allocation. */
    minted: bigint;
    /** True once the period has ended: counts are final and it is claimable. */
    periodClosed: boolean;
    /** `UsageCounter.periodEnd(period)`: the chain time, in unix seconds, at
     *  which the period ends. Its own read, so a failed one leaves only this
     *  place empty. */
    periodEnd: NetworkRead<bigint>;
    /** True once the minter has written the period's allocation
     *  (`p < finalizedThrough`). */
    finalized: boolean;
    /** `allocation(p)`: the stored allocation once finalized, else what
     *  finalizing now would write. */
    allocation: bigint;
    /** The period's total tally, the allocation's denominator. */
    totalTally: bigint;
    /** The sum released through this period: from its `PeriodFinalized` event
     *  once finalized, else from the minter's own rule walked from its present
     *  state. Failed when the events could not be read; absent when they
     *  were read and hold none for this period. */
    released: NetworkRead<bigint>;
    /** The address's process designs and their tallies in this period. */
    accruals: RpgfProcessDesignAccrual[];
    /** Summed tally of those process designs. */
    myTally: bigint;
    /** What the minter says the address can take right now: the share of its
     *  process designs not yet claimed, and 0 for a wallet that holds no live
     *  member stake (`claimable` reads the gates `claim` reads; it does not
     *  read whether the period closed). */
    claimable: bigint;
    /** True once every process design that accrued for the address in this
     *  period has been claimed. */
    claimed: boolean;
}

/** The minter's present state: the reserve and the divisor fixed at deploy,
 *  how much has been released, and how many periods are final. */
export interface RpgfMinterState {
    /** `reserve()`: the designers' reserve, fixed at deploy. */
    reserve: bigint;
    /** `divisor()`: each period with use releases `1 / divisor` of what is left. */
    divisor: bigint;
    /** `released()`: the sum of every finalized period's allocation. */
    released: bigint;
    finalizedThrough: number;
}

/** One resolved process the address sold in whose seller the counter has
 *  not counted. */
export interface RpgfUncountedSale {
    processId: Hex;
    /** The process design the process is attributed to; null while its first
     *  order has not been recorded, so no seller of it can be counted yet. */
    processDesignHash: Hex | null;
    /** `deferred`: a seasoning gate refuses the count today (`deferral` says
     *  which and until when). `countable`: every gate passes, and anyone may
     *  send its count. `unattributed`: the process's first order is not recorded.
     *  `too-late`: the process is a use of a period already closed, so this
     *  seller can no longer add to it. */
    state: "deferred" | "countable" | "unattributed" | "too-late";
    deferral?: UsageDeferral;
}

/** The address as a seller: its member stake's start, when it becomes
 *  countable, and the resolved processes it sold in that are not counted. */
export interface RpgfSellerState {
    /** `MembersRegistry.liveSince`: zero when it holds no live stake. */
    liveSince: bigint;
    /** `UsageCounter.seasoning()`, in seconds. */
    seasoning: bigint;
    /** The chain time from which its sales count; null with no live stake. */
    countableAt: bigint | null;
    /** True when its stake has stood the seasoning time. */
    seasoned: boolean;
    uncounted: RpgfUncountedSale[];
}

/** What one read of the minter and the counter says, and for an address. */
export interface RpgfRewardsState {
    /** Every period from the first to the one open now (or the last one). */
    periods: RpgfPeriodState[];
    /** `UsageCounter.genesis()`: when period 0 opens; no period shows before. */
    genesis: bigint;
    minter: RpgfMinterState;
    /** Whether the wallet holds a live member stake — the designer-side
     *  membership gate the minter reads at the claim; `null` with no wallet
     *  named or no members registry configured. */
    memberLive: boolean | null;
    /** The address as a seller; null with no address named, absent when its
     *  reads failed. */
    seller: NetworkRead<RpgfSellerState> | null;
}

/** The address as a seller, read from the counter it is counted by, through
 *  the view the rest of the read goes through. */
async function readSellerState(chainId: number, counter: Hex, account: Hex, now: bigint, open: number | null, read: HistoryRead): Promise<RpgfSellerState> {
    const client = read.view.client;
    const counterBase = { address: counter, abi: USAGE_COUNTER_ABI } as const;
    const [members, processDesigns, seasoning, core] = await Promise.all([
        client.readContract({ ...counterBase, functionName: "members" }) as Promise<Hex>,
        client.readContract({ ...counterBase, functionName: "processDesigns" }) as Promise<Hex>,
        client.readContract({ ...counterBase, functionName: "seasoning" }) as Promise<bigint>,
        getCoreEvents(chainId, read),
    ]);
    const liveSince = await client.readContract({ address: members, abi: MEMBERS_REGISTRY_ABI, functionName: "liveSince", args: [account] }) as bigint;
    // The resolved processes the address sold in, on either path.
    const sold = new Set<string>();
    for (const o of walletOrders(core.events, account)) {
        if (hexEqual(o.seller, account) && o.state === OrderState.Resolved) sold.add(o.processId.toLowerCase());
    }
    const registeredAt = new Map<string, bigint>();
    const uncounted: RpgfUncountedSale[] = [];
    for (const processId of sold as Set<Hex>) {
        const [counted, use] = await Promise.all([
            client.readContract({ ...counterBase, functionName: "sellerCounted", args: [processId, account] }) as Promise<boolean>,
            client.readContract({ ...counterBase, functionName: "processUse", args: [processId] }) as Promise<readonly [Hex, boolean, number]>,
        ]);
        if (counted) continue;
        const [design, used, usedIn] = use;
        if (design.toLowerCase() === ZERO_HASH) {
            uncounted.push({ processId, processDesignHash: null, state: "unattributed" });
            continue;
        }
        if (used && usedIn !== open) {
            uncounted.push({ processId, processDesignHash: design, state: "too-late" });
            continue;
        }
        if (!registeredAt.has(design)) {
            const binding = await client.readContract({ address: processDesigns, abi: KEY_REGISTRY_ABI, functionName: "standing", args: [PROCESS_DESIGN_KIND, design] }) as readonly [Hex, bigint, boolean];
            registeredAt.set(design, BigInt(binding[1]));
        }
        const deferral = usageDeferral(account, {
            now, seasoning, liveSince: new Map([[account.toLowerCase(), liveSince]]), processDesignRegisteredAt: registeredAt.get(design),
        });
        uncounted.push(deferral
            ? { processId, processDesignHash: design, state: "deferred", deferral }
            : { processId, processDesignHash: design, state: "countable" });
    }
    const countableAt = liveSince === 0n ? null : liveSince + seasoning;
    return { liveSince, seasoning, countableAt, seasoned: countableAt !== null && countableAt <= now, uncounted };
}

/** `options.ownAct`: the caller shows the address so that the connected wallet
 *  may claim for it, and the read decides that claim (`HistoryReadOptions`).
 *  A read of another address, or of none, is display, and fails where the
 *  wallet's service returns other events. */
export function useRpgfRewards(subject?: Hex, options: { ownAct?: boolean } = {}) {
    const ownAct = options.ownAct === true;
    // A display read goes again when a disagreement is found, and fails.
    const disagreed = useHistoryDisagreements();
    const rereadOn = ownAct ? null : disagreed;
    const minter = getRpgfMinter();
    const counter = getUsageCounter();
    const publicClient = usePublicClient();
    const chainId = useChainId();
    const { address: connected } = useAccount();
    // The accrual of an address: the connected wallet's, or any address a
    // reader names — accrual is public; only the claim needs the wallet.
    const account = subject ?? connected;
    const { writeContractAsync } = useWriteContract();

    /** The periods and the member gate, read together: pending in flight,
     *  failed when any of the reads failed, present with what the chain said. */
    const [read, setRead] = useState<NetworkRead<RpgfRewardsState>>(PENDING);
    const [refreshNonce, setRefreshNonce] = useState(0);

    const refresh = useCallback(() => setRefreshNonce((n) => n + 1), []);
    /** The view of the last read: the endpoint the period clock follows. */
    const viewRef = useRef<HistoryView | null>(null);

    /** Every process design the address is designer of record for, from the
     *  list of keys' event stream, entries of the process design kind. Empty (not an error) when it designed
     *  nothing — resolved-empty is absence. */
    const discoverProcessDesigns = useCallback(async (read: HistoryRead): Promise<Hex[]> => {
        if (!account) return [];
        // Through the event cache (deployment block, adaptive chunks); the
        // wallet narrowing is client-side over the one cached scan.
        const events = await cachedGetContractEvents(chainId, {
            address: REGISTRY_CONTRACTS.keyRegistry,
            abi: KEY_REGISTRY_ABI,
            eventName: "Registered",
        }, read);
        type Args = { kind?: Hex; registeredBy?: string; key?: Hex };
        const out = new Set<Hex>();
        for (const ev of events) {
            const a = ev.args as Args | undefined;
            if (a?.key && hexEqual(String(a.kind ?? ""), PROCESS_DESIGN_KIND) && hexEqual(String(a.registeredBy ?? ""), account)) out.add(a.key);
        }
        return [...out];
    }, [chainId, account]);

    // A read the inputs changed under is pending from that render
    // (`useDepsChanged`); the effect reads the chain only.
    const inputsChanged = useDepsChanged([minter, counter, chainId, account, ownAct, refreshNonce]);
    if (inputsChanged && minter && counter) setRead(PENDING);

    useEffect(() => {
        if (!minter || !counter) return;
        // Every read of the state, scans and contract calls alike, goes
        // through one view (`openHistoryView`), one of the page's endpoints,
        // so the counts and the tallies answer from the endpoint the scans
        // read. Where the caller marks the read as the claim's (`ownAct`),
        // no scan waits on or fails for a comparison with the wallet's
        // service (`HistoryReadOptions`).
        return applyUntilCleanup(readNetwork("useRpgfRewards", async (): Promise<RpgfRewardsState> => {
            const view = await openHistoryView();
            viewRef.current = view;
            const reader = view.client;
            const scan: HistoryRead = { ownAct, view };
            const minterBase = { address: minter, abi: RPGF_MINTER_ABI } as const;
            const counterBase = { address: counter, abi: USAGE_COUNTER_ABI } as const;
            // Which of the address's process designs carried usage in which
            // period, from the counter's UsageRecorded stream (a direct call
            // and a proved batch emit the same event): a process design with no
            // event in a period has no accrual there — resolved-empty is
            // absence. The per-period reads below cover those alone, so the
            // page's cost scales with the address's USE.
            const [genesis, periodLength, periodCount, block, reserve, divisor, released, finalizedThrough, mine, usageEvents, finalizedEvents, live] = await Promise.all([
                reader.readContract({ ...counterBase, functionName: "genesis" }) as Promise<bigint>,
                reader.readContract({ ...counterBase, functionName: "periodLength" }) as Promise<bigint>,
                reader.readContract({ ...counterBase, functionName: "periodCount" }) as Promise<bigint>,
                reader.getBlock({ blockTag: "latest" }),
                reader.readContract({ ...minterBase, functionName: "reserve" }) as Promise<bigint>,
                reader.readContract({ ...minterBase, functionName: "divisor" }) as Promise<bigint>,
                reader.readContract({ ...minterBase, functionName: "released" }) as Promise<bigint>,
                reader.readContract({ ...minterBase, functionName: "finalizedThrough" }) as Promise<bigint>,
                discoverProcessDesigns(scan),
                cachedGetContractEvents(chainId, { address: counter, abi: USAGE_COUNTER_ABI, eventName: "UsageRecorded" }, scan),
                // The sum released through each finalized period is held in its event alone.
                readNetwork("useRpgfRewards.PeriodFinalized", () =>
                    cachedGetContractEvents(chainId, { address: minter, abi: RPGF_MINTER_ABI, eventName: "PeriodFinalized" }, scan)),
                // The designer-side membership gate, read where the minter reads it:
                // the wallet's live member stake. A page says what a claim needs.
                account && REGISTRY_CONTRACTS.membersRegistry
                    ? (reader.readContract({
                        address: REGISTRY_CONTRACTS.membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: "registered", args: [account],
                    }) as Promise<boolean>)
                    : Promise.resolve(null),
            ]);
            const now = block.timestamp;
            // The open period by the counter's own arithmetic, on the chain's
            // clock; none before genesis, the last one once every period ended.
            const count = Number(periodCount);
            const open = now < genesis ? null : Number((now - genesis) / periodLength);
            const shown = open === null ? 0 : Math.min(open, count - 1) + 1;
            const openPeriod = open !== null && open < count ? open : null;

            type UsageArgs = { processDesignHash?: Hex; period?: number };
            const usedIn = new Map<number, Set<string>>();
            for (const ev of usageEvents) {
                const a = ev.args as UsageArgs | undefined;
                if (!a?.processDesignHash || a.period === undefined) continue;
                let set = usedIn.get(Number(a.period));
                if (!set) { set = new Set(); usedIn.set(Number(a.period), set); }
                set.add(a.processDesignHash.toLowerCase());
            }
            type FinalizedArgs = { periodId?: number; released?: bigint };
            const releasedBy = new Map<number, bigint>();
            if (finalizedEvents.status === "present") {
                for (const ev of finalizedEvents.value) {
                    const a = ev.args as FinalizedArgs | undefined;
                    if (a?.periodId === undefined || a.released === undefined) continue;
                    releasedBy.set(Number(a.periodId), a.released);
                }
            }
            const finalCount = Number(finalizedThrough);

            const rows = await Promise.all(
                Array.from({ length: shown }, (_, periodId) => periodId).map(async (periodId) => {
                    const [minted, periodClosed, periodEnd, [allocated, totalTally], claimable, accrualRows] = await Promise.all([
                        reader.readContract({ ...minterBase, functionName: "minted", args: [periodId] }) as Promise<bigint>,
                        reader.readContract({ ...counterBase, functionName: "periodClosed", args: [periodId] }) as Promise<boolean>,
                        readNetwork("useRpgfRewards.periodEnd", () =>
                            reader.readContract({ ...counterBase, functionName: "periodEnd", args: [periodId] }) as Promise<bigint>),
                        reader.readContract({ ...minterBase, functionName: "allocation", args: [periodId] }) as Promise<readonly [bigint, bigint]>,
                        account && mine.length > 0
                            ? reader.readContract({ ...minterBase, functionName: "claimable", args: [periodId, account, mine] }) as Promise<bigint>
                            : Promise.resolve(0n),
                        Promise.all(
                            mine.filter((design) => usedIn.get(periodId)?.has(design.toLowerCase())).map(async (design) => {
                                // The one tally, path-blind: the figure the minter
                                // rewards on.
                                const [tally, claimed] = await Promise.all([
                                    reader.readContract({ ...counterBase, functionName: "tallyOf", args: [design, periodId] }) as Promise<bigint>,
                                    reader.readContract({ ...minterBase, functionName: "claimed", args: [periodId, design] }) as Promise<boolean>,
                                ]);
                                return { processDesignHash: design, label: truncateHex(design, { head: 10, tail: 0 }), tally, claimed };
                            }),
                        ),
                    ]);
                    const accruals = accrualRows.filter((a) => a.tally > 0n);
                    return { periodId, minted, periodClosed, periodEnd, allocation: allocated, totalTally, claimable, accruals };
                }),
            );

            // A period not yet finalized: the minter's own rule, walked from its
            // present state over the periods read above.
            const walk = finalizeRpgfPeriods(
                { finalizedThrough: finalCount, released },
                { reserve, divisor },
                rows.slice(finalCount).map((r) => ({ totalTally: r.totalTally })),
            );
            const periods: RpgfPeriodState[] = rows.map((r) => {
                const finalized = r.periodId < finalCount;
                const fromEvent = releasedBy.get(r.periodId);
                const walked = walk[r.periodId - finalCount];
                const releasedRead: NetworkRead<bigint> = finalized
                    ? (fromEvent !== undefined ? present(fromEvent) : finalizedEvents.status === "failed" ? FAILED : ABSENT)
                    : (walked ? present(walked.released) : ABSENT);
                return {
                    ...r,
                    finalized,
                    released: releasedRead,
                    myTally: r.accruals.reduce((sum, a) => sum + a.tally, 0n),
                    claimed: r.accruals.length > 0 && r.accruals.every((a) => a.claimed),
                };
            });

            const seller = account
                ? await readNetwork("useRpgfRewards.seller", () => readSellerState(chainId, counter, account, now, openPeriod, scan))
                : null;

            return {
                periods,
                genesis,
                minter: { reserve, divisor, released, finalizedThrough: finalCount },
                memberLive: live,
                seller,
            };
        }), setRead);
    }, [minter, counter, chainId, account, ownAct, discoverProcessDesigns, refreshNonce, rereadOn]);

    /** The earliest end, in the read in hand, of a period the chain has not
     *  closed; undefined when every period read is closed or no end was read. */
    const nextEnd = read.status === "present"
        ? read.value.periods.reduce<bigint | undefined>((earliest, p) =>
            !p.periodClosed && p.periodEnd.status === "present" && (earliest === undefined || p.periodEnd.value < earliest)
                ? p.periodEnd.value
                : earliest, undefined)
        : undefined;

    // A page left open across a period's end reads again once the chain's
    // clock passes it: the latest block's timestamp, the clock
    // `UsageCounter.periodClosed` reads, never the device's. The blocks come
    // from the endpoint of the last read's view (`viewRef`), so the read that
    // follows sees the head the clock saw, on the same endpoint while it
    // answers. One read per end; the new
    // read says whether the period closed. A clock that cannot read the
    // chain's blocks cannot tell whether a period closed: the read is `failed`
    // until a block is read again, and then the page reads again.
    const [clockFailed, setClockFailed] = useState(false);
    useEffect(() => {
        if (nextEnd === undefined) return;
        let passed = false;
        let blind = false;
        return (viewRef.current?.client ?? scanClient()).watchBlocks({
            emitOnBegin: true,
            onBlock: (block) => {
                if (blind) {
                    blind = false;
                    setClockFailed(false);
                    if (!passed) refresh();
                }
                if (passed || block.timestamp < nextEnd) return;
                passed = true;
                refresh();
            },
            onError: (err) => {
                console.warn("[useRpgfRewards] block read failed:", err);
                blind = true;
                setClockFailed(true);
            },
        });
    }, [nextEnd, refresh]);

    /** Claim a closed period: one call naming every process design that
     *  accrued for the wallet in it. The minter finalizes every period up to it
     *  first, rewards each process design once per period and counts one
     *  already claimed as zero. The shared simulate → send → verify
     *  (`simulateWriteVerify`), then refresh — any minter revert (still
     *  accruing, not designer of record, no live member stake) surfaces BEFORE
     *  the wallet prompt. */
    /** The exact call `claim` sends for a period: the minter's `claim`,
     *  naming every process design that accrued for the wallet in it. Null
     *  with no minter, no wallet, or no process design accrued there. */
    const claimCall = useCallback(
        (periodId: number): ContractCall | null => {
            if (!minter || !account) return null;
            const row = read.status === "present" ? read.value.periods.find((t) => t.periodId === periodId) : undefined;
            const designs = row?.accruals.map((a) => a.processDesignHash) ?? [];
            if (designs.length === 0) return null;
            return { address: minter, abi: RPGF_MINTER_ABI as Abi, functionName: "claim", args: [periodId, designs], account };
        },
        [minter, account, read],
    );

    const claim = useCallback(
        async (periodId: number) => {
            if (!minter) throw new Error("Designer-rewards minter unconfigured.");
            if (!account) throw new Error("Connect a wallet to claim.");
            const call = claimCall(periodId);
            if (!call) throw new Error("No process design of this wallet accrued in this period.");
            if (!publicClient) throw new Error("No public client available to send the claim.");
            const hash = await simulateWriteVerify({
                client: publicClient,
                writeContractAsync,
                ...call,
                failureMessage: "The reward was not claimed.",
            });
            refresh();
            return hash;
        },
        [minter, account, claimCall, publicClient, writeContractAsync, refresh],
    );

    return {
        available: !!minter && !!counter,
        account,
        read: clockFailed ? FAILED : read,
        claim,
        claimCall,
        refresh,
    };
}
