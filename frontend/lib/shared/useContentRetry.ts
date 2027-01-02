"use client";

/**
 * useContentRetry — reads pinned content again for as long as some of it could
 * not be read, on the content-retry schedule (`contentRetryDelayMs`). The
 * reader lists the number this returns among its effect's dependencies, so
 * each change of it reads once more.
 */

import { useEffect, useState } from "react";
import { scheduleContentRetry } from "@/lib/shared/ipfsService";

export function useContentRetry(unread: boolean): number {
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!unread) return;
        const timers = new Set<ReturnType<typeof setTimeout>>();
        scheduleContentRetry(timers, attempt, () => setAttempt(attempt + 1));
        return () => {
            for (const timer of timers) clearTimeout(timer);
        };
    }, [unread, attempt]);
    return attempt;
}
