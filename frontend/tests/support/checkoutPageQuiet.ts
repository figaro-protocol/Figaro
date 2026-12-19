/**
 * The checkout page's stand-ins that no test changes. Import this above the
 * import of `CheckoutView`; a stand-in some test replaces stays in the tests.
 */
import { vi } from "vitest";

vi.mock("@/lib/core/useTokenDecimals", async () => (await import("./tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/components/runtime/SellerCatalogPicker", () => ({ SellerCatalogPicker: () => null }));
vi.mock("@/components/runtime/CommitmentSharePanel", () => ({ CommitmentSharePanel: () => null }));
