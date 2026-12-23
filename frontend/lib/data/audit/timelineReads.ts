/**
 * Two reads every row of the process timeline shares, whichever contract
 * emitted it: a block's time, and an amount in the process token's units.
 */
import { tokenFigure } from "@/lib/shared/utils";

/** The one read `getBlockTimestamp` makes. */
export interface BlockReader {
    getBlock(args: { blockNumber: bigint }): Promise<{ timestamp: bigint }>;
}

/** A block's time in seconds, read once a block through `cache`. */
export async function getBlockTimestamp(
    client: BlockReader,
    blockNumber: bigint,
    cache: Map<string, number>,
): Promise<number> {
    const key = blockNumber.toString();
    if (cache.has(key)) return cache.get(key)!;
    const block = await client.getBlock({ blockNumber });
    const ts = Number(block.timestamp);
    cache.set(key, ts);
    return ts;
}

/** An amount in the process token's own units, its `decimals()` read from the chain; nothing when
 *  the read failed — an amount not derived from the network is not surfaced. */
export function amountIn(decimals: number | undefined) {
    return (v: unknown): string => {
        if (v === undefined || v === null) return "";
        return tokenFigure(typeof v === "bigint" ? v : BigInt(String(v)), decimals);
    };
}
