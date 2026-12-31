/**
 * The checkout page's connect button, seller picker and share panel, standing
 * in as nothing. One of the parts of `./checkoutPageQuiet`, for a test that
 * mounts another page beside the checkout and stands in the token's decimals
 * itself.
 */
import { vi } from "vitest";

vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/components/runtime/SellerCatalogPicker", () => ({ SellerCatalogPicker: () => null }));
vi.mock("@/components/runtime/CommitmentSharePanel", () => ({ CommitmentSharePanel: () => null }));
