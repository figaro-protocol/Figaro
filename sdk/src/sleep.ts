/** Resolve after `ms` milliseconds: the one wait the SDK's polling and retry loops share. */
// lint-allow-duplicate-symbol: the published SDK exports no timer helper, so the frontend keeps its own one-line wait (frontend/lib/shared/sleep.ts) rather than widen the SDK's public interface.
export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
