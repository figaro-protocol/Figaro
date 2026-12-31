/**
 * A member's page with no wallet in the checkout, no logo and no agent
 * identity. `./memberDetailQuiet` stands on it and answers the catalog too.
 * Import it above the page.
 */
import { vi } from "vitest";

vi.mock("@/lib/checkout", () => ({ useCommerce: () => ({ address: undefined }) }));
vi.mock("@/components/modules/MemberBrandingModule", () => ({ MemberLogo: () => null }));
vi.mock("@/components/members/MemberAgentIdentity", () => ({ MemberAgentIdentity: () => null }));
