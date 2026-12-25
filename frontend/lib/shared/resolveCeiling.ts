/** Whether a process is near the chain's atomic-resolve ceiling: at most a
 *  twentieth of the cap is left, and never less than one order. The pages
 *  that show a process's depth against the cap warn from here. */
export function nearResolveCeiling(capacity: { remaining: number; cap: number }): boolean {
    return capacity.remaining <= Math.max(1, Math.floor(capacity.cap / 20));
}
