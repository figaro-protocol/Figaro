/**
 * The clause specs' load pass has finished with nothing skipped:
 * `useClauseSpecs` gives one answer, the same object across renders as the
 * hook's memo keeps it. A test primes the specs it reads itself
 * (`tests/lib/primeClauseSpecs.ts`). Import it right after vitest, above the
 * module under test:
 *
 *     import "../support/clauseSpecsLoaded";
 */
import { vi } from "vitest";

const SPECS = { version: 0, loaded: true, errors: [] as string[] };

vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => SPECS }));
