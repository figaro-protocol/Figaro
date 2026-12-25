/**
 * The clause specs' load pass has finished with nothing skipped:
 * `useClauseSpecs` gives one answer in the hook's own shape
 * (`ClauseSpecsState`, every field), the same object across renders as the
 * hook's memo keeps it. A test primes the specs it reads itself
 * (`tests/lib/primeClauseSpecs.ts`). Import it right after vitest, above the
 * module under test:
 *
 *     import "../support/clauseSpecsLoaded";
 */
import { vi } from "vitest";
import type { ClauseSpecsState } from "@/lib/registries/useClauseSpecs";

const SPECS: ClauseSpecsState = { loaded: true, loadedCount: 0, total: 0, failed: false, readFailed: false, errors: [], version: 0 };

vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => SPECS }));
