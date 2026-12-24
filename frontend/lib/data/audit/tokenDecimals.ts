import type { PublicClient } from "viem";
import type { Unread } from "@figaro-protocol/sdk/derive";
import { readTokenDecimals } from "@/lib/shared/tokenSymbolAndDecimals";

/**
 * The process token's `decimals()`, read from the chain. One currency per
 * process (the Core's rule), so one read covers every amount of an evidence
 * file. A token that does not answer adds a missing part named `part`, whose
 * reason ends with `consequence` (what the file shows in place of the
 * amounts), and yields undefined: never a guessed 18.
 */
export async function readProcessDecimals(
    client: Pick<PublicClient, "readContract">,
    token: `0x${string}`,
    missing: Unread[],
    part: string,
    consequence: string,
): Promise<number | undefined> {
    try {
        return await readTokenDecimals(client, token);
    } catch {
        missing.push({ part, reason: `the decimals of the token ${token} could not be read, ${consequence}` });
        return undefined;
    }
}
