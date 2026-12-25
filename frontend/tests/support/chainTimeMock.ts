/**
 * The chain's time for a unit test: what wagmi's `useBlock` answers for the
 * latest block. A commit act holds its order's deadline against it
 * (`useCommitActReads`, `components/runtime/CommitAct.tsx`), so every test
 * that mounts `/sign` or an `/orders` act card stands it in, through
 * `wagmiMock`'s `extra`:
 *
 *     vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ … }, {
 *         ...(await import("../support/chainTimeMock")).chainTimeMock(() => m.block),
 *     }));
 *
 * `block` is read on every call; null is a read that fails. With no `block`
 * the chain's time is 1,000,000,000: before the deadline of every order the
 * tests build.
 *
 * The order flow reads the same time once more when the party confirms, from
 * the public client (`assertDeadlineStands`, `lib/checkout/commitDeadline.ts`),
 * so every test that runs the real flow through a confirm gives its client
 * `chainTimeClient`'s `getBlock`:
 *
 *     client: () => ({ chain: { id: 31337 }, ...chainTimeClient(() => m.block) })
 */
const BEFORE_EVERY_DEADLINE = () => ({ timestamp: 1_000_000_000n });

export function chainTimeMock(block: () => { timestamp: bigint } | null = BEFORE_EVERY_DEADLINE) {
    return {
        useBlock: () => {
            const latest = block();
            return latest ? { data: latest, isError: false } : { data: undefined, isError: true };
        },
    };
}

/** The public client's read of the latest block: `block`'s answer, and a read that throws when it is null. */
export function chainTimeClient(block: () => { timestamp: bigint } | null = BEFORE_EVERY_DEADLINE) {
    return {
        getBlock: async (): Promise<{ timestamp: bigint }> => {
            const latest = block();
            if (!latest) throw new Error("the latest block could not be read");
            return latest;
        },
    };
}
