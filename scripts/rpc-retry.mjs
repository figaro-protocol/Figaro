// How a script asks a busy chain endpoint again, as the options of viem's
// http transport: `http(url, rpcRetry())`. viem asks again on HTTP 429 and
// other transient statuses, and on the JSON-RPC rate-limit codes; it waits
// what a Retry-After header states, else 2, 4, 8, 16, 32 and 64 seconds, and
// after the sixth retry throws. The one policy for every script that reads or
// sends over a public endpoint. It imports nothing, so a script of either
// package passes it to its own viem.

const RETRY_COUNT = 6;
const FIRST_WAIT_MS = 2000;

/** The options. With `paceMs`, every request also waits its turn, that long
 *  after the one before it, so the reads never reach the endpoint as a burst. */
export function rpcRetry({ paceMs = 0 } = {}) {
    const options = { retryCount: RETRY_COUNT, retryDelay: FIRST_WAIT_MS };
    if (!(paceMs > 0)) return options;
    let nextSlot = 0;
    return {
        ...options,
        onFetchRequest: async () => {
            const now = Date.now();
            const at = Math.max(now, nextSlot);
            nextSlot = at + paceMs;
            if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
        },
    };
}
