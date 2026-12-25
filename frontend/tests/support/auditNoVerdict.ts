/**
 * The audit evidence view for a test that reads no signature verdict: the
 * check of the commit signatures gives none, and the pin-erasure control
 * renders nothing. `./auditPageQuiet` is the view whose signatures verify.
 * Import it right after vitest, above the module under test.
 */
import { vi } from "vitest";

vi.mock("@/lib/data/audit/signatureVerdicts", () => ({ verifyOrderCommitSignatures: async () => { throw new Error("no verdict"); } }));
vi.mock("@/components/runtime/WitnessPinErasure", () => ({ WitnessPinErasure: () => null }));
