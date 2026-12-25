/**
 * The Uniswap v3 venue as the swap tests meet it: the SDK's pool quote stood
 * in by `poolQuote` (the pool arithmetic is the SDK's, tested against
 * QuoterV2 in sdk/tests/uniswapV3Quote.test.ts), and a public client whose
 * router answers as SwapRouter02. Importing it registers the stand-in: import
 * it above `@/lib/composability/swapVenue`.
 */
import { vi } from "vitest";

/** What `quoteExactOutputFromPools` answers; a test sets it per case. */
export const poolQuote = vi.fn();
vi.mock("@figaro-protocol/sdk/uniswap-v3", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk/uniswap-v3")>()),
    quoteExactOutputFromPools: (...args: unknown[]) => poolQuote(...args),
}));

/** A public client whose router answers as SwapRouter02: `factory()` answers,
 *  every other read reverts. */
export function swapRouter02Client() {
    return {
        readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
            if (functionName === "factory") return "0x" + "f0".repeat(20);
            throw new Error(`no such function ${functionName}`);
        }),
    } as never;
}
