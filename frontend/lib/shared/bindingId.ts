/**
 * The id of a member's binding to a process design (`ProcessDesignBindingRecord.bindingId`):
 * the member's wallet and the design's hash, both lower case. The one spelling of
 * the format, for every place that writes a binding.
 */
export function bindingIdOf(wallet: string, processDesignHash: string): string {
    return `binding:${wallet.toLowerCase()}:${processDesignHash.toLowerCase()}`;
}
