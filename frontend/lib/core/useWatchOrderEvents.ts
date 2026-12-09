/**
 * useWatchOrderEvents — live order and process events, the wagmi half of the
 * Core's event reads. The history half (`getCoreEvents` and the cached
 * queries) is `@/lib/core/indexer`, which imports nothing from `wagmi`; this
 * hook reads the page's chain id from wagmi (`useChainId`), so it runs only
 * under a wallet provider.
 *
 * The watcher is driven by the chain's blocks, never by a filter: on each new
 * head the scan client reports (`watchScanHead`), it scans the event cache
 * from its cursor (`getCoreLogs`) and delivers the rows it has not delivered
 * yet. So every row it delivers is a row the history holds, read through the
 * one endpoint the history is read through, and a watcher that cannot read
 * says so: its state is `failed` until a scan answers again.
 */

import { useEffect, useRef, useState } from "react";
import { useChainId } from "wagmi";
import type { CoreEvents, ResolutionUniverse } from "@figaro-protocol/sdk";
import { FAILED, PENDING, present, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { watchScanHead, type HistoryReadOptions } from "./eventCache";
import { ORDER_EMITTERS, getCoreLogs, parseCoreLogsByPath, type IndexedLog } from "./indexer";

/** A log's place on the chain: its block, its transaction and its index there,
 *  the key the event cache dedupes by. */
const logKey = (log: IndexedLog): string => `${log.blockNumber}:${log.transactionHash}:${log.logIndex}`;

/**
 * Live order and process events from every order emitter, parsed, delivered
 * to `onEvents` as the chain's blocks bring them. A batch-path order reaches
 * a reader exactly as a direct one does. Each delivery is one path's events,
 * named by `path`: the emitter's address says which path a log is on.
 *
 * The first scan, at mount, delivers every row the history holds; each later
 * scan, on a new head, delivers the rows past it. A consumer applies a row it
 * already holds as a no-op (the SDK's fold keys an order by its hash), so a
 * row that landed between the consumer's own history read and the watcher's
 * first scan is never lost.
 *
 * Returns the watcher's state: `pending` until its first scan answers,
 * `present` once its last scan answered, `failed` while a head poll or a scan
 * reaches no answer. A consumer whose rows the watcher keeps current
 * reads `failed` while the watcher does: what it shows cannot be told
 * current, and nothing stands in for it. `onEvents` may change between
 * renders; the watcher holds the latest through a ref. `read.ownAct`: the
 * consumer's rows decide a party's own act, so a disagreement with the
 * wallet's service never fails its scans (`HistoryReadOptions`).
 */
export function useWatchOrderEvents(
    onEvents: (events: CoreEvents, path: ResolutionUniverse) => void,
    enabled = true,
    read: HistoryReadOptions = {},
): NetworkRead<true> {
    const ownAct = read.ownAct === true;
    const chainId = useChainId();
    const onEventsRef = useRef(onEvents);
    useEffect(() => {
        onEventsRef.current = onEvents;
    }, [onEvents]);
    const emittersKey = ORDER_EMITTERS().filter((a) => !!a).join(",");
    const on = enabled && emittersKey !== "" && !!chainId;
    const [watch, setWatch] = useState<NetworkRead<true>>(PENDING);
    // A watcher whose inputs changed starts again from pending, set during
    // render (`useDepsChanged`); the effect reads only.
    if (useDepsChanged([on, emittersKey, chainId])) setWatch(PENDING);

    useEffect(() => {
        if (!on) return;
        let stopped = false;
        const delivered = new Set<string>();
        let scanning = false;
        let again = false;

        const scan = async (): Promise<void> => {
            if (scanning) {
                again = true;
                return;
            }
            scanning = true;
            try {
                const { committed, resolved, processResolved } = await getCoreLogs(chainId, { ownAct });
                if (stopped) return;
                const fresh = (rows: IndexedLog[]) => rows.filter((log) => {
                    const key = logKey(log);
                    if (delivered.has(key)) return false;
                    delivered.add(key);
                    return true;
                });
                const logs = { committed: fresh(committed), resolved: fresh(resolved), processResolved: fresh(processResolved) };
                for (const { path, events } of parseCoreLogsByPath(logs)) onEventsRef.current(events, path);
                setWatch(present(true));
            } catch (err) {
                if (stopped) return;
                console.warn("[useWatchOrderEvents] scan failed:", err);
                setWatch(FAILED);
            } finally {
                scanning = false;
                if (again && !stopped) {
                    again = false;
                    void scan();
                }
            }
        };

        void scan();
        const unwatch = watchScanHead(
            () => void scan(),
            (err) => {
                if (stopped) return;
                console.warn("[useWatchOrderEvents] head poll failed:", err);
                setWatch(FAILED);
            },
        );
        return () => {
            stopped = true;
            unwatch();
        };
    }, [on, emittersKey, chainId, ownAct]);

    return watch;
}
