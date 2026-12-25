/**
 * The designer canvas with the two things no canvas test reads stood in: the
 * identity panel and the publish hook. Each test file chooses which of the
 * drawer, the terms panel, the assist and the canvas it mounts for real.
 */
import { vi } from "vitest";

vi.mock("@/app/(tools)/processes/designer/_components/ProcessDesignIdentity", () => ({ ProcessDesignIdentity: () => null }));
vi.mock("@/lib/designer/publishProcessDesign", () => ({ useRegisterDesignedAgreement: () => ({ registerDesignedAgreement: vi.fn(), isPending: false }) }));
