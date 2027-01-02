/**
 * The designer's two registry reads, standing on the clause specs a test has
 * primed and on no published agreement. From async factories, as Vitest
 * hoists `vi.mock`:
 *
 *     vi.mock("@/lib/registries/useAgreementRegistry", async (importOriginal) =>
 *         (await import("../support/designerRegistriesMock")).noPublishedAgreements(await importOriginal<typeof import("@/lib/registries/useAgreementRegistry")>()));
 *     vi.mock("@/lib/registries/useClauseRegistry", async () => (await import("../support/designerRegistriesMock")).knownClausesMock());
 */
import { listKnownClauses } from "@/lib/shared/clauseSpecSource";

/** The real agreement registry module with nothing published: an agreement is
 *  fetched from what the module already holds, and nothing is warmed. */
export function noPublishedAgreements<M extends { getRegisteredAgreement: (key: `0x${string}`) => unknown }>(actual: M) {
    return {
        ...actual,
        usePublishedAgreements: () => ({ read: { status: "present", value: [] }, refetch: async () => undefined }),
        fetchRegisteredAgreement: async (key: `0x${string}`) => actual.getRegisteredAgreement(key) ?? null,
        warmRegisteredAgreement: () => undefined,
    };
}

/** The agreement registry holding nothing at all: no agreement is registered, fetched or warmed. */
export function noRegisteredAgreementsMock() {
    return {
        fetchRegisteredAgreement: async () => undefined,
        warmRegisteredAgreement: () => undefined,
        getRegisteredAgreement: () => undefined,
        useRegisteredAgreementsVersion: () => 0,
    };
}

/** Every primed clause as a registration, read on each call; `withdrawn` says
 *  which clause keys have had their stake reclaimed (none by default). */
export function knownClausesMock(withdrawn: (clauseKey: string) => boolean = () => false) {
    return {
        useAllRegisteredClauses: () => ({
            read: {
                status: "present",
                value: listKnownClauses().map((c) => ({ clauseKey: c.clauseKey, contentURI: "", stakeWithdrawn: withdrawn(c.clauseKey) })),
            },
        }),
    };
}

/** The real withdraw-gate module, the gate answered open: nothing in flight, nothing unverified. */
export function openWithdrawGate<M extends object>(actual: M) {
    const gate = { status: "present", value: { canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 } };
    return { ...actual, useWithdrawGate: () => ({ gate }) };
}

/** The agreement registry as the designer's lists read it: `usePublishedAgreements` is the test's, and every registered agreement is one named "Courier leg" unless `registered` answers the document a key holds. */
export function listedAgreementsMock(usePublishedAgreements: unknown, registered: (key: string) => unknown = () => ({ name: "Courier leg", clauses: {} })) {
    return {
        usePublishedAgreements,
        fetchRegisteredAgreement: async () => null,
        warmRegisteredAgreement: () => undefined,
        getRegisteredAgreement: registered,
        useRegisteredAgreementsVersion: () => 0,
    };
}

/** `useWithdrawStake` for the lists: a withdrawal of a clause or an agreement that does nothing. */
export function idleWithdrawalsMock() {
    return {
        useWithdrawClause: () => ({ requestWithdrawal: async () => undefined }),
        useWithdrawAgreement: () => ({ requestWithdrawal: async () => undefined }),
        // No stake is held for any entry: a withdrawn one reads as paid.
        useStakeClaim: () => ({ release: { status: "present", value: { releaseAt: 0n, due: false } }, claim: async () => undefined, refetch: () => undefined }),
    };
}
