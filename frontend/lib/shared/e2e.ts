import { TEST_HELPERS_ENABLED } from "@/lib/shared/testHelpers";
import { readStorage, writeStorage } from "@/lib/shared/storage";

export type E2EMode = "mock" | "devnet" | null;

const E2E_MODE_STORAGE_KEY = "figaro:e2e-mode";

export function getE2EModeFromSearchParams(search: string | URLSearchParams): E2EMode {
    const params = typeof search === "string"
        ? new URLSearchParams(search.startsWith("?") ? search : `?${search}`)
        : search;
    const mode = params.get("e2e");

    return mode === "mock" || mode === "devnet" ? mode : null;
}

/**
 * Detect the e2e session mode for the current page.
 *
 * The URL query string (`?e2e=mock` / `?e2e=devnet`) is the authoritative
 * source. When present it is mirrored into sessionStorage so subsequent
 * client-side navigations within the same tab still report the mode —
 * Next.js `<Link>` does not propagate query params by default, and the
 * mock event-store module is shared across all routes anyway.
 *
 * Production builds return null unless the build carried the explicit
 * NEXT_PUBLIC_ENABLE_TEST_HELPERS opt-in — the e2e rehearsal build does
 * (Playwright webServer prod mode); a real deployment never does, so its
 * build inlines the hard-off.
 */
export function getE2EModeSession(): E2EMode {
    if (typeof window === "undefined") return null;
    // Same-layer sibling: testHelpers.ts is lib/shared/, not lib/core/, so
    // importing it carries no cross-layer weight. Scoped to the production
    // branch only — TEST_HELPERS_ENABLED's own URL fallback is a MODULE-INIT-
    // TIME read of window.location.search, which would go stale across a
    // client-side navigation that adds ?e2e= after the first load; the
    // production branch never reaches that fallback (it resolves purely from
    // the build-time env var), so consulting it here is safe, and the live
    // urlMode/sessionStorage read below stays the sole source outside production.
    if (process.env.NODE_ENV === "production" && !TEST_HELPERS_ENABLED) return null;

    const urlMode = getE2EModeFromSearchParams(window.location.search);
    if (urlMode) {
        // sessionStorage unavailable (e.g. private mode) — URL detection
        // alone still works for any page that carries the query param.
        writeStorage(E2E_MODE_STORAGE_KEY, urlMode, "session");
        return urlMode;
    }

    const stored = readStorage(E2E_MODE_STORAGE_KEY, "session");
    return stored === "mock" || stored === "devnet" ? stored : null;
}

export function isE2EMockSession(): boolean {
    return getE2EModeSession() === "mock";
}

export function isE2EDevnetSession(): boolean {
    return getE2EModeSession() === "devnet";
}

const E2E_CHANNEL_STORAGE_KEY = "figaro:e2e-channel";

/**
 * Whether this e2e devnet session runs with no message transport: the page
 * named `?e2e-channel=none`, mirrored into sessionStorage as the mode is. The
 * channel factory then gives every pair the links-only floor
 * (`lib/data/handoff/channel.ts`), so a spec drives a trade whose orders
 * travel only as copied links. Outside a devnet session it is always false.
 */
export function isE2ELinksOnlySession(): boolean {
    if (!isE2EDevnetSession()) return false;
    const urlChannel = new URLSearchParams(window.location.search).get("e2e-channel");
    if (urlChannel !== null) {
        writeStorage(E2E_CHANNEL_STORAGE_KEY, urlChannel, "session");
        return urlChannel === "none";
    }
    return readStorage(E2E_CHANNEL_STORAGE_KEY, "session") === "none";
}
