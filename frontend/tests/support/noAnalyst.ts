/**
 * No analyst endpoint is configured: none named, no status, no answer. Import
 * it right after vitest, above the module under test:
 *
 *     import "../support/noAnalyst";
 */
import { vi } from "vitest";

vi.mock("@/lib/data/analystEndpoint", () => ({ getAnalystUrl: () => null, readAnalystStatus: async () => null, askAnalyst: async () => null }));
