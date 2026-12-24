"use client";

/**
 * useWalletProcessIds — returns a list of processes the connected wallet
 * has participated in (as buyer or seller).
 *
 * Live FigaroCore: orders are Active at commit time (no Pending state).
 * History comes from the indexer's one reader (`getCoreEvents`) and live
 * updates from `useWatchOrderEvents`, both over every order emitter and the
 * one event cache. The
 * fold is the SDK's (`walletOrders`); this hook keeps only its own view
 * mapping, the per-process rollup `summarize` builds.
 *
 * `read.ownAct`: the caller acts on the list (the workspace opens the
 * wallet's first process to attest and resolve in it), and a disagreement
 * with a second reading never fails the read (`HistoryReadOptions`). Without
 * it the list is display: a disagreement found later reads it again, and a
 * read that fails empties it.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { useChainId } from "wagmi";
import type { CoreEvents } from "@figaro-protocol/sdk";
import { CONTRACTS } from "@/lib/core/contracts";
import { Order, OrderState, orderFromSdk, useOrderStore } from "@/lib/core/store";
import { getCoreEvents, walletOrders } from "@/lib/core/indexer";
import { useWatchOrderEvents } from "@/lib/core/useWatchOrderEvents";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";
import type { ProcessSummary } from "@/lib/core/walletProcessQueries";
import { FAILED, PENDING, present, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";

function summarize(orders: Order[]): ProcessSummary[] {
    const map = new Map<string, Order[]>();
    for (const o of orders) {
        const arr = map.get(o.processId) ?? [];
        arr.push(o);
        map.set(o.processId, arr);
    }
    const summaries: ProcessSummary[] = [];
    map.forEach((ords, processId) => {
        const sorted = ords.slice().sort((a, b) => (a.orderHash < b.orderHash ? -1 : a.orderHash > b.orderHash ? 1 : 0));
        summaries.push({
            processId,
            orderCount: ords.length,
            hasActive: ords.some((o) => o.state === OrderState.Active),
            createdAt: Math.min(...ords.map((o) => o.blockNumber ?? Number.MAX_SAFE_INTEGER)),
            orders: sorted.map((o) => ({ id: o.orderHash, state: o.state })),
        });
    });
    return summaries.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * The wallet's processes, as a read: `failed` when the history could not be
 * read, never an empty list. A read for a party's own act (`ownAct`) that
 * fails after an answer keeps that answer, as such a read never fails on a
 * disagreement between two readings.
 */
export function useWalletProcessIds(address: string | undefined, read: { ownAct?: boolean } = {}): NetworkRead<ProcessSummary[]> {
    const ownAct = read.ownAct === true;
    const disagreed = useHistoryDisagreements();
    const rereadOn = ownAct ? null : disagreed;
    const [summaries, setSummaries] = useState<NetworkRead<ProcessSummary[]>>(PENDING);
    const chainId = useChainId();
    const contractAddr = CONTRACTS.core || undefined;
    const processReloadKey = useOrderStore((s) => s.processReloadKey);
    // The parsed event corpus the SDK fold runs over — history replaces it,
    // live watcher batches append to it (the fold dedupes by orderHash, so an
    // overlapping batch is idempotent).
    const eventsRef = useRef<CoreEvents>({ orderCommitted: [], orderResolved: [], processResolved: [] });

    const rebuild = useCallback((wallet: string) => {
        setSummaries(present(summarize(walletOrders(eventsRef.current, wallet).map(orderFromSdk))));
    }, []);

    // Another wallet, chain or deployment is unread from the render it
    // changes in: the earlier one's processes are never shown for it.
    if (useDepsChanged([address, chainId, contractAddr])) setSummaries(PENDING);

    useEffect(() => {
        if (!address || !chainId || !contractAddr) return;

        let canceled = false;

        async function load() {
            try {
                const { events } = await getCoreEvents(chainId, { ownAct });
                if (canceled) return;
                eventsRef.current = events;
                rebuild(address!);
            } catch (e) {
                console.warn("[useWalletProcessIds] indexer error:", e);
                if (canceled) return;
                // A failed read is `failed`, never an empty list. A read for
                // a party's own act keeps the answer it already has.
                setSummaries((was) => (ownAct && was.status === "present" ? was : FAILED));
            }
        }

        void load();
        return () => { canceled = true; };
    }, [address, chainId, contractAddr, processReloadKey, rebuild, ownAct, rereadOn]);

    const normalizedAddress = address?.toLowerCase();

    // Live batches append to the corpus; the fold dedupes by orderHash.
    const onEvents = useCallback(
        (events: CoreEvents) => {
            if (!normalizedAddress) return;
            eventsRef.current.orderCommitted.push(...events.orderCommitted);
            eventsRef.current.orderResolved.push(...events.orderResolved);
            eventsRef.current.processResolved.push(...events.processResolved);
            rebuild(normalizedAddress);
        },
        [normalizedAddress, rebuild],
    );
    useWatchOrderEvents(onEvents, !!contractAddr && !!normalizedAddress, { ownAct });

    return summaries;
}
