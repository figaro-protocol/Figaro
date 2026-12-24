/**
 * The designer's lists (registered clauses, agreements and process designs) with
 * what no list test reads stood in: idle withdrawals, an open withdraw gate, no
 * clause specs and no shape line. `ROWS` holds one registration of each kind,
 * by the address it is read for.
 */
import { vi } from "vitest";

vi.mock("@/lib/registries/useWithdrawStake", async () => (await import("./designerRegistriesMock")).idleWithdrawalsMock());
vi.mock("@/lib/registries/withdrawGate", async (importOriginal) =>
    (await import("./designerRegistriesMock")).openWithdrawGate(await importOriginal<typeof import("@/lib/registries/withdrawGate")>()));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({}) }));
vi.mock("@/components/assemblies/AssemblyShapeLine", () => ({ AssemblyShapeLine: () => null }));

/** The key each row registers under. */
export const KEY = `0x${"a1".repeat(32)}` as const;
const TX = `0x${"ab".repeat(32)}`;

export const ROWS = {
    clause: (by: string) => ({ clauseKey: KEY, contentURI: "ipfs://QmClause", registeredBy: by, blockNumber: 7n, transactionHash: TX, stakeWithdrawn: false }),
    agreement: (by: string) => ({ agreementHash: KEY, contentURI: "ipfs://QmAgreement", registeredBy: by, blockNumber: 7n, transactionHash: TX, stakeWithdrawn: false }),
    assembly: (by: string) => ({
        processDesignHash: KEY, slug: "point-of-sale", name: "Point of sale", contentURI: "ipfs://QmAssembly",
        registeredBy: by, blockNumber: 7n, state: "loaded", hydratedAssembly: null,
    }),
};
