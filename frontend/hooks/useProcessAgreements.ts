"use client";

/**
 * useProcessAgreements — IPFS-backed agreement hydration owner.
 *
 * Returns a Map<checkoutHash, Agreement> populated as hydration completes.
 * Downstream consumers (the semantic process model, the order page) read
 * from this Map; `loadAgreement` is a synchronous localStorage cache that
 * is fine as a cache but wrong as a primary source — a wallet that lands
 * on an order page after navigation has no guarantee the cache is warm.
 * `useProcessAgreementReads` gives the same hydration as one network read
 * per checkoutHash, for a surface that tells a load in flight from a failed
 * one.
 *
 * The cache is module-level, one store per holder: every call made for the
 * same wallet on the same chain (`useWitnessHolder`) shares the same Map.
 * Each render subscribes to mutations; when any instance finishes hydration,
 * every consumer re-renders, so two surfaces on one page (`OrderTimelineView`
 * and a nested workflow panel, both through `useSemanticProcessWorkspace`)
 * never hold different views of the same agreements. An agreement is read at
 * the address its holder witnessed (`fetchAgreement`), so a second wallet in
 * the same browser reads none of the first wallet's agreements, and with no
 * wallet connected none is read.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { fetchAgreement } from "@/lib/core/agreementFetch";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";
import { holderPrefix, type WitnessHolder } from "@/lib/shared/holderStorage";
import { ZERO_BYTES32 } from "@/lib/shared/evm";
import { scheduleContentRetry } from "@/lib/shared/ipfsService";
import { ABSENT, PENDING, present, type NetworkRead, type UnreadState } from "@/lib/shared/networkRead";
import type { Agreement } from "@figaro-protocol/sdk";

// One cache per holder, shared by every consumer for that holder. This Map
// gives React a reactive in-memory view of the agreements read. Anchored on
// `window` to survive Next.js dev-mode HMR module duplication — without that,
// parallel module copies would each keep their own Map, defeating the
// sharing. `failed` holds each hash whose
// last fetch came back without an agreement, as `absent` or `failed`, so a
// reader tells it from one in flight, and a failed read from an empty one.
type CacheStore = {
    /** The wallet, on its chain, whose witnessed addresses this store reads;
     *  null where no wallet is connected. */
    holder: WitnessHolder | null;
    cache: Map<string, Agreement>;
    inflight: Set<string>;
    failed: Map<string, UnreadState>;
    subscribers: Set<() => void>;
    /** For each hash, how many mounted consumers ask for it. A failed read is
     *  read again while the count is above zero, whichever consumer asked. */
    wanted: Map<string, number>;
    /** The pending re-read of each failed hash. */
    retries: Map<string, ReturnType<typeof setTimeout>>;
    /** Bumped on every change, so a consumer compares the store it rendered
     *  against the store it subscribes to (`useSyncExternalStore`). */
    revision: number;
};
function newStore(holder: WitnessHolder | null): CacheStore {
    return {
        holder, cache: new Map(), inflight: new Set(), failed: new Map(), subscribers: new Set(),
        wanted: new Map(), retries: new Map(), revision: 0,
    };
}
/** The holder's store; one per wallet and chain, and one for no wallet. */
function getStore(holder: WitnessHolder | null): CacheStore {
    if (typeof window === "undefined") return newStore(holder);
    const key = holder ? holderPrefix("", holder) : "";
    const w = window as unknown as { __FIGARO_AGREEMENT_STORES__?: Map<string, CacheStore> };
    w.__FIGARO_AGREEMENT_STORES__ ??= new Map();
    let store = w.__FIGARO_AGREEMENT_STORES__.get(key);
    if (!store) {
        store = newStore(holder);
        w.__FIGARO_AGREEMENT_STORES__.set(key, store);
    }
    return store;
}

/** Tell every consumer the store changed. */
function notify(store: CacheStore): void {
    store.revision += 1;
    for (const sub of store.subscribers) sub();
}

/** Read `hash` into the store. A failed read is not final: the pin may not
 *  have reached the node yet, or the URI pointer is written a moment after the
 *  page asked. It is read again on the content-retry schedule while any
 *  mounted consumer still asks for the hash, as the clause-spec loader does,
 *  so a surface that waits on the agreement mounts once it lands without a
 *  reload. The re-read belongs to the store, never to the consumer whose read
 *  failed: a consumer that mounts while a read is in flight asks for nothing,
 *  so if the re-read died with the first consumer, the second would wait on a
 *  failed hash for the life of the page. */
function readAgreement(store: CacheStore, hash: string, attempt: number): void {
    store.inflight.add(hash);
    store.failed.delete(hash);
    notify(store);
    void fetchAgreement(hash, null, { holder: store.holder }).then((result) => {
        store.inflight.delete(hash);
        if (result.status === "present") store.cache.set(hash, result.value);
        else store.failed.set(hash, result);
        notify(store);
        if (result.status === "present" || !(store.wanted.get(hash) ?? 0)) return;
        const pending = new Set<ReturnType<typeof setTimeout>>();
        scheduleContentRetry(pending, attempt, () => {
            store.retries.delete(hash);
            if (!(store.wanted.get(hash) ?? 0) || store.cache.has(hash) || store.inflight.has(hash)) return;
            readAgreement(store, hash, attempt + 1);
        });
        for (const timer of pending) store.retries.set(hash, timer);
    });
}

/** A checkoutHash that names an agreement: neither empty nor zero. */
function namesAnAgreement(hash: string): boolean {
    return Boolean(hash) && hash !== ZERO_BYTES32;
}

/** Fetch every named, not yet loaded agreement into the shared store, and
 *  re-render on any change to it. Returns the store, its change count, and
 *  whether this consumer has asked for its current hashes yet: until it has,
 *  a hash that failed before is about to be fetched again. */
function useAgreementHydration(checkoutHashes: string[]): { store: CacheStore; version: number; asked: boolean } {
    const [askedKey, setAskedKey] = useState<string | null>(null);
    const holder = useWitnessHolder();
    const store = getStore(holder);

    // Subscribe to cache mutations — any consumer's hydration completing
    // triggers a re-render here too. The store's revision is the snapshot:
    // a read that lands after this consumer rendered and before it subscribed
    // notifies no one here, and React re-renders on the revision it then
    // finds moved; with a subscription made in a plain effect that landing
    // was lost for the life of the page.
    const subscribe = useCallback((onChange: () => void) => {
        store.subscribers.add(onChange);
        return () => {
            store.subscribers.delete(onChange);
        };
    }, [store]);
    const version = useSyncExternalStore(subscribe, () => store.revision, () => 0);

    // Stabilize the hydration dep: drive the effect by the set of distinct
    // named hashes, not by the parent's array identity.
    const stableKey = useMemo(
        () => [...new Set(checkoutHashes.filter(namesAnAgreement))].sort().join(","),
        [checkoutHashes],
    );

    useEffect(() => {
        setAskedKey(stableKey);
        if (!stableKey) return;
        const hashes = stableKey.split(",");
        for (const h of hashes) store.wanted.set(h, (store.wanted.get(h) ?? 0) + 1);

        // Each answer lands on its own, so one slow fetch holds back no other.
        // The store is shared by every consumer, so an answer lands in it
        // whether or not the component that asked is still mounted: a hash
        // left in flight would read as pending to every other consumer. A
        // hash with a re-read scheduled is read now, since a consumer that
        // mounts wants it at once.
        for (const h of hashes) {
            if (store.cache.has(h) || store.inflight.has(h)) continue;
            const retry = store.retries.get(h);
            if (retry !== undefined) {
                clearTimeout(retry);
                store.retries.delete(h);
            }
            readAgreement(store, h, 0);
        }
        return () => {
            for (const h of hashes) {
                const left = (store.wanted.get(h) ?? 0) - 1;
                if (left > 0) {
                    store.wanted.set(h, left);
                    continue;
                }
                store.wanted.delete(h);
                const retry = store.retries.get(h);
                if (retry !== undefined) clearTimeout(retry);
                store.retries.delete(h);
            }
        };
    }, [stableKey, store]);

    return { store, version, asked: askedKey === stableKey };
}

/**
 * The read of each agreement `checkoutHashes` names: `pending` while its
 * fetch is in flight, `failed` once the fetch itself failed, `absent` once it
 * found no agreement that hashes to the checkoutHash (and for an empty or
 * zero checkoutHash, which names none), `present` once it loaded. The audit page reads it to
 * list a failed load as lacking and to show a loading line for one in flight.
 */
export function useProcessAgreementReads(checkoutHashes: string[]): Map<string, NetworkRead<Agreement>> {
    const { store, version, asked } = useAgreementHydration(checkoutHashes);
    return useMemo(() => {
        const reads = new Map<string, NetworkRead<Agreement>>();
        for (const hash of checkoutHashes) {
            const agreement = store.cache.get(hash);
            // In flight is read before failed: a retry is pending, never
            // failed. A failed hash this consumer has not asked for yet is
            // about to be fetched again, so it is pending too.
            reads.set(
                hash,
                !namesAnAgreement(hash) ? ABSENT
                    : agreement !== undefined ? present(agreement)
                    : store.inflight.has(hash) ? PENDING
                    : store.failed.has(hash) && asked ? store.failed.get(hash)!
                    : PENDING,
            );
        }
        return reads;
        // `version` bumps on every change to the shared store.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [store, version, asked, checkoutHashes]);
}

export function useProcessAgreements(checkoutHashes: string[]): Map<string, Agreement> {
    const { store, version } = useAgreementHydration(checkoutHashes);

    // A fresh Map snapshot keyed on the bump-version, so consumers'
    // useMemo([..., agreements]) sees a ref change when the shared cache
    // mutates: the singleton `store.cache` keeps one identity, and a memo
    // keyed on it would skip the recompute after hydration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useMemo(() => new Map(store.cache), [store, version]);
}

/** The checkoutHashes `orders` carry, in order, the empty ones left out. */
function orderCheckoutHashes(orders: readonly { checkoutHash?: string | null }[]): string[] {
    return orders.map((o) => o.checkoutHash).filter((h): h is string => Boolean(h));
}

/** `useProcessAgreements` over the checkoutHashes of `orders`. */
export function useAgreementsOfOrders(orders: readonly { checkoutHash?: string | null }[]): Map<string, Agreement> {
    const checkoutHashes = useMemo(() => orderCheckoutHashes(orders), [orders]);
    return useProcessAgreements(checkoutHashes);
}
