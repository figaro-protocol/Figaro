"use client";

/**
 * NewProcessDesignClient — thin wrapper that maps /processes/designer/new query
 * params onto the shared <DesignerCanvas>. All canvas state, autosave,
 * drawer, and prose-sheet logic lives in DesignerCanvas.
 *
 * Query params:
 *   - ?draft=<slug>  — open a named draft; the URL becomes
 *                      /processes/designer/edit?slug=<slug>, the route
 *                      whose reload resumes that draft's autosave.
 *   - ?fresh=1       — clear the new design's autosave and start blank.
 *   - (none)         — resume the new design's autosave if present.
 */

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { DesignerCanvas, type DesignerSeed } from "../_components/DesignerCanvas";
import { designerEditHref } from "@/lib/designer/forkProcessDesign";

export function NewProcessDesignClient() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const draftParam = searchParams?.get("draft") ?? null;
    const freshParam = searchParams?.get("fresh") ?? null;

    // Compute the seed once. Subsequent search-param changes (e.g., our
    // own router.replace below) don't re-seed an active session.
    const [seed] = useState<DesignerSeed>(() => {
        if (draftParam) return { kind: "draft", slug: draftParam };
        if (freshParam) return { kind: "blank" };
        return { kind: "fresh" };
    });

    // Strip the query params after consuming them so a page refresh
    // doesn't re-trigger the seed and clobber in-progress work.
    useEffect(() => {
        if (draftParam) {
            router.replace(designerEditHref(draftParam), { scroll: false });
        } else if (freshParam) {
            router.replace("/processes/designer/new", { scroll: false });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return <DesignerCanvas seed={seed} />;
}
