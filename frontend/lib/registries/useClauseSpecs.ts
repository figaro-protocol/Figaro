"use client";

/**
 * useClauseSpecs — warms the clause-spec cache from chain → IPFS.
 *
 * Reads every `Registered` event (`useAllRegisteredClauses`) and fetches
 * each clause's spec from its on-chain `contentURI` into the module cache
 * (`loadClauseSpec`). Once `loaded` is true, the synchronous reads in
 * `clauseSpecSource` (getClauseSpec /
 * describeAttestation / groupClausesByArticle / clauseNestsUnder) resolve for every
 * registered clause.
 *
 * This is the clause analog of the process design loader: spec-consuming surfaces
 * call this and gate their render on `loaded`, so nothing reads a half-warm
 * cache. The cache is a module singleton, so the fetch happens once per spec
 * across the whole app; `version` bumps as specs resolve so dependents recompute.
 *
 * `loaded` means the load pass FINISHED — every registered spec reached a
 * terminal state (cached, or failed and skipped) — NOT that every spec cached.
 * Open-world registration is permissionless, so a single adversarial clause
 * (dead URI, hash mismatch, unparseable spec) must degrade to "skip that one,
 * render the rest," never wedge every clause surface for every user. Consumers
 * read each spec via `getClauseSpec` (undefined = skipped) and fall back per-clause.
 *
 * A skip is not final: a spec whose gateway read failed (the public gateway
 * has not found a fresh pin yet) is re-read on `contentRetryDelayMs`'s
 * schedule while any consumer is mounted, and `version` bumps as it lands —
 * so a freshly registered clause fills in without a reload. Only PERMANENT
 * failures (`getClauseSpecLoadError`: integrity mismatch, unparseable spec)
 * are excluded from the re-read.
 */

import { useEffect, useMemo, useState } from "react";
import { useAllRegisteredClauses } from "./useClauseRegistry";
import { getClauseSpec, getClauseSpecLoadError, loadClauseSpec } from "@/lib/shared/clauseSpecSource";
import { contentRetryDelayMs } from "@/lib/shared/ipfsService";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { presentValue } from "@/lib/shared/networkRead";

export interface ClauseSpecsState {
    /** True once the registry has been read AND every registered clause's spec
     *  is in the cache. */
    loaded: boolean;
    /** How many registered clauses currently have a cached spec. */
    loadedCount: number;
    /** Total registered clauses (null while the registry read is in flight). */
    total: number | null;
    /** True when the registry read ended with no clauses to load, because it
     *  failed or had nothing to read (no list of keys named): nothing is known
     *  of the clauses, so a consumer shows no reading line and no terms
     *  (docs/OPEN_WORLD.md § 1). False while the read is in flight and once it
     *  resolved. */
    failed: boolean;
    /** True when the registry read itself failed, the one case a page may say
     *  that the network could not be read. */
    readFailed: boolean;
    /** Per-spec load failures (unreachable gateway, parse error, id mismatch). */
    errors: string[];
    /** Bumps each time a batch of specs resolves — a dependency handle for
     *  consumers that read the sync cache. */
    version: number;
}

// lint-allow-duplicate-symbol: the hook that loads the registered clauses' specs (the SDK's ClauseSpec documents) into the cache
export function useClauseSpecs(): ClauseSpecsState {
    const { read } = useAllRegisteredClauses();
    const events = presentValue(read);
    // Nothing to wait for: the read failed, or answered with nothing to read
    // (no list of keys named). `readFailed` tells the first apart.
    const failed = read.status === "absent" || read.status === "failed";
    const readFailed = read.status === "failed";
    const [version, setVersion] = useState(0);
    const [errors, setErrors] = useState<string[]>([]);
    /** True once the load pass for the current `events` set has completed — every
     *  spec fetch resolved or rejected. This is the terminal-state signal that
     *  makes a failed clause a SKIP, not a permanent block. */
    const [settled, setSettled] = useState(false);

    // A new clause set is unsettled from the render it arrives in
    // (`useDepsChanged`); the effect loads the specs only.
    const eventsChanged = useDepsChanged([events]);
    if (eventsChanged && events) setSettled(false);

    useEffect(() => {
        if (!events) return;
        let canceled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const pending = events.filter((e) => e.contentURI && e.clauseKey);
        /** One read pass over `batch`; the first pass fixes `loaded`, later
         *  passes re-read what is still unresolved and stop when nothing is. */
        const pass = (batch: typeof pending, attempt: number) => {
            Promise.allSettled(batch.map((e) => loadClauseSpec(e.clauseKey, e.contentURI))).then((results) => {
                if (canceled) return;
                setErrors(results.flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : [])));
                setSettled(true);
                setVersion((v) => v + 1);
                const unresolved = batch.filter(
                    (e) => getClauseSpec(e.clauseKey) === undefined && getClauseSpecLoadError(e.clauseKey) === undefined,
                );
                if (unresolved.length === 0) return;
                timer = setTimeout(() => pass(unresolved, attempt + 1), contentRetryDelayMs(attempt));
            });
        };
        pass(pending, 0);
        return () => {
            canceled = true;
            if (timer !== undefined) clearTimeout(timer);
        };
    }, [events]);

    return useMemo<ClauseSpecsState>(() => {
        const total = events?.length ?? null;
        const loadedCount = (events ?? []).filter((e) => getClauseSpec(e.clauseKey) !== undefined).length;
        // loaded = the registry read resolved AND the load pass finished (each
        // spec terminal). A FAILED registry read is never loaded. Resolved-empty
        // (a genuinely empty registry) completes immediately and counts as loaded:
        // absence is a real state. Partial spec failure DEGRADES — the pass still
        // completes, `loadedCount` reflects what cached, consumers skip the rest.
        const loaded = total !== null && settled;
        return {
            loaded,
            loadedCount,
            total,
            failed,
            readFailed,
            errors,
            version,
        };
        // `version` is intentionally a dep: it bumps after loads resolve so
        // `loadedCount` is recounted from the now-warm cache.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [events, failed, readFailed, errors, version, settled]);
}
