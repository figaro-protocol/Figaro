"use client";

import { useCallback, useState } from "react";
import { useMounted } from "@/lib/shared/useMounted";
import Link from "@/components/shared/Link";
import { Button } from "@/components/ui/Button";
import {
    deleteNamedDraft,
    listNamedDrafts,
    type DraftIndexEntry,
} from "@/lib/designer/syntheticDesignStore";
import { formatRelative } from "@/lib/shared/formatTimestamp";
import { designerEditHref } from "@/lib/designer/forkAssembly";
import { designerViewHref } from "@/lib/shared/designerViewHref";

export function DraftsList() {
    const [drafts, setDrafts] = useState<DraftIndexEntry[] | null>(null);
    // The drafts live in this browser's storage: read once the page renders on
    // the client (`useMounted` is false through hydration), during render.
    const mounted = useMounted();
    if (mounted && drafts === null) setDrafts(listNamedDrafts());

    const refresh = useCallback(() => {
        setDrafts(listNamedDrafts());
    }, []);

    const handleDelete = useCallback(
        (slug: string, name: string) => {
            const ok = typeof window === "undefined"
                ? true
                : window.confirm(`Delete draft "${name}"? This cannot be undone.`);
            if (!ok) return;
            deleteNamedDraft(slug);
            refresh();
        },
        [refresh],
    );

    if (drafts === null) {
        // Render nothing during the SSR / first paint to avoid a hydration flicker.
        return null;
    }

    if (drafts.length === 0) {
        return (
            <p className="text-sm text-ink-muted" data-testid="drafts-empty">
                You don&apos;t have any saved drafts yet. Save the canvas as a draft from the designer toolbar to see it here.
            </p>
        );
    }

    return (
        <ul className="space-y-3" data-testid="drafts-list">
            {drafts.map((d) => (
                <li
                    key={d.slug}
                    className="rounded-lg border border-default bg-paper px-5 py-3 flex items-center gap-4"
                    data-testid={`draft-row-${d.slug}`}
                >
                    <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-ink-primary truncate">
                            {d.name || <span className="font-normal italic text-ink-muted">Untitled</span>}
                        </p>
                        <p className="font-mono text-[11px] text-ink-muted mt-0.5">/{d.slug}</p>
                        <p className="text-xs text-ink-muted mt-1">
                            {d.orderCount} order{d.orderCount === 1 ? "" : "s"} · last edited {formatRelative(d.updatedAt)}
                        </p>
                    </div>
                    <div className="flex flex-col gap-2 shrink-0">
                        <Link
                            href={designerEditHref(d.slug)}
                            className="text-xs px-3 py-1.5 rounded border border-ink-heading bg-paper hover:bg-subtle text-ink-primary text-center"
                        >
                            Edit
                        </Link>
                        <Link
                            href={designerViewHref(d.slug)}
                            className="text-xs px-3 py-1.5 rounded border border-default bg-paper hover:border-default-strong text-ink-body text-center"
                            data-testid={`draft-inspect-${d.slug}`}
                        >
                            Inspect
                        </Link>
                        <Button
                            type="button"
                            variant="outline"
                            size="compact"
                            onClick={() => handleDelete(d.slug, d.name)}
                            className="py-1.5 rounded border-error/40 hover:bg-paper hover:border-error text-error-fg text-center"
                            data-testid={`draft-delete-${d.slug}`}
                        >
                            Delete
                        </Button>
                    </div>
                </li>
            ))}
        </ul>
    );
}

