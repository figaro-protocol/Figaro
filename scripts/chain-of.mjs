// The viem chain object of a node the scripts were pointed at: its id, read
// from the node or named by the caller, and its RPC URL. Gas is Ether.

export function chainOf(id, rpcUrl, name = `chain-${id}`) {
    return { id, name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } };
}
