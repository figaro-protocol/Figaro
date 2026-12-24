/** What the members registry answers for the member the landing and manage pages show. */

/** The registration read of a registered member, one stable object. */
export const REGISTERED_MEMBER = {
    read: { status: "present", value: { registered: true, metadataURI: "ipfs://QmPriorProfile", registeredBlock: 1n } },
    refetch: () => Promise.resolve(),
};

/** The withdrawal reads: nothing owed, no release time, not withdrawable, unless `over` says otherwise. */
export const withdrawalStatus = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    pending: { status: "present", value: 0n },
    releaseAt: { status: "pending" },
    withdrawable: { status: "present", value: false },
    refetch: () => {},
    ...over,
});
