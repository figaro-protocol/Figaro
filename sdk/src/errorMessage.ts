/**
 * How a failure is worded. No import, so Node runs this file with its types
 * stripped: the repository's scripts read it with no build
 * (`scripts/url-host.mjs`).
 */

/** The short text of a thrown value: an error's message, or the value itself. */
export function errorMessage(thrown: unknown): string {
    return thrown instanceof Error ? thrown.message : String(thrown);
}
