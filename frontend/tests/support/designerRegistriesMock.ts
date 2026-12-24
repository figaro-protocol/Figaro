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
