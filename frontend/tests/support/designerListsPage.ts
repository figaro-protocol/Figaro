/**
 * The designer's lists (registered clauses, agreements and process designs) with
 * what no list test reads stood in: idle withdrawals, an open withdraw gate, no
 * clause specs and no shape line. `ROWS` holds one registration of each kind,
 * by the address it is read for.
 *
 * The page views `lists.named`, else the connected wallet, and the agreement
 * and process design lists read `lists.read`, which a test file sets:
 *
 *     lists.read = (row, subject) => ({ read: { status: "present", value: subject ? [row(subject)] : [] }, refetch: () => {} });
 *
 * A test file stands the clause list's module in itself, through the same read:
 * `useRegisteredClausesByWallet: (subject) => lists.read(ROWS.clause, subject)`.
 */
import { vi } from "vitest";
import { REGISTRATION_KEY } from "./parties";

vi.mock("@/lib/registries/useWithdrawStake", async () => (await import("./designerRegistriesMock")).idleWithdrawalsMock());
vi.mock("@/lib/registries/withdrawGate", async (importOriginal) =>
    (await import("./designerRegistriesMock")).openWithdrawGate(await importOriginal<typeof import("@/lib/registries/withdrawGate")>()));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({}) }));
vi.mock("@/components/process-designs/ProcessDesignShapeLine", () => ({ ProcessDesignShapeLine: () => null }));

/** The key each row registers under. */
export const KEY = REGISTRATION_KEY;
const TX = `0x${"ab".repeat(32)}`;

export const ROWS = {
    clause: (by: string) => ({ clauseKey: KEY, contentURI: "ipfs://QmClause", registeredBy: by, blockNumber: 7n, transactionHash: TX, stakeWithdrawn: false }),
    agreement: (by: string) => ({ agreementHash: KEY, contentURI: "ipfs://QmAgreement", registeredBy: by, blockNumber: 7n, transactionHash: TX, stakeWithdrawn: false }),
    processDesign: (by: string) => ({
        processDesignHash: KEY, slug: "point-of-sale", name: "Point of sale", contentURI: "ipfs://QmProcessDesign",
        registeredBy: by, blockNumber: 7n, state: "loaded", hydratedProcessDesign: null,
    }),
};

/** One list's registry read for `subject`, `row` being that list's row of `ROWS`. */
type ListRead = (row: (by: string) => object, subject: string | undefined) => unknown;
const inFlight: ListRead = () => ({ read: { status: "pending" }, refetch: () => {} });

export const lists = {
    /** The address `?wallet=` names; the connected wallet is read when none is named. */
    named: undefined as `0x${string}` | undefined,
    /** Each list's read: in flight until a test file sets it. */
    read: inFlight,
};

vi.mock("@/lib/shared/viewedWallet", () => ({
    useViewedWallet: (connected: `0x${string}` | undefined) => lists.named ?? connected,
}));
vi.mock("@/lib/registries/processDesignChoices", () => ({ useProcessDesignChoices: (subject: string | undefined) => lists.read(ROWS.processDesign, subject) }));
vi.mock("@/lib/registries/useAgreementRegistry", async () =>
    (await import("./designerRegistriesMock")).listedAgreementsMock((subject: string | undefined) => lists.read(ROWS.agreement, subject)));
