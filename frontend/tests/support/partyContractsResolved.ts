/**
 * The deployment of `./parties` with its two resolvers: the Core and the batch
 * verifier in `CONTRACTS`, and the verifier and the attestation coordinator
 * answered. Import it above the module under test, right after vitest.
 */
import { vi } from "vitest";
import { COORDINATOR, CORE, VERIFIER } from "./parties";

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, coordinator: () => COORDINATOR, batchVerifier: () => VERIFIER }));
