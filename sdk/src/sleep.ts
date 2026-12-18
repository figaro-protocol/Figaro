/** Resolve after `ms` milliseconds: the one wait the SDK's and the frontend's polling
 *  and retry loops share. `sleep(0)` yields to the event loop, so a line set just
 *  before renders before the next step runs. */
export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
