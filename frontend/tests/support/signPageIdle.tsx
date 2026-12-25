/**
 * /sign and the /orders accept card around a direct-path order whose parties
 * publish nothing: `./signPageQuiet`, and beside it a 6-decimal token named
 * TKN, no member profile, no listing, no resolve capacity, and the approval
 * flow drawn as one marked element. Import it above the page, in place of
 * `./signPageQuiet`; a test that reads one of these states itself imports
 * `./signPageQuiet` and stands them in.
 */
import React from "react";
import { vi } from "vitest";
import "./signPageQuiet";

// One object per read for every render, as the hooks keep them.
const ABSENT = { status: "absent" };
const EMPTY = { status: "present", value: [] as unknown[] };

// The path the payload's signature names is read by `usePayloadPath`
// (pinned in relayTransport.test.ts); here the order is a direct-path one.
vi.mock("@/lib/checkout/pathChoice", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/pathChoice")>()),
    usePayloadPath: () => ({ status: "present", value: "direct" }),
}));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "TKN" }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("./tokenDecimalsMock")).tokenDecimalsMock(6));
vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));
vi.mock("@/lib/registries/useMembersRegistry", () => ({ useMemberProfile: () => ({ read: ABSENT }) }));
vi.mock("@/lib/registries/profileFetcher", () => ({ fetchMemberProfile: async () => null }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: EMPTY }) }));
vi.mock("@/components/runtime/TokenApprovalFlow", () => ({ TokenApprovalFlow: () => <div data-testid="token-approval-flow" /> }));
