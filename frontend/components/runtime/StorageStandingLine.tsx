"use client";

/**
 * StorageStandingLine — what this browser says of the storage that holds a
 * wallet's private content: whether it keeps it when it runs short of space,
 * and how much it uses of the quota it reports. When the holder keeps at least
 * one entry, the line asks the browser to keep the storage (`persist()`), and
 * then shows the browser's own answer (`lib/shared/storage.ts`). Where the
 * browser does not answer, the line says so and shows no value in its place.
 * It speaks of this browser only: the export is the copy that leaves it.
 */
import { useEffect, useState } from "react";
import { askStoragePersistence, readStorageStanding, type StorageStanding } from "@/lib/shared/storage";

interface Props {
    /** How many private entries the holder keeps in this browser. */
    count: number;
}

/** A byte count in KiB, MiB or GiB, rounded to one decimal. */
function bytes(n: number): string {
    const units = ["KiB", "MiB", "GiB"];
    let value = n / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value.toFixed(1)} ${units[unit]}`;
}

export function StorageStandingLine({ count }: Props) {
    // undefined while the read is in flight; null where the browser offers no answer.
    const [standing, setStanding] = useState<StorageStanding | null | undefined>(undefined);

    useEffect(() => {
        let canceled = false;
        void (async () => {
            if (count > 0) await askStoragePersistence();
            const read = await readStorageStanding();
            if (!canceled) setStanding(read);
        })();
        return () => {
            canceled = true;
        };
    }, [count]);

    if (standing === undefined) {
        return <p className="text-xs text-ink-muted" data-testid="storage-standing-loading">Reading what this browser says of its storage…</p>;
    }
    if (standing === null) {
        return (
            <p className="text-xs text-ink-body" data-testid="storage-standing-unanswered">
                This browser does not say whether it keeps this storage when it runs short of space. Export to keep a copy.
            </p>
        );
    }
    const kept =
        standing.persisted === true
            ? "This browser says it keeps this storage when it runs short of space."
            : standing.persisted === false
                ? "This browser says it may clear this storage when it runs short of space: export to keep a copy."
                : "This browser does not say whether it keeps this storage when it runs short of space.";
    return (
        <p className="text-xs text-ink-body" data-testid="storage-standing">
            <span data-testid="storage-standing-persisted">{kept}</span>
            {standing.usage !== null && standing.quota !== null ? (
                <span data-testid="storage-standing-estimate">
                    {" "}It reports {bytes(standing.usage)} used for this site, of {bytes(standing.quota)} it allows.
                </span>
            ) : null}
            {" "}This covers this browser only.
        </p>
    );
}
