// The viem chain object of a node the scripts were pointed at: its id, read
// from the node or named by the caller, and its RPC URL. Gas is Ether.

export function chainOf(id, rpcUrl, name = `chain-${id}`) {
    return { id, name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } };
}

/** What is wrong when the node is on chain `got` and `named` is of chain
 *  `want`; null when they are one chain. */
export function wrongChain(got, want, named) {
    return got === want ? null : `the node is on chain ${got}; ${named} is chain ${want}`;
}

/** Throws `wrongChain`'s refusal: a script goes no further on a chain that is
 *  not the one its file names. */
export function requireChain(got, want, named) {
    const why = wrongChain(got, want, named);
    if (why) throw new Error(why);
}
