/**
 * What `submitAttestation` reads around a filing on the one order
 * `0x0d…0d`, committed under the attestation coordinator: the order's
 * commit, its agreement, and a gateway that accepts whatever is published.
 * Import it above the import of `useAttestationCoordinatorActions` and set
 * the clauses the order's agreement composes:
 *
 *     import { filing } from "../support/attestationFiling";
 */
import { vi } from "vitest";

/** The clause keys the committed agreement composes, each with one committed note. Each test file sets it. */
export const filing = { clauseKeys: [] as string[] };

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { coordinator: () => "0x00000000000000000000000000000000000a7701" }));
vi.mock("@/lib/core/indexer", () => ({
    getAllOrderCommitted: async () => [{ args: { orderHash: `0x${"0d".repeat(32)}`, checkoutHash: `0x${"cc".repeat(32)}` } }],
    getStringArg: (log: { args: Record<string, unknown> }, key: string) => String(log.args[key]),
}));
vi.mock("@/lib/core/signedCommitment", () => ({ committedRowCommitment: ({ orderHash: _orderHash, ...c }: { orderHash: string } & Record<string, unknown>) => c }));
vi.mock("@/lib/core/agreementFetch", () => ({
    fetchAgreement: async () => ({
        status: "present",
        value: {
            version: "a1",
            buyer: "0x1111111111111111111111111111111111111111",
            seller: "0x2222222222222222222222222222222222222222",
            clauses: filing.clauseKeys.map((clause) => ({ clause, data: { note: "committed" } })),
        },
    }),
}));
vi.mock("@/lib/core/witnessContent", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/witnessContent")>()),
    publishWitnessContent: async () => undefined,
}));
