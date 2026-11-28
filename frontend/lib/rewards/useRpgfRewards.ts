"use client";

/**
 * useRpgfRewards — read + act on `RpgfMinter` (the designer rewards, the 600M).
 * The designer rewards: the minter and the counter read the Core and the
 * registries; no Core contract names them.
 *
 * THERE IS NOTHING TO POST AND NOTHING TO DISPUTE. `UsageCounter` counts each
 * resolved process as ONE use of the one process design its first order
 * names — a resolved order plus merkle inclusion of the provenance leaf in
 * the agreement both parties signed — and counts each seller of the process
 * once, only once its member stake has stood the counter's seasoning time.
 * A period's counts stop moving the moment it ends. The minter then writes
 * each closed period's allocation in order: its budget is its scheduled
 * amount plus what the period before did not allocate (the carry), it
 * allocates at most the maximum release and at most the ceiling times the
 * period's total score, and the ceiling steps toward the rate the period
 * actually paid. A designer of record is minted `allocation · score / total`.
 * The one act is `claim`.
 *
 * Every figure is read from the chain, or derived from what was read: the
 * open period from the counter's `genesis`, `periodLength` and the latest
 * block's time; each finalized period's ceiling from its `PeriodFinalized`
 * event; a period not yet finalized from the SDK's walk of the minter's own
 * rule (`finalizeRpgfPeriods`) from the minter's present `ceiling` and `carry`.
 * The wallet's process designs are DISCOVERED from the process registry's
 * event stream (keyed by registeredBy) — the same open-world read the minter's
 * `_isDesigner` performs on chain, never a bundled list.
 */

import { useCallback, useEffect, useState } from "react";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import type { Abi, PublicClient } from "viem";
import { cachedGetContractEvents } from "@/lib/core/eventCache";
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
import { PROCESS_REGISTRY_ABI, REGISTRY_CONTRACTS } from "@/lib/registries/contracts";
import { getRpgfMinter, getUsageCounter } from "@/lib/rewards/contracts";
import { simulateWriteVerify } from "@/lib/shared/contractWrite";
import { truncateHex } from "@/lib/shared/formatHex";
import { ABSENT, PENDING, present, readNetwork, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";

type Hex = `0x${string}`;
const ZERO_HASH: Hex = `0x${"00".repeat(32)}`;

/** One process design the address is designer of record for, with the
 *  accrual it carried in a given period. `c` = the uses: one for each
 *  resolved process run from it; `d` = distinct staked, seasoned sellers;
 *  `score` = `icbrt(c·d²·1e18)` above the floor, the figure the minter
 *  divides by. */
export interface RpgfProcessDesignAccrual {
    processDesignHash: Hex;
    /** The truncated hash: a process design has no name on the chain. */
    label: string;
    c: bigint;
    d: bigint;
    /** `scoreOf` — the one tally's score. */
    score: bigint;
    /** `claimed(period, processDesignHash)` — true once it has been claimed
     *  for the period. The minter rewards each process design once per period. */
    claimed: boolean;
}

export interface RpgfPeriodState {
    periodId: number;
    /** `amountOf(p)`: the period's own scheduled budget, zero after the schedule. */
    amount: bigint;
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
    /** The period's total score, the allocation's denominator. */
    totalScore: bigint;
    /** The ceiling the period is allocated under, in florin-wei per raw score
     *  unit: from its `PeriodFinalized` event once finalized, else from the
     *  minter's own rule walked from its present state. Absent when the event
     *  did not read. */
    ceiling: NetworkRead<bigint>;
    /** What the period rolls into the next one, from the same source. */
    carry: NetworkRead<bigint>;
    /** The address's process designs and their accrual in this period. */
    accruals: RpgfProcessDesignAccrual[];
    /** Summed score of those process designs. */
    myScore: bigint;
    /** What the minter says the address can take right now: the share of its
     *  process designs not yet claimed, and 0 for a wallet that holds no live
     *  member stake (`claimable` reads the gates `claim` reads; it does not
     *  read whether the period closed). */
    claimable: bigint;
    /** True once every process design that accrued for the address in this
     *  period has been claimed. */
    claimed: boolean;
}

/** The minter's present state: the ceiling the next period to finalize is
 *  allocated under, what rolls into it, how many periods are final, and the
 *  most any one period releases. */
export interface RpgfMinterState {
    ceiling: bigint;
    /** Period 0's ceiling, fixed at deploy (`openingCeiling`). */
    openingCeiling: bigint;
    carry: bigint;
    finalizedThrough: number;
    maxRelease: bigint;
    /** How many periods have a scheduled budget (`scheduledPeriods`); a
     *  period after them allocates only what rolled into it. */
    scheduledPeriods: number;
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

/** The address as a seller, read from the counter it is counted by. */
async function readSellerState(client: PublicClient, chainId: number, counter: Hex, account: Hex, now: bigint, open: number | null): Promise<RpgfSellerState> {
    const counterBase = { address: counter, abi: USAGE_COUNTER_ABI } as const;
    const [members, processDesigns, seasoning, core] = await Promise.all([
        client.readContract({ ...counterBase, functionName: "members" }) as Promise<Hex>,
        client.readContract({ ...counterBase, functionName: "processDesigns" }) as Promise<Hex>,
        client.readContract({ ...counterBase, functionName: "seasoning" }) as Promise<bigint>,
        getCoreEvents(client, chainId),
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
            const binding = await client.readContract({ address: processDesigns, abi: PROCESS_REGISTRY_ABI, functionName: "bindings", args: [design] }) as readonly [Hex, bigint, boolean, string];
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

export function useRpgfRewards(subject?: Hex) {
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
     *  absent when any of the reads failed, present with what the chain said. */
    const [read, setRead] = useState<NetworkRead<RpgfRewardsState>>(PENDING);
    const [refreshNonce, setRefreshNonce] = useState(0);

    const refresh = useCallback(() => setRefreshNonce((n) => n + 1), []);

    /** Every process design the address is designer of record for, from the
     *  process registry's event stream. Empty (not an error) when it designed
     *  nothing — resolved-empty is absence. */
    const discoverProcessDesigns = useCallback(async (): Promise<Hex[]> => {
        if (!publicClient || !account) return [];
        // Through the event cache (deployment block, adaptive chunks); the
        // wallet narrowing is client-side over the one cached scan.
        const events = await cachedGetContractEvents(publicClient, chainId, {
            address: REGISTRY_CONTRACTS.processRegistry,
            abi: PROCESS_REGISTRY_ABI,
            eventName: "ProcessRegistered",
        });
        type Args = { registeredBy?: string; processDesignHash?: Hex };
        const out = new Set<Hex>();
        for (const ev of events) {
            const a = ev.args as Args | undefined;
            if (a?.processDesignHash && hexEqual(String(a.registeredBy ?? ""), account)) out.add(a.processDesignHash);
        }
        return [...out];
    }, [publicClient, chainId, account]);

    // A read the inputs changed under is pending from that render
    // (`useDepsChanged`); the effect reads the chain only.
    // Keyed on whether a client is there, with the chain: the wallet library
    // keeps one client per chain, and a render may be handed a fresh object
    // for the same client (the export's prerender is), which as a key would
    // never end.
    const inputsChanged = useDepsChanged([minter, counter, !!publicClient, chainId, account, refreshNonce]);
    if (inputsChanged && minter && counter && publicClient) setRead(PENDING);

    useEffect(() => {
        if (!minter || !counter || !publicClient) return;
        return applyUntilCleanup(readNetwork("useRpgfRewards", async (): Promise<RpgfRewardsState> => {
            const minterBase = { address: minter, abi: RPGF_MINTER_ABI } as const;
            const counterBase = { address: counter, abi: USAGE_COUNTER_ABI } as const;
            // Which of the address's process designs carried usage in which
            // period, from the counter's UsageRecorded stream (a direct call
            // and a proved batch emit the same event): a process design with no
            // event in a period has no accrual there — resolved-empty is
            // absence. The per-period reads below cover those alone, so the
            // page's cost scales with the address's USE.
            const [genesis, periodLength, periodCount, block, ceiling, openingCeiling, scheduledPeriods, carry, finalizedThrough, maxRelease, stepDivisor, mine, usageEvents, finalizedEvents, live] = await Promise.all([
                publicClient.readContract({ ...counterBase, functionName: "genesis" }) as Promise<bigint>,
                publicClient.readContract({ ...counterBase, functionName: "periodLength" }) as Promise<bigint>,
                publicClient.readContract({ ...counterBase, functionName: "periodCount" }) as Promise<bigint>,
                publicClient.getBlock({ blockTag: "latest" }),
                publicClient.readContract({ ...minterBase, functionName: "ceiling" }) as Promise<bigint>,
                publicClient.readContract({ ...minterBase, functionName: "openingCeiling" }) as Promise<bigint>,
                publicClient.readContract({ ...minterBase, functionName: "scheduledPeriods" }) as Promise<bigint>,
                publicClient.readContract({ ...minterBase, functionName: "carry" }) as Promise<bigint>,
                publicClient.readContract({ ...minterBase, functionName: "finalizedThrough" }) as Promise<bigint>,
                publicClient.readContract({ ...minterBase, functionName: "maxRelease" }) as Promise<bigint>,
                publicClient.readContract({ ...minterBase, functionName: "CEILING_STEP_DIVISOR" }) as Promise<bigint>,
                discoverProcessDesigns(),
                cachedGetContractEvents(publicClient, chainId, { address: counter, abi: USAGE_COUNTER_ABI, eventName: "UsageRecorded" }),
                // The ceiling each finalized period used is held in its event alone.
                readNetwork("useRpgfRewards.PeriodFinalized", () =>
                    cachedGetContractEvents(publicClient, chainId, { address: minter, abi: RPGF_MINTER_ABI, eventName: "PeriodFinalized" })),
                // The designer-side membership gate, read where the minter reads it:
                // the wallet's live member stake. A page says what a claim needs.
                account && REGISTRY_CONTRACTS.membersRegistry
                    ? (publicClient.readContract({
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
            type FinalizedArgs = { periodId?: number; periodCeiling?: bigint; carry?: bigint };
            const finalizedBy = new Map<number, { ceiling: bigint; carry: bigint }>();
            if (finalizedEvents.status === "present") {
                for (const ev of finalizedEvents.value) {
                    const a = ev.args as FinalizedArgs | undefined;
                    if (a?.periodId === undefined || a.periodCeiling === undefined || a.carry === undefined) continue;
                    finalizedBy.set(Number(a.periodId), { ceiling: a.periodCeiling, carry: a.carry });
                }
            }
            const finalCount = Number(finalizedThrough);

            const rows = await Promise.all(
                Array.from({ length: shown }, (_, periodId) => periodId).map(async (periodId) => {
                    const [amount, minted, periodClosed, periodEnd, [allocated, totalScore], claimable, accrualRows] = await Promise.all([
                        publicClient.readContract({ ...minterBase, functionName: "amountOf", args: [periodId] }) as Promise<bigint>,
                        publicClient.readContract({ ...minterBase, functionName: "minted", args: [periodId] }) as Promise<bigint>,
                        publicClient.readContract({ ...counterBase, functionName: "periodClosed", args: [periodId] }) as Promise<boolean>,
                        readNetwork("useRpgfRewards.periodEnd", () =>
                            publicClient.readContract({ ...counterBase, functionName: "periodEnd", args: [periodId] }) as Promise<bigint>),
                        publicClient.readContract({ ...minterBase, functionName: "allocation", args: [periodId] }) as Promise<readonly [bigint, bigint]>,
                        account && mine.length > 0
                            ? publicClient.readContract({ ...minterBase, functionName: "claimable", args: [periodId, account, mine] }) as Promise<bigint>
                            : Promise.resolve(0n),
                        Promise.all(
                            mine.filter((design) => usedIn.get(periodId)?.has(design.toLowerCase())).map(async (design) => {
                                // The one tally, path-blind; `scoreOf` is the
                                // figure the minter rewards on.
                                const [[c, d], score, claimed] = await Promise.all([
                                    publicClient.readContract({ ...counterBase, functionName: "accrualOf", args: [design, periodId] }) as Promise<readonly [bigint, bigint, bigint]>,
                                    publicClient.readContract({ ...counterBase, functionName: "scoreOf", args: [design, periodId] }) as Promise<bigint>,
                                    publicClient.readContract({ ...minterBase, functionName: "claimed", args: [periodId, design] }) as Promise<boolean>,
                                ]);
                                return { processDesignHash: design, label: truncateHex(design, { head: 10, tail: 0 }), c, d, score, claimed };
                            }),
                        ),
                    ]);
                    const accruals = accrualRows.filter((a) => a.score > 0n);
                    return { periodId, amount, minted, periodClosed, periodEnd, allocation: allocated, totalScore, claimable, accruals };
                }),
            );

            // A period not yet finalized: the minter's own rule, walked from its
            // present state over the periods read above.
            const walk = finalizeRpgfPeriods(
                { finalizedThrough: finalCount, carry, ceiling },
                { maxRelease, ceilingStepDivisor: stepDivisor },
                rows.slice(finalCount).map((r) => ({ amount: r.amount, totalScore: r.totalScore })),
            );
            const periods: RpgfPeriodState[] = rows.map((r) => {
                const finalized = r.periodId < finalCount;
                const fromEvent = finalizedBy.get(r.periodId);
                const walked = walk[r.periodId - finalCount];
                const ceilingRead: NetworkRead<bigint> = finalized
                    ? (fromEvent ? present(fromEvent.ceiling) : ABSENT)
                    : (walked ? present(walked.periodCeiling) : ABSENT);
                const carryRead: NetworkRead<bigint> = finalized
                    ? (fromEvent ? present(fromEvent.carry) : ABSENT)
                    : (walked ? present(walked.carry) : ABSENT);
                return {
                    ...r,
                    finalized,
                    ceiling: ceilingRead,
                    carry: carryRead,
                    myScore: r.accruals.reduce((sum, a) => sum + a.score, 0n),
                    claimed: r.accruals.length > 0 && r.accruals.every((a) => a.claimed),
                };
            });

            const seller = account
                ? await readNetwork("useRpgfRewards.seller", () => readSellerState(publicClient as unknown as PublicClient, chainId, counter, account, now, openPeriod))
                : null;

            return {
                periods,
                genesis,
                minter: { ceiling, openingCeiling, carry, finalizedThrough: finalCount, maxRelease, scheduledPeriods: Number(scheduledPeriods) },
                memberLive: live,
                seller,
            };
        }), setRead);
    }, [minter, counter, publicClient, chainId, account, discoverProcessDesigns, refreshNonce]);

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
    // `UsageCounter.periodClosed` reads, never the device's. One read per
    // end; the new read says whether the period closed.
    useEffect(() => {
        if (nextEnd === undefined || !publicClient) return;
        let passed = false;
        return publicClient.watchBlocks({
            emitOnBegin: true,
            onBlock: (block) => {
                if (passed || block.timestamp < nextEnd) return;
                passed = true;
                refresh();
            },
        });
    }, [nextEnd, publicClient, refresh]);

    /** Claim a closed period: one call naming every process design that
     *  accrued for the wallet in it. The minter finalizes every period up to it
     *  first, rewards each process design once per period and counts one
     *  already claimed as zero. The shared simulate → send → verify
     *  (`simulateWriteVerify`), then refresh — any minter revert (still
     *  accruing, not designer of record, no live member stake) surfaces BEFORE
     *  the wallet prompt. */
    const claim = useCallback(
        async (periodId: number) => {
            if (!minter) throw new Error("Designer-rewards minter unconfigured.");
            if (!account) throw new Error("Connect a wallet to claim.");
            const row = read.status === "present" ? read.value.periods.find((t) => t.periodId === periodId) : undefined;
            const designs = row?.accruals.map((a) => a.processDesignHash) ?? [];
            if (designs.length === 0) throw new Error("No process design of this wallet accrued in this period.");
            if (!publicClient) throw new Error("No public client available to send the claim.");
            const hash = await simulateWriteVerify({
                client: publicClient,
                writeContractAsync,
                address: minter,
                abi: RPGF_MINTER_ABI as Abi,
                functionName: "claim",
                args: [periodId, designs],
                account,
                failureMessage: "The reward was not claimed.",
            });
            refresh();
            return hash;
        },
        [minter, account, read, publicClient, writeContractAsync, refresh],
    );

    return {
        available: !!minter && !!counter,
        account,
        read,
        claim,
        refresh,
    };
}
