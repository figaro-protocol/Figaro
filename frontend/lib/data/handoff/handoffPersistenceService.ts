import { removeOrderEcdhKeypair } from "@/lib/data/handoff/ecdh";
import { readJsonStorage, writeJsonStorage } from "@/lib/shared/storage";

/**
 * handoffPersistenceService — the resolution-path PURGE choreography for
 * per-order ceremony key material.
 *
 * GDPR posture: the per-order ceremony keys are EPHEMERAL by construction —
 * their one store is the ecdh sessionStorage store
 * (`lib/data/handoff/ecdh.ts`: per-order keypairs, tab-close clearing, its own
 * abandoned-ceremony age sweep). This service adds the resolution-path purge:
 * when an order resolves (`useHandoffCleanup` watching OrderResolved), the
 * keypair of each of its ceremonies is removed immediately or after a
 * configured grace period. Deleting a key is crypto-shredding — the encrypted
 * channel blobs become permanently unreadable, which is the deletability the
 * layered-evidence pattern promises. It reaches the sealed blobs only: a copy
 * the receiver opened and kept is the receiver's own (`lib/core/witnessContent.ts`).
 *
 * One key outlives the tab, and it is no ceremony key: the wallet's own
 * sealing key, whose public half a member publishes and whose private half
 * opens the orders sealed to it (`lib/core/witnessContent.ts`, beside the
 * kept copies, one per wallet and chain). It is the holder's to export and
 * remove, as the kept copies are, and no resolution purges it, since it opens
 * every order sealed to the wallet. The only thing this service keeps in
 * localStorage is the purge QUEUE — pseudonymous order references plus
 * timestamps, never key material.
 */

interface PurgeEntry {
    processId: string;
    orderId: string;
    purgeAfter: number;
}

export interface HandoffPersistenceService {
    /** Remove the order's ECDH keypair NOW — crypto-shredding on resolution. */
    purgeHandoffArtifacts(address: string, processId: string, orderId: string): void;
    /** Purge now (no grace) or enqueue for `sweepDuePurges` after the grace period. */
    schedulePurge(address: string, processId: string, orderId: string, gracePeriodMs: number): void;
    /** Execute queued purges whose grace period has elapsed. */
    sweepDuePurges(address: string, now?: number): void;
}

export const HANDOFF_PURGE_QUEUE_KEY = "figaro-handoff-purge-queue";

function readPurgeQueue(): PurgeEntry[] {
    return readJsonStorage<PurgeEntry[]>(HANDOFF_PURGE_QUEUE_KEY, []);
}

function writePurgeQueue(queue: PurgeEntry[]) {
    writeJsonStorage(HANDOFF_PURGE_QUEUE_KEY, queue);
}

class DefaultHandoffPersistenceService implements HandoffPersistenceService {
    purgeHandoffArtifacts(address: string, _processId: string, orderId: string): void {
        removeOrderEcdhKeypair(address, orderId);
    }

    schedulePurge(address: string, processId: string, orderId: string, gracePeriodMs: number): void {
        if (gracePeriodMs <= 0) {
            this.purgeHandoffArtifacts(address, processId, orderId);
            return;
        }

        const queue = readPurgeQueue();
        const alreadyQueued = queue.some(
            (entry) => entry.processId === processId && entry.orderId === orderId,
        );

        if (!alreadyQueued) {
            queue.push({ processId, orderId, purgeAfter: Date.now() + gracePeriodMs });
            writePurgeQueue(queue);
        }
    }

    sweepDuePurges(address: string, now = Date.now()): void {
        const queue = readPurgeQueue();
        const remaining: PurgeEntry[] = [];

        for (const entry of queue) {
            if (now >= entry.purgeAfter) {
                this.purgeHandoffArtifacts(address, entry.processId, entry.orderId);
            } else {
                remaining.push(entry);
            }
        }

        if (remaining.length !== queue.length) {
            writePurgeQueue(remaining);
        }
    }
}

export const DEFAULT_HANDOFF_PERSISTENCE_SERVICE: HandoffPersistenceService =
    new DefaultHandoffPersistenceService();
