"use client";

/**
 * useProcessOrders — central event-based order hook.
 *
 * Returns the live Order[] for a given processId. A null processId loads
 * NOTHING (the hook is per-process) — for every order the connected wallet
 * is a party to, use `useWalletOrders` below.
 *
 * Loads history through the indexer's one reader (`getCoreEvents`) on mount,
 * then applies live updates from `useWatchOrderEvents` — both over every
 * order emitter and the one event cache, no mock source. While the watcher
 * cannot read, the orders read `failed`: the page cannot tell them current. The OrderCommitted→Order fold is the SDK's
 * (`Topology`, the one owner of that projection); this hook projects the
 * folded process into the UI `Order` shape.
 * Agreement bodies are NOT hydrated here; useProcessAgreements owns that.
 *
 * Both hooks answer with a `NetworkRead<Order[]>`: `pending` until the
 * history read lands, `present` with the folded orders (an empty process or
 * wallet is `present([])`), `failed` when the read failed — never `[]`.
 *
 * FigaroCore uses a unified `commit()` (no separate offer/accept), and
 * OrderCommitted events carry salt + deadline rather than bond + timestamp;
 * bonds are derived from payment and runningTotal at read time.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { useAccount, useChainId } from "wagmi";
import { CONTRACTS } from "@/lib/core/contracts";
import { Order, orderFromSdk, useOrderStore } from "@/lib/core/store";
import { getCoreEvents, walletOrders } from "@/lib/core/indexer";
import { useWatchOrderEvents } from "@/lib/core/useWatchOrderEvents";
import { Topology, type CoreEvents, type Hex, type ResolutionUniverse } from "@figaro-protocol/sdk";
import { FAILED, PENDING, present, readNetwork, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import type { HistoryReadOptions } from "@/lib/core/eventCache";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/** `read.ownAct`: the orders decide a party's own act (the workspace that
 *  resolves and attests), which the chain refuses when it is wrong, so a
 *  disagreement with a second reading never fails the reads
 *  (`HistoryReadOptions`). A page that only shows the orders (the audit
 *  views) passes nothing: its read fails on a disagreement, and one found
 *  after its rows were shown reads them again, so they leave the screen. */
export function useProcessOrders(processId: string | null, read: HistoryReadOptions = {}): NetworkRead<Order[]> {
    const ownAct = read.ownAct === true;
    const disagreed = useHistoryDisagreements();
    const rereadOn = ownAct ? null : disagreed;
    const [orders, setOrders] = useState<NetworkRead<Order[]>>(PENDING);
    const chainId = useChainId();
    const contractAddr = CONTRACTS.core || undefined;
    const processReloadKey = useOrderStore((s) => s.processReloadKey);
    // Which processId the current `orders` belong to — so a same-process
    // REFRESH (processReloadKey bump after an action lands) keeps the last
    // result rendered until the new one swaps in atomically. Clearing on
    // every reload emptied the list for the fetch window, which flipped the
    // derived role to "spectator", unmounted the capability rail, and wiped
    // values a user was mid-typing in a second form (the punch-listed
    // bumpProcessReload remount). Only a process-identity CHANGE clears —
    // another process's orders must never linger under the new id.
    const ordersForProcessRef = useRef<string | null>(null);
    // The SDK fold this hook projects from — fresh per history load; live
    // watcher batches apply into the same instance (idempotent by orderHash),
    // so a row landing mid-fetch unions with the history instead of racing
    // it.
    const topologyRef = useRef<Topology | null>(null);
    // Whether the history read for the current topology landed: a live batch
    // projected over a FAILED history would present a partial process as the
    // whole one, so the watchers project only once the history is in.
    const historyLoadedRef = useRef(false);

    const shouldLoad = !!processId;

    const projectOrders = useCallback((pid: string | null) => {
        if (!historyLoadedRef.current) return;
        const process = pid ? topologyRef.current?.getProcess(pid as Hex) : undefined;
        setOrders(present(process ? [...process.orders.values()].map(orderFromSdk) : []));
    }, []);

    // ------------------------------------------------------------------
    // Load historical logs on mount / when processId changes
    // ------------------------------------------------------------------
    useEffect(() => {
        if (ordersForProcessRef.current !== processId) {
            ordersForProcessRef.current = processId;
            setOrders(PENDING);
        }
        topologyRef.current = new Topology();
        historyLoadedRef.current = false;
        if (!chainId || !contractAddr || !shouldLoad) return;

        let canceled = false;
        const topology = topologyRef.current;

        void readNetwork("useProcessOrders", () => getCoreEvents(chainId, { ownAct })).then((history) => {
            if (canceled) return;
            if (history.status !== "present") {
                setOrders(history);
                return;
            }
            // Each path's events apart, so every order carries the path
            // whose contract emitted it (`Order.path`), read at read time.
            for (const { path, events } of history.value.byPath) topology.applyEvents(events, path);
            historyLoadedRef.current = true;
            projectOrders(processId);
        });

        return () => {
            canceled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chainId, contractAddr, processId, processReloadKey, ownAct, rereadOn]);

    // ------------------------------------------------------------------
    // Live order events, from every emitter
    // ------------------------------------------------------------------
    const onEvents = useCallback(
        (events: CoreEvents, path: ResolutionUniverse) => {
            topologyRef.current?.applyEvents(events, path);
            projectOrders(processId);
        },
        [projectOrders, processId],
    );
    const watch = useWatchOrderEvents(onEvents, !!contractAddr && !!processId, { ownAct });

    return watch.status === "failed" ? FAILED : orders;
}

/**
 * useWalletOrders — every full Order the connected wallet is a party to
 * (buyer OR seller), across ALL its processes, loaded from the indexer.
 *
 * `useProcessOrders(null)` looks like it would do this — its doc even said
 * "all orders when null" — but it hard-gates loading on a truthy processId
 * and returns [] for null, so the hash-search verifier that relied on it
 * had nothing to search. This hook is that missing wallet-wide loader:
 * bounded (`walletOrders`, the SDK's `walletRecord` filter, never the whole
 * chain), full Orders (checkoutHash + parties), reload-key aware.
 */
export function useWalletOrders(): NetworkRead<Order[]> {
    // Display: a disagreement found after the rows were shown reads them again.
    const disagreed = useHistoryDisagreements();
    const [orders, setOrders] = useState<NetworkRead<Order[]>>(PENDING);
    const chainId = useChainId();
    const { address } = useAccount();
    const contractAddr = CONTRACTS.core || undefined;
    const processReloadKey = useOrderStore((s) => s.processReloadKey);

    // No chain, contract or wallet yet reads as pending, set during render on
    // the render the inputs change (`useDepsChanged`); the effect reads only.
    const inputsChanged = useDepsChanged([chainId, contractAddr, address, processReloadKey]);
    if (inputsChanged && (!chainId || !contractAddr || !address)) setOrders(PENDING);

    useEffect(() => {
        if (!chainId || !contractAddr || !address) return;
        let canceled = false;

        void readNetwork("useWalletOrders", async () => {
            const { events } = await getCoreEvents(chainId);
            // An order where the wallet is BOTH parties appears once here
            // (this is a loader, not the two-sided order table).
            return walletOrders(events, address).map(orderFromSdk);
        }).then((next) => {
            if (!canceled) setOrders(next);
        });

        return () => { canceled = true; };
    }, [chainId, contractAddr, address, processReloadKey, disagreed]);

    return orders;
}
