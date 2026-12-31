/**
 * `/audit/view` with the panels beside its record standing in as nothing: the
 * clause evidence, the recourse panel and the pin erasure. Import it above the
 * page.
 */
import { vi } from "vitest";

vi.mock("@/app/(app)/audit/_components/ProcessClauseEvidence", () => ({ ProcessClauseEvidence: () => null }));
vi.mock("@/components/runtime/RecoursePanel", () => ({ RecoursePanel: () => null }));
vi.mock("@/components/runtime/AgreementPinErasure", () => ({ AgreementPinErasure: () => null }));
