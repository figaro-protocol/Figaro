// Imports no wallet code: the standalone public client (`publicClient.ts`)
// reads through `mockAwareHttp` on pages that load no wallet. The wallet-first
// transport wagmi's config uses is `connectorFirstTransport` in `connectors.ts`.
import { custom, fallback, http, type HttpTransportConfig, type Transport } from "viem";
import { ZERO_ADDRESS, ZERO_BYTES32 } from "./evm";
import { DEVNET_CHAIN_ID } from "./chains";
import { isE2EMockSession } from "./e2e";

class MockRpcBlockedError extends Error {
    constructor(method: string) {
        super(
            `Mock RPC blocked: method "${method}" is not stubbed. ` +
            `Mock mode (?e2e=mock) must not reach Anvil — add a stub in mockTransport.ts ` +
            `or gate the caller on e2e mode.`,
        );
        this.name = "MockRpcBlockedError";
    }
}

function toHexQuantity(value: number | bigint): `0x${string}` {
    return `0x${value.toString(16)}`;
}

function mockResponse(
    method: string,
    _params: unknown,
    chainId: number,
): unknown {
    switch (method) {
        case "eth_chainId":
            return toHexQuantity(chainId);
        case "net_version":
            return String(chainId);
        case "web3_clientVersion":
            return "figaro-mock/0.0.0";
        case "eth_blockNumber":
        case "eth_gasPrice":
        case "eth_maxPriorityFeePerGas":
        case "eth_estimateGas":
        case "eth_getBalance":
        case "eth_getTransactionCount":
            return "0x0";
        case "eth_getCode":
        case "eth_call":
            return "0x";
        case "eth_getLogs":
        case "eth_accounts":
        case "eth_requestAccounts":
            return [];
        case "eth_getBlockByNumber":
        case "eth_getBlockByHash":
            return {
                number: "0x0",
                hash: ZERO_BYTES32,
                parentHash: ZERO_BYTES32,
                timestamp: "0x0",
                gasLimit: "0x0",
                gasUsed: "0x0",
                miner: ZERO_ADDRESS,
                baseFeePerGas: "0x0",
                transactions: [],
                logsBloom: `0x${"0".repeat(512)}`,
            };
        case "eth_getTransactionByHash":
        case "eth_getTransactionReceipt":
        case "eth_getBlockTransactionCountByNumber":
            return null;
        case "eth_feeHistory":
            return {
                oldestBlock: "0x0",
                baseFeePerGas: ["0x0"],
                gasUsedRatio: [0],
                reward: [["0x0"]],
            };
        case "eth_sendTransaction":
        case "eth_sendRawTransaction":
        case "eth_signTransaction":
        case "personal_sign":
        case "eth_sign":
        case "eth_signTypedData_v4":
            throw new MockRpcBlockedError(method);
        default:
            throw new MockRpcBlockedError(method);
    }
}

/** The error the place of an absent endpoint raises: the site names no
 *  endpoint for the page's chain and this browser has entered none. */
export class NoRpcEndpointError extends Error {
    constructor(method: string) {
        super(
            `No chain endpoint: "${method}" was not sent. This site names no endpoint for this chain, ` +
            `and this browser has entered none of its own (/endpoints).`,
        );
        this.name = "NoRpcEndpointError";
    }
}

/** The place of an endpoint nobody named. It refuses every request and sends
 *  none: given no address, viem's `http` would read the chain's default
 *  endpoint from the library's own list, which nobody chose. */
function noEndpoint(): Transport {
    return custom(
        { request: async ({ method }: { method: string }) => { throw new NoRpcEndpointError(method); } },
        { key: "no-endpoint", name: "No endpoint", retryCount: 0 },
    );
}

/**
 * HTTP transport that short-circuits to mock responses when `?e2e=mock` is
 * present on the current page, and is the live transport otherwise. Every
 * live error propagates — an unreachable node as much as a revert: empty
 * logs, a zero balance or a zero gas limit are answers a chain gives, and
 * standing them in for a node that gave none would turn a failed read into
 * a fabricated one. The reader sees the error, and its read is `absent`
 * (`lib/shared/networkRead.ts`).
 *
 * With no `url` (the site names no endpoint for the chain and the visitor
 * entered none) the live leg is `noEndpoint`: every request is refused, and
 * none goes to a library's default.
 *
 * Why here: `?e2e=mock` is a per-navigation URL flag, not a build-time
 * signal, so the mock-vs-live decision must be made at request time — this is
 * the one chokepoint that can enforce "mock tests never reach Anvil"
 * regardless of whether individual hooks remember to gate themselves.
 */
export function mockAwareHttp(
    url: string | undefined,
    config?: HttpTransportConfig,
): Transport {
    const live = url ? http(url, config) : noEndpoint();
    return (opts) => {
        const liveInstance = live(opts);
        const chainId = opts.chain?.id ?? DEVNET_CHAIN_ID;
        return {
            ...liveInstance,
            request: async (args) => {
                if (isE2EMockSession()) {
                    return mockResponse(args.method, args.params, chainId) as never;
                }
                return liveInstance.request(args);
            },
        };
    };
}

/**
 * The page's endpoints for its chain, tried in order: one `mockAwareHttp` leg
 * for each, and a request goes to the next leg only when the one before it
 * threw. An answer is an answer, an empty one included: the order never moves
 * on because a leg answered with nothing. One address is `mockAwareHttp` over
 * it alone, and none is the leg that refuses every request. Point reads ride
 * this order; a scan never does, and stays on one endpoint from its start to
 * its end (`lib/core/eventCache.ts`).
 */
export function mockAwareHttpInOrder(
    urls: readonly string[],
    config?: HttpTransportConfig,
): Transport {
    if (urls.length <= 1) return mockAwareHttp(urls[0], config);
    return fallback(urls.map((url) => mockAwareHttp(url, config)), { rank: false, retryCount: 0 });
}
