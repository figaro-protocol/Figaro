/**
 * What `submitAttestation` reads around a filing on the one order
 * `0x0d…0d`, committed under the attestation coordinator: the order's
 * commit, its agreement, and a gateway that accepts whatever is published.
 * It records the chain id the commit is read under and restored under.
 * Import it above the import of `useAttestationCoordinatorActions` and set
 * the clauses the order's agreement composes:
 *
 *     import { filing } from "../support/attestationFiling";
 */
import { vi } from "vitest";
import { BUYER, SELLER } from "./parties";

/** The clause keys the committed agreement composes, each with one committed note. Each test file sets it. */
export const filing = {
    clauseKeys: [] as string[],
    /** The chain id of each read of the order's commit, and of each restore of its commitment. */
    orderReads: [] as number[],
    restores: [] as number[],
};

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { coordinator: () => "0x00000000000000000000000000000000000a7701" }));
vi.mock("@/lib/core/indexer", () => ({
    getAllOrderCommitted: async (chainId: number) => {
        filing.orderReads.push(chainId);
        return [{ args: { orderHash: `0x${"0d".repeat(32)}`, checkoutHash: `0x${"cc".repeat(32)}` } }];
    },
    getStringArg: (log: { args: Record<string, unknown> }, key: string) => String(log.args[key]),
}));
// The row the page's endpoint returned is taken as it hashes.
vi.mock("@/lib/core/signedCommitment", () => ({
    committedRowCommitment: ({ orderHash: _orderHash, ...c }: { orderHash: string } & Record<string, unknown>, chainId: number) => { filing.restores.push(chainId); return c; },
}));
vi.mock("@/lib/core/agreementFetch", () => ({
    fetchAgreement: async () => ({
        status: "present",
        value: {
            version: "a1",
            buyer: BUYER,
            seller: SELLER,
            clauses: filing.clauseKeys.map((clause) => ({ clause, data: { note: "committed" } })),
        },
    }),
}));
vi.mock("@/lib/core/witnessContent", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/witnessContent")>()),
    publishWitnessContent: async () => undefined,
}));
