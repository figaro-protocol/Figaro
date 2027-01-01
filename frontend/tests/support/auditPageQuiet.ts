/**
 * The audit evidence view with what a test of its rows does not read stood in:
 * every commit signature verifies, this device holds no witness content, and
 * the pin-erasure, credential and bundle-download controls render nothing. A test that reads a
 * failed verdict or held content states its own stand-ins instead.
 */
import { vi } from "vitest";

vi.mock("@/lib/data/audit/signatureVerdicts", () => ({
    verifyOrderCommitSignatures: async () => ({ buyer: "valid", seller: "valid", transactionHash: null, batch: null }),
}));
vi.mock("@/lib/core/witnessContent", async (importOriginal) => ({ encodedSetPrivacy: (await importOriginal<typeof import("@/lib/core/witnessContent")>()).encodedSetPrivacy, fetchWitnessContent: async () => null, resolveHeldWitnessContent: async () => null, heldWitnessReader: () => () => null, readHeldAgreement: (_holder: unknown, agreement: unknown) => agreement }));
vi.mock("@/lib/core/useWitnessHolder", () => ({ useWitnessHolder: () => null }));
vi.mock("@/components/runtime/WitnessPinErasure", () => ({ WitnessPinErasure: () => null }));
vi.mock("@/components/runtime/CredentialVerifyButton", () => ({ CredentialVerifyButton: () => null }));
vi.mock("@/components/runtime/DownloadAuditBundleButton", () => ({ DownloadAuditBundleButton: () => null }));
