/**
 * signedUnsentOrders — the party's own signed order in this tab: before it
 * is sent, and after it is sent until the counterparty answers.
 *
 * A party's signature makes its half of an order final, but until the payload
 * is relayed to the counterparty the coordination channel holds nothing, so
 * the order lived only in the share panel's React state and a navigation lost
 * it (beta r4: "/orders is empty until Send via XMTP"). The unsent collection
 * keeps the signed payload; /orders lists it under "Signed, not yet sent"
 * with Send and Discard.
 *
 * Once sent, the order travels sealed to the counterparty's key, and the
 * sender cannot open what it sealed to another key: no carrier hands a
 * sender its own sealed order (`SealedOrderCarrier`,
 * `lib/data/handoff/sealedOrders.ts`). So a successful send moves the payload
 * from the unsent collection to the sent collection (`keepSentOrder`), and
 * /orders shows the sent order from there. Which sent order still awaits the
 * counterparty, and which carries both signatures and awaits its commit, is
 * never stored: /orders reads it from the payload's
 * signatures (`awaitsCounterpartySignature`) and from the chain
 * (`useIsUncommitted`), and forgets the copy when the order is committed,
 * when the counterparty's answer reaches the inbox, or on Dismiss.
 *
 * Both collections live for the length of the TAB, in sessionStorage, the
 * posture the per-order ceremony keys already take (`lib/data/handoff/ecdh.ts`):
 * a signed payload carries the agreement's private plaintext and is never
 * durable at rest. A copy survives navigation and a reload of the tab; it
 * does not survive the tab's closing, and another tab or browser does not
 * see it. Nothing in either collection leaves the browser.
 *
 * Each is keyed by wallet and chain, then by the order hash under
 * FigaroCore's domain, so two wallets on one browser never see each other's
 * orders and a devnet payload never surfaces under a public chain.
 */
import { useMemo, useSyncExternalStore } from "react";
import {
    deserializeCommitmentPayload,
    serializeCommitmentPayload,
    type CommitmentPayload,
} from "@figaro-protocol/sdk/agent";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import { readJsonStorage, writeJsonStorage } from "@/lib/shared/storage";
import { createVersionStore } from "@/lib/shared/versionStore";

export const SIGNED_UNSENT_STORAGE_KEY = "figaro-signed-unsent-orders";
export const SIGNED_SENT_STORAGE_KEY = "figaro-signed-sent-orders";

/** orderId → serialized payload, under a wallet+chain scope key. */
type Store = Record<string, Record<string, string>>;

/** A signed payload this tab keeps, under its order hash. */
export interface SignedOrderCopy {
    orderId: string;
    payload: CommitmentPayload;
}

interface OrderScope {
    address: string;
    chainId: number;
}

function scopeKey(address: string, chainId: number): string {
    return `${chainId}:${address.toLowerCase()}`;
}

const changes = createVersionStore();

function readStore(key: string): Store {
    return readJsonStorage<Store>(key, {}, "session");
}

function put(key: string, scope: OrderScope, orderId: string, payload: CommitmentPayload): void {
    const store = readStore(key);
    const s = scopeKey(scope.address, scope.chainId);
    store[s] = { ...(store[s] ?? {}), [orderId]: serializeCommitmentPayload(payload) };
    writeJsonStorage(key, store, "session");
}

/** Drop one entry; false when there was none. */
function drop(key: string, scope: OrderScope, orderId: string): boolean {
    const store = readStore(key);
    const s = scopeKey(scope.address, scope.chainId);
    if (!store[s]?.[orderId]) return false;
    const { [orderId]: _dropped, ...rest } = store[s];
    if (Object.keys(rest).length > 0) store[s] = rest;
    else delete store[s];
    writeJsonStorage(key, store, "session");
    return true;
}

/** Keep a signed, not-yet-relayed payload for this tab. Idempotent per order. */
export function rememberSignedUnsent(params: OrderScope & { payload: CommitmentPayload }): string {
    const orderId = commitmentOrderHash(params.payload.commitment, params.chainId);
    put(SIGNED_UNSENT_STORAGE_KEY, params, orderId, params.payload);
    changes.bump();
    return orderId;
}

/** Drop a not-yet-relayed payload, on the party's discard. */
export function forgetSignedUnsent(params: OrderScope & { orderId: string }): void {
    if (drop(SIGNED_UNSENT_STORAGE_KEY, params, params.orderId)) changes.bump();
}

/** After a successful send: keep the sent payload for this tab, and drop its
 *  unsent copy. Idempotent per order. Returns the order hash. */
export function keepSentOrder(params: OrderScope & { payload: CommitmentPayload }): string {
    const orderId = commitmentOrderHash(params.payload.commitment, params.chainId);
    put(SIGNED_SENT_STORAGE_KEY, params, orderId, params.payload);
    drop(SIGNED_UNSENT_STORAGE_KEY, params, orderId);
    changes.bump();
    return orderId;
}

/** Drop a sent payload: on Dismiss, once its order is committed, or once the
 *  counterparty's answer reached the inbox. */
export function forgetSentOrder(params: OrderScope & { orderId: string }): void {
    if (drop(SIGNED_SENT_STORAGE_KEY, params, params.orderId)) changes.bump();
}

function subscribe(listener: () => void): () => void {
    const unsubscribe = changes.subscribe(listener);
    const onStorage = (e: StorageEvent) => {
        if (e.key === SIGNED_UNSENT_STORAGE_KEY || e.key === SIGNED_SENT_STORAGE_KEY) listener();
    };
    if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
    return () => {
        unsubscribe();
        if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
    };
}

function useCollection(key: string, address: string | undefined, chainId: number | undefined): SignedOrderCopy[] {
    const snapshot = useSyncExternalStore(
        subscribe,
        () => (address && chainId ? JSON.stringify(readStore(key)[scopeKey(address, chainId)] ?? {}) : "{}"),
        () => "{}",
    );
    // One list per snapshot, so a reader may depend on it.
    return useMemo(() => {
        const out: SignedOrderCopy[] = [];
        for (const [orderId, serialized] of Object.entries(JSON.parse(snapshot) as Record<string, string>)) {
            try {
                out.push({ orderId, payload: deserializeCommitmentPayload(serialized) });
            } catch {
                // an unreadable entry is absence
            }
        }
        return out;
    }, [snapshot]);
}

/** The wallet's signed, not-yet-relayed orders on this chain — reactive to
 *  remember/forget in this tab. Empty when no wallet is connected. */
export function useSignedUnsentOrders(address: string | undefined, chainId: number | undefined): SignedOrderCopy[] {
    return useCollection(SIGNED_UNSENT_STORAGE_KEY, address, chainId);
}

/** The wallet's orders this tab sent on this chain and still keeps —
 *  reactive in this tab. Empty when no wallet is connected. */
export function useSentOrders(address: string | undefined, chainId: number | undefined): SignedOrderCopy[] {
    return useCollection(SIGNED_SENT_STORAGE_KEY, address, chainId);
}
