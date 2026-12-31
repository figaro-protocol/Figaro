/**
 * The Core of `./parties` in the module's own `CONTRACTS`, whose other
 * addresses stay. Import it above the module under test, right after vitest.
 */
import { vi } from "vitest";
import { CORE } from "./parties";

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: CORE }));
