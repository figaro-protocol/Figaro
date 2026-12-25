/**
 * The designer canvas with its three side surfaces mounted as nothing: the
 * agreement drawer, the terms panel and the composition assist. A test that
 * mounts one of them for real, or keeps its props, stands the others in
 * itself and does not import this.
 */
import { vi } from "vitest";

vi.mock("@/app/(tools)/processes/designer/_components/AgreementDrawer", () => ({ AgreementDrawer: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/ProcessDesignClausesPanel", () => ({ ProcessDesignClausesPanel: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/CompositionAssist", () => ({ CompositionAssist: () => null }));
