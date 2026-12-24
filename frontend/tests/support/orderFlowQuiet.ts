/**
 * What every test of `useOrderCommitmentFlow` stands in and none changes: the
 * two hooks that send (each the real module with a send that goes nowhere),
 * no runtime services, and the order fee's quote (`orderFeeMock`). Import it
 * above the import of the flow; a test that records a send or hands in
 * services writes those factories itself and does not import this.
 *
 *     import "../support/orderFlowQuiet";
 */
import { vi } from "vitest";

vi.mock("@/lib/fee/orderFee", async () => (await import("./orderFeeMock")).orderFeeMock());
vi.mock("@/lib/core/useFigaroActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/core/useFigaroActions")>()), useFigaroActions: () => ({ commit: vi.fn() }) }));
vi.mock("@/lib/composability/useSwapAndCommitActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/composability/useSwapAndCommitActions")>()), useSwapAndCommitActions: () => ({ swapAndCommit: vi.fn() }) }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({}) }));
