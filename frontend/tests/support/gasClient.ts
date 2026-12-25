/**
 * The one public client that answers the two reads a gas cost takes
 * (`useGasCost`, `writeGasCost`): the chain's estimate of gas for a call and
 * its current gas price. On the local chain unless told otherwise.
 *
 *     const client = gasPricedClient({ gas: 46_000n, gasPrice: 3_000_000_000n });
 *
 * Each test keeps its own figures by passing them. `gas` and `gasPrice` are a
 * figure, or a function for a read that fails, never settles or depends on
 * the call. `estimated` is told each call the client was asked to estimate,
 * before the estimate is answered. Every other member given is a member of
 * the client (`readContract`, `simulateContract`, …); `chain: undefined`
 * gives a client that names no chain.
 *
 * It imports only constants and registers no stand-in. Vitest hoists
 * `vi.mock` above the imports, so a `vi.mock` factory reaches it with
 * `await import("../support/gasClient")`.
 */
import { CHAIN_ID } from "./parties";

export interface GasPricedClientOptions<Call> {
    /** The gas the chain estimates for a call. */
    gas: bigint | ((call: Call) => bigint | Promise<bigint>);
    /** The chain's current gas price, in wei. */
    gasPrice: bigint | (() => Promise<bigint>);
    /** Told each call the client was asked to estimate. */
    estimated?: (call: Call) => void;
}

export function gasPricedClient<Call = unknown, More extends object = object>(
    options: GasPricedClientOptions<Call> & More,
) {
    const { gas, gasPrice, estimated, ...more } = options as GasPricedClientOptions<Call> & Record<string, unknown>;
    return {
        chain: { id: CHAIN_ID },
        ...(more as unknown as Omit<More, keyof GasPricedClientOptions<Call>>),
        estimateContractGas: async (call: Call): Promise<bigint> => {
            estimated?.(call);
            return typeof gas === "function" ? gas(call) : gas;
        },
        getGasPrice: typeof gasPrice === "function" ? gasPrice : async (): Promise<bigint> => gasPrice,
    };
}
