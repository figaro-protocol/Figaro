/**
 * The parts of /orders no test of the page changes: it is mounted, connects
 * no wallet, finds no member listing, and watches a chain on which no new
 * event arrives. Import it right after vitest, above the import of
 * `OrdersList`; `./ordersListPage` stands on it and adds the chain's
 * committed orders.
 */
import { vi } from "vitest";
import "./mounted";

vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => () => undefined }));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "absent" } }) }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));
