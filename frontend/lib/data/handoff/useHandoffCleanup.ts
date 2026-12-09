"use client";

/**
 * Watches for the terminal order event — OrderResolved, at FigaroCore and at
 * FigaroBatchVerifier (FigaroCore has NO
 * cancel, and `resolveProcess` emits OrderResolved for EVERY order before the
 * one ProcessResolved) — and purges the ECDH ephemeral keypair of every
 * ceremony of the order (sessionStorage ecdh store) via handoffPersistenceService: the
 * crypto-shredding leg of the layered-evidence pattern.
 *
 * The key material is sessionStorage-backed, so it goes when the tab closes
 * for good, even for an order that is abandoned rather than resolved (a
 * restored or duplicated tab carries it over); this hook is the
 * same-session purge on the resolution path, and the mount-time sweeps bound
 * abandoned-ceremony residue by age. A grace period (default 0 — immediate)
 * can be configured per-instance: during it the purge sits queued under
 * `purgeAfter`, and the mount-time sweep executes deferred deletions.
 */

import { useCallback, useEffect, useRef } from "react";
import { useAccount } from "wagmi";
import type { CoreEvents } from "@figaro-protocol/sdk";
import { useWatchOrderEvents } from "@/lib/core/useWatchOrderEvents";
import { isE2EMockSession } from "@/lib/shared/e2e";
import type { HandoffPersistenceService } from "@/lib/data/handoff/handoffPersistenceService";
import { sweepStaleEcdhKeypairs } from "@/lib/data/handoff/ecdh";
import { useRuntimeServices } from "@/lib/data/runtimeServicesContext";

/** Age bound for ABANDONED-ceremony ephemeral key material. An order that never
 *  resolves has no terminal event to trigger the resolution-path purge; this
 *  bounds its key residue as of each mount of this hook. Chosen generously so it
 *  never races a slow-but-live ceremony (a counterparty taking hours to answer
 *  a delivery-address exchange): 24h is far beyond any real handoff, and
 *  sessionStorage goes when the tab closes for good. The precise per-order
 *  signature deadline is not surfaced in the client order model, so the sweep
 *  (`sweepStaleEcdhKeypairs`) uses the keypair's own creation stamp. */
const EPHEMERAL_HANDOFF_KEY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

interface UseHandoffCleanupOpts {
    /** Milliseconds to wait after terminal event before purging (default 0). */
    gracePeriodMs?: number;
    handoffPersistence?: HandoffPersistenceService;
}

export function useHandoffCleanup(opts: UseHandoffCleanupOpts = {}) {
    const runtimeServices = useRuntimeServices();
    const { gracePeriodMs = 0, handoffPersistence = runtimeServices.handoffPersistence } = opts;
    const { address } = useAccount();
    const isE2EMock = isE2EMockSession();
    const processedRef = useRef<Set<string>>(new Set());

    // ── Sweep deferred purges + stale abandoned-ceremony keypairs on mount ──
    useEffect(() => {
        if (!address) return;
        handoffPersistence.sweepDuePurges(address);
        // Abandoned-ceremony sweep: an order that never resolves has no
        // terminal event, so its keypair is bounded by age instead.
        sweepStaleEcdhKeypairs(Date.now(), EPHEMERAL_HANDOFF_KEY_MAX_AGE_MS);
    }, [address, handoffPersistence]);

    // ── Watch OrderResolved ─────────────────────────────────────────
    // The order watcher, on both emitters: FigaroCore (direct path) and
    // FigaroBatchVerifier, which emits the same OrderResolved for every
    // batched order. It scans the event cache on each new head, so a purge
    // follows a resolution the history holds. Its first scan hands over every
    // resolution already in the history, and a key of an order resolved
    // before this page opened is purged too.
    const onEvents = useCallback((events: CoreEvents) => {
        if (!address) return;
        for (const { orderHash, processId } of events.orderResolved) {
            const key = `${processId}:${orderHash}`;
            if (processedRef.current.has(key)) continue;
            processedRef.current.add(key);
            handoffPersistence.schedulePurge(address, processId, orderHash, gracePeriodMs);
        }
    }, [address, handoffPersistence, gracePeriodMs]);
    useWatchOrderEvents(onEvents, !!address && !isE2EMock);

    // No ProcessResolved watcher: `resolveProcess` emits OrderResolved for
    // every order in the same transaction (FigaroCore.sol — per-order event
    // inside the loop, ProcessResolved once after), so the per-order watcher
    // above already purges the whole process. The former "all"-scope branch
    // enumerated the deleted durable key/intent stores and died with them.
}

