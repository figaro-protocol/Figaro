import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const listingsMock = vi.fn();
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => listingsMock() }));
// The page reads no connected wallet: the account hooks throw here, so a read
// of one fails the file. It reads the chain through the chain id and the public client, which
// need no wallet.
vi.mock("wagmi", () => {
    const noWallet = (name: string) => () => { throw new Error(`MemberDiscovery read the wallet hook ${name}`); };
    return { useAccount: noWallet("useAccount"), useChainId: () => 31337, useConnection: noWallet("useConnection"), usePublicClient: () => null };
});
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/app/(app)/discover/_components/useDeviceLocation", () => ({
    useDeviceLocation: () => ({ status: "idle", geohash: null, error: null, request: () => undefined, clear: () => undefined }),
}));

import { MemberDiscovery } from "@/app/(app)/discover/_components/MemberDiscovery";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";

describe("MemberDiscovery — a failed read says so, never that nothing is registered", () => {
    it("failed: the one line that says the network could not be read; no count, no member, no empty-registry CTA", () => {
        listingsMock.mockReturnValue({ read: { status: "failed" } });
        render(<MemberDiscovery />);
        expect(screen.getByTestId("discover-read-failed").textContent)
            .toBe("The network could not be read for the registered members, so nothing is shown here.");
        expect(document.body.textContent).not.toMatch(/read failed|RPC endpoint|Loading members/);
        expect(screen.queryByText(/members shown of/)).toBeNull();
        expect(screen.queryByText(/No members registered/)).toBeNull();
        expect(screen.queryByTestId("discover-empty-cta")).toBeNull();
        expect(document.querySelectorAll('[data-testid^="member-card"]')).toHaveLength(0);
    });

    it("answered with nothing to read: no line, no count, no empty-registry CTA", () => {
        listingsMock.mockReturnValue({ read: { status: "absent" } });
        render(<MemberDiscovery />);
        expect(screen.queryByTestId("discover-read-failed")).toBeNull();
        expect(screen.queryByText(/members shown of/)).toBeNull();
        expect(screen.queryByTestId("discover-empty-cta")).toBeNull();
    });

    it("in flight: the loading line alone; no count, no failed line, no empty-registry CTA", () => {
        listingsMock.mockReturnValue({ read: { status: "pending" } });
        render(<MemberDiscovery />);
        expect(screen.getByText("Loading members…")).toBeInTheDocument();
        expect(screen.queryByText(/members shown of/)).toBeNull();
        expect(screen.queryByTestId("discover-read-failed")).toBeNull();
        expect(screen.queryByTestId("discover-empty-cta")).toBeNull();
        expect(screen.queryByText(/No members registered/)).toBeNull();
    });

    it("resolved-empty: the count and the empty-registry CTA render", () => {
        listingsMock.mockReturnValue({ read: { status: "present", value: [] } });
        render(<MemberDiscovery />);
        expect(screen.getByText("0 members shown of 0 total.")).toBeInTheDocument();
        expect(screen.getByTestId("discover-empty-cta")).toBeInTheDocument();
    });

    // The page reads no account hook: each throws in this file.
    it("no wallet, read present: the registry's members show, and no prompt to connect stands in for them", () => {
        listingsMock.mockReturnValue({
            read: {
                status: "present",
                value: [{
                    address: "0x00000000000000000000000000000000000000aa", name: "Kitchen", description: "Warm meals",
                    acceptedTokens: [], bindings: [],
                }],
            },
        });
        const { container } = render(<MemberDiscovery />);
        expect(screen.getByText("Kitchen")).toBeInTheDocument();
        expect(screen.getByText("1 member shown of 1 total.")).toBeInTheDocument();
        expect(container.textContent).not.toMatch(CONNECT_PROMPT);
    });
});
