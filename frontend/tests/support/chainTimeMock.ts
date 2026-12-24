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
 */
export function chainTimeMock(block: () => { timestamp: bigint } | null = () => ({ timestamp: 1_000_000_000n })) {
    return {
        useBlock: () => {
            const latest = block();
            return latest ? { data: latest, isError: false } : { data: undefined, isError: true };
        },
    };
}
