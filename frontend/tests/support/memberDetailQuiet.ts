/**
 * `MemberDetailView` with what its catalog does not depend on stood in: no
 * wallet in the checkout, no resolution history read or shown, no agent
 * identity. A test file states its own cart, catalog and logo.
 */
import { vi } from "vitest";

vi.mock("@/lib/checkout", () => ({ useCommerce: () => ({ address: undefined }) }));
vi.mock("@/lib/registries/useMemberResolutionHistory", () => ({
    useMemberResolutionHistory: () => ({ resolutionHistory: null, isLoading: false }),
}));
vi.mock("@/components/members/MemberAgentIdentity", () => ({ MemberAgentIdentity: () => null }));
vi.mock("@/components/runtime/MemberResolutionHistory", () => ({ MemberResolutionHistory: () => null }));
