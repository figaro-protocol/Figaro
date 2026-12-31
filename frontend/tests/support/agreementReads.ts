/**
 * The read of an agreement, answered by one spy, and the agreement it finds.
 * Import it above `useProcessAgreements`.
 */
import { vi } from "vitest";

export const AGREEMENT = { clauses: [{ clause: "0xc1" }] };
export const fetchAgreement = vi.fn();

vi.mock("@/lib/core/agreementFetch", () => ({ fetchAgreement: (...a: unknown[]) => fetchAgreement(...a) }));
