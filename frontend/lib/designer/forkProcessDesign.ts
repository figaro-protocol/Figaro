/**
 * forkPublishedProcessDesign — the one "fork this published process design as a new
 * local draft, then open it in the editor" handler. Used by both
 * `PublishedList` (fork from the process designs index) and `ViewProcessDesignClient`
 * (fork from the inspect page). `designerEditHref` is the one spelling of the
 * editor's route for a named draft.
 *
 * What the helper owns:
 *   - The fork's slug: `${sourceSlug}-fork`, made unique (collisions get
 *     `-2`, `-3`, …). No prompt: a native dialog is auto-dismissed by any
 *     automated browser and reads as a dead button to whoever drives one
 *     (beta r4, the founder), and a local draft's slug is a working name,
 *     not its identity — the process design hash is.
 *   - Process design → draft hydration via `processDesignToDraft`.
 *   - Persisting the new draft to localStorage.
 *   - Opening the editor on the new draft, or an alert naming the failure.
 *
 * What the helper does NOT own (caller's responsibility):
 *   - Reading the hydrated process design (callers already have it — e.g. the
 *     view page already read it to render the canvas).
 *   - The router (it lives in component scope; the caller passes it).
 */

import {
    saveNamedDraft,
    uniqueDraftSlug,
} from "./syntheticDesignStore";
import { processDesignToDraft } from "./processDesignToDraft";
import { extractErrorMessage } from "@/lib/shared/errors";
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";

/** The editor's route for the named draft `slug`. */
export function designerEditHref(slug: string): string {
    return `/processes/designer/edit?slug=${encodeURIComponent(slug)}`;
}

export function forkPublishedProcessDesign(
    sourceSlug: string,
    hydrated: HydratedProcessDesign,
    router: { push: (href: string) => void },
): void {
    try {
        const finalSlug = uniqueDraftSlug(`${sourceSlug}-fork`);
        saveNamedDraft(processDesignToDraft(hydrated, { slug: finalSlug }));
        router.push(designerEditHref(finalSlug));
    } catch (err) {
        window.alert(`Fork failed: ${extractErrorMessage(err, "unknown error")}`);
    }
}
