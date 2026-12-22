/**
 * The parts of /orders/view a test of one panel does not look at, mounted as
 * nothing. Import it before the page:
 *
 *     import "../support/orderPageQuiet";
 *     import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";
 */
import { vi } from "vitest";

vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "present", value: [] } }) }));
vi.mock("@/components/runtime/OrderInteractionSurfaces", () => ({ OrderInteractionSurfaces: () => null }));
vi.mock("@/components/runtime/CapabilityRail", () => ({ CapabilityRail: () => null }));
vi.mock("@/components/runtime/StageAttestationComparison", () => ({ StageAttestationComparison: () => null }));
// No route made the process, unless the test says otherwise in its own mock.
vi.mock("@/hooks/useProcessRouteEvents", () => ({ useProcessRouteEvents: () => ({ status: "present", value: { events: [], routes: [], missing: [] } }) }));
