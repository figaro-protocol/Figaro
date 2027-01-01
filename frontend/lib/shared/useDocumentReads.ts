"use client";

/**
 * useDocumentReads — the one way a list reads the document behind each of its
 * items: each item once, lazily, by its key, and again on the content-retry
 * schedule (`contentRetryDelayMs`) while `rereads` says so. The reads live as
 * long as the component: an answer that arrives after it is gone changes
 * nothing and schedules nothing.
 *
 * `keyOf`, `fetchDocument` and `rereads` must be stable across renders
 * (module scope), as an effect's dependencies are.
 */

import { useEffect, useRef, useState } from "react";
import { scheduleContentRetry } from "@/lib/shared/ipfsService";
import { FAILED, present, type NetworkRead } from "@/lib/shared/networkRead";

/** Each item's read by its key: none while its first read is in flight,
 *  `present(null)` when the network answered with no such document, `failed`
 *  when no gateway answered. */
export type DocumentReads<T> = Readonly<Record<string, NetworkRead<T | null>>>;

export function useDocumentReads<Item, T>(
    items: readonly Item[],
    keyOf: (item: Item) => string,
    fetchDocument: (item: Item) => Promise<T | null>,
    /** Whether an item whose read was `absent` or `failed` is read again. */
    rereads: (outcome: "absent" | "failed", item: Item) => boolean,
): DocumentReads<T> {
    const [reads, setReads] = useState<DocumentReads<T>>({});
    const started = useRef(new Set<string>());
    const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        const pending = timers.current;
        return () => {
            mounted.current = false;
            for (const timer of pending) clearTimeout(timer);
            pending.clear();
        };
    }, []);

    useEffect(() => {
        const read = (item: Item, attempt: number) => {
            const settle = (answer: NetworkRead<T | null>, unread: "absent" | "failed" | null) => {
                if (!mounted.current) return;
                setReads((prev) => ({ ...prev, [keyOf(item)]: answer }));
                if (unread && rereads(unread, item)) scheduleContentRetry(timers.current, attempt, () => read(item, attempt + 1));
            };
            void fetchDocument(item).then(
                (doc) => settle(present(doc), doc === null ? "absent" : null),
                () => settle(FAILED, "failed"),
            );
        };
        for (const item of items) {
            const key = keyOf(item);
            if (started.current.has(key)) continue;
            started.current.add(key);
            read(item, 0);
        }
    }, [items, keyOf, fetchDocument, rereads]);

    return reads;
}
