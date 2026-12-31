/**
 * The deployment of `./parties`: its Core and its batch verifier in
 * `CONTRACTS`. The module's own resolvers stay, and read its own record.
 * Import it above the module under test, right after vitest.
 */
import { vi } from "vitest";
import { CORE, VERIFIER } from "./parties";

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER } }));
