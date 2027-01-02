/**
 * NetworkRead — the one shape of a read of network state (the chain, IPFS).
 *
 * A read is in one of four states, and only four:
 *  - `pending`: in flight (or not yet asked). The one state a surface may show
 *    a loading indicator for.
 *  - `absent`: the network answered, and held nothing for what was asked
 *    about (no such entry, or nothing named to read). A surface renders
 *    nothing for it and takes no action on it (docs/OPEN_WORLD.md § 1 "No
 *    fallbacks"): no default value, no redirect, no button.
 *  - `failed`: the read reached no answer (the endpoint or the storage node
 *    refused, timed out or threw). What it would have shown is not shown,
 *    nothing stands in for it, and it enables no action, as for `absent`. A
 *    surface whose place would otherwise read as empty or stay blank may say
 *    that the network could not be read (`NetworkReadFailedNotice`), and that
 *    line is never the empty-state sentence, which would claim the network
 *    returned nothing.
 *  - `present`: the chain or IPFS answered, with `value`. A list the chain
 *    really returned empty is `present([])`, and only that may render a
 *    surface's plain empty state.
 *
 * A failed read is never `[]`, `undefined`, `null` or a default value a
 * consumer could mistake for data: a consumer reaches the value only through
 * `status === "present"`.
 */

export type NetworkRead<T> =
    | { readonly status: "pending" }
    | { readonly status: "absent" }
    | { readonly status: "failed" }
    | { readonly status: "present"; readonly value: T };

/** A read that is not `present`: pending, absent or failed. */
export type UnreadState = Exclude<NetworkRead<never>, { status: "present" }>;

export const PENDING: UnreadState = Object.freeze({ status: "pending" as const });
export const ABSENT: UnreadState = Object.freeze({ status: "absent" as const });
export const FAILED: UnreadState = Object.freeze({ status: "failed" as const });

export function present<T>(value: T): NetworkRead<T> {
    return { status: "present", value };
}

/** A present read's value, or null while the read is pending, absent or
 *  failed: for a consumer that waits for the value and tells the three apart
 *  by `status`. */
export function presentValue<T>(read: NetworkRead<T>): T | null {
    return read.status === "present" ? read.value : null;
}

/** Map a present read's value; pending, absent and failed pass through. */
export function mapRead<T, U>(read: NetworkRead<T>, fn: (value: T) => U): NetworkRead<U> {
    return read.status === "present" ? present(fn(read.value)) : read;
}

/** The state of a read built from several when not all of them are present:
 *  `failed` when any one failed, else `absent` when any one answered with
 *  nothing, else `pending`. A combined read is never told as empty, nor as
 *  loading, because one of its parts could not be read. */
export function unreadOf(reads: readonly NetworkRead<unknown>[]): UnreadState {
    if (reads.some((r) => r.status === "failed")) return FAILED;
    if (reads.some((r) => r.status === "absent")) return ABSENT;
    return PENDING;
}

/** A wagmi / TanStack query as a `NetworkRead`: `success` is `present`, a
 *  query that errored is `failed`, and one still pending (or disabled) is
 *  `pending`. The bridge for chain reads made through `useReadContract`. */
export function queryRead<T>(query: { status: "pending" | "error" | "success"; data: T | undefined }): NetworkRead<T> {
    if (query.status === "error") return FAILED;
    if (query.status === "success" && query.data !== undefined) return present(query.data);
    return PENDING;
}

/** Run one read: a resolved value is `present`, a throw is `failed` (warned
 *  under `label`). */
export async function readNetwork<T>(label: string, load: () => Promise<T>): Promise<NetworkRead<T>> {
    try {
        return present(await load());
    } catch (err) {
        console.warn(`[${label}] network read failed:`, err);
        return FAILED;
    }
}

/** A read whose load resolves to null when the network answered with no
 *  document: a present null is `absent`; a throw stays `failed`. */
export async function readNetworkDocument<T>(label: string, load: () => Promise<T | null>): Promise<NetworkRead<T>> {
    const read = await readNetwork(label, load);
    return read.status === "present" ? (read.value === null ? ABSENT : present(read.value)) : read;
}

/** Inside an effect: hand `pending`'s value to `apply` unless the effect was
 *  cleaned up first (its inputs changed, or the component unmounted), so a
 *  late answer never overwrites a newer one. Returns the cleanup, for the
 *  effect to return. */
export function applyUntilCleanup<T>(pending: Promise<T>, apply: (value: T) => void): () => void {
    let canceled = false;
    void pending.then((value) => {
        if (!canceled) apply(value);
    });
    return () => {
        canceled = true;
    };
}

/** The load kept in `cache` under `key`, started by `load` the first time it
 *  is asked for. An answer `keep` refuses is forgotten and asked again the
 *  next time; any other is kept. By default that is null, which a load that
 *  met a failed read may resolve to. */
export function loadOncePerKey<K, V>(
    cache: Map<K, Promise<V>>,
    key: K,
    load: () => Promise<V>,
    keep: (value: V) => boolean = (value) => value !== null,
): Promise<V> {
    let pending = cache.get(key);
    if (!pending) {
        pending = load();
        void pending.then((value) => { if (!keep(value)) cache.delete(key); });
        cache.set(key, pending);
    }
    return pending;
}

/** One load in flight per key, shared by every caller that asks while it
 *  runs, and forgotten when it ends, however it ends: the next call loads
 *  again. */
export function shareInFlight<K, V>(inFlight: Map<K, Promise<V>>, key: K, load: () => Promise<V>): Promise<V> {
    let running = inFlight.get(key);
    if (!running) {
        running = load();
        inFlight.set(key, running);
        const ended = () => inFlight.delete(key);
        running.then(ended, ended);
    }
    return running;
}
