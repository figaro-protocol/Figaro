/**
 * /members/review, Publish & register, through the real `usePublishMemberProfile`
 * to the wallet's send: the catalog pinned is the draft's items under the
 * connected wallet; the profile pinned is the draft's, with that catalog's
 * address in it and every binding the wallet's own; the registry is asked
 * `register(profileURI)` with the stake the chain names, which is the stake
 * the page showed the member before the click. Only the chain's answers, the
 * pins and the wallet are stood in for.
 */
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import "../support/clauseSpecsLoaded";
import "../support/mounted";
import "../support/noProcessDesigns";
import { TOKEN } from "../support/parties";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";

const w = vi.hoisted(() => {
    process.env.NEXT_PUBLIC_MEMBERS_REGISTRY = "0x00000000000000000000000000000000000e3b01";
    return {
        address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
        tx: `0x${"ab".repeat(32)}` as `0x${string}`,
        /** What the members registry answers, by function. */
        chain: {} as Record<string, unknown>,
        simulate: undefined as unknown as Mock<(call: unknown) => Promise<unknown>>,
        send: undefined as unknown as Mock<(call: unknown) => Promise<`0x${string}`>>,
        estimate: undefined as unknown as Mock<(call: unknown) => Promise<bigint>>,
        pinned: [] as unknown[],
        published: [] as unknown[],
        unpinned: [] as string[],
        state: {} as Record<string, unknown>,
    };
});
const DESIGN = `0x${"d5".repeat(32)}` as `0x${string}`;

vi.mock("wagmi", async () => {
    const { gasPricedClient } = await import("../support/gasClient");
    const { wagmiMock, writeHooks } = await import("../support/wagmiMock");
    return wagmiMock({
        address: () => w.address,
        client: () => gasPricedClient({
            chain: undefined,
            gas: (call: unknown) => w.estimate(call),
            gasPrice: 2_000_000_000n,
            readContract: async ({ functionName }: { functionName: string }) => w.chain[functionName],
            simulateContract: (call: unknown) => w.simulate(call),
            waitForTransactionReceipt: async () => ({ status: "success" }),
        }),
    }, {
        // The page's own read of the stake, answered by the same chain.
        useReadContract: ({ functionName }: { functionName: string }) => ({
            data: w.chain[functionName], status: w.chain[functionName] === undefined ? "pending" : "success", refetch: () => {},
        }),
        ...writeHooks(() => (call: unknown) => w.send(call)),
    });
});
vi.mock("@/lib/registries/onboardingState", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/onboardingState")>()),
    useOnboardingState: () => ({ state: w.state, clear: vi.fn() }),
}));
// The profile the registry names for a registered wallet, which an update replaces.
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => "ipfs://bafypriorprofile",
}));
vi.mock("@/lib/registries/profileFetcher", () => ({ fetchMemberProfile: async () => ({ subjectAddress: w.address, name: "Seller" }) }));
// The page's read of the wallet's registration: the same chain's answer.
vi.mock("@/lib/registries/useMembersRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useMembersRegistry")>()),
    useMemberProfile: () => ({ read: { status: "present", value: { registered: w.chain.registered } }, refetch: () => {} }),
}));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
vi.mock("@/components/shared/ContentImage", () => ({ ContentImage: () => null }));
// The member's own pinning node: each pin answers with the address of what it was handed.
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/ipfsService")>()),
    DEFAULT_IPFS_SERVICE: {
        pinJSON: async (doc: unknown) => { w.pinned.push(doc); return `bafycatalog${w.pinned.length}`; },
        buildURI: (cid: string) => `ipfs://${cid}`,
        publishJSON: async (doc: unknown) => { w.published.push(doc); return { cid: "bafyprofile", uri: "ipfs://bafyprofile" }; },
        unpin: async (cid: string) => { w.unpinned.push(cid); },
    },
}));

import OnboardingReviewPage from "@/app/(app)/members/review/page";
import { activeChain } from "@/lib/shared/chains";
import { ZERO_ADDRESS } from "@/lib/shared/evm";
import { CONFIGURED_MEMBERS_REGISTRY as MEMBERS_REGISTRY } from "../support/writeSiteMock";

const ITEM = { id: "i1", name: "Courier run", price: "12.50", available: true };

beforeEach(() => {
    w.chain = { registered: false, registrationDeposit: 5n * 10n ** 16n };
    w.simulate = vi.fn(async () => ({}));
    w.send = vi.fn(async () => w.tx);
    w.estimate = vi.fn(async () => 60_000n);
    w.pinned = [];
    w.published = [];
    w.unpinned = [];
    w.state = {
        profile: { name: "Seller", defaultTokenAddress: TOKEN, acceptedTokens: [{ address: TOKEN, symbol: "TKN" }] },
        // A binding drafted before the wallet connected carries a placeholder subject.
        processDesignBindings: [{ processDesignHash: DESIGN, bindingId: "draft", subjectAddress: ZERO_ADDRESS }],
        catalog: { items: [ITEM] },
    };
});

describe("/members/review — Publish & register sends what the member reviewed", () => {
    it("pins the draft's catalog and profile under the wallet, and registers the profile's address with the stake the page showed", async () => {
        render(<OnboardingReviewPage />);
        // The stake the member reads before publishing.
        expect(screen.getByText(/Stake:/).textContent).toMatch(/0\.05 tokens/);
        fireEvent.click(await screen.findByRole("button", { name: "Publish & register" }));
        await screen.findByText("Registered.");

        expect(w.pinned).toEqual([{ subjectAddress: w.address, items: [ITEM], version: "1.0.0", unitSystem: undefined }]);
        expect(w.published).toHaveLength(1);
        const profile = w.published[0] as Record<string, unknown>;
        expect(profile).toMatchObject({
            subjectAddress: w.address,
            name: "Seller",
            defaultTokenAddress: TOKEN,
            catalogURI: "ipfs://bafycatalog1",
        });
        expect(profile.processDesignBindings).toEqual([{
            processDesignHash: DESIGN,
            subjectAddress: w.address,
            bindingId: `binding:${w.address}:${DESIGN}`,
        }]);

        const call = { address: MEMBERS_REGISTRY, abi: MEMBERS_REGISTRY_ABI, functionName: "register", args: ["ipfs://bafyprofile"], value: 5n * 10n ** 16n };
        expect(w.simulate).toHaveBeenCalledWith(expect.objectContaining({ ...call, account: w.address }));
        expect(w.send).toHaveBeenCalledTimes(1);
        expect(w.send).toHaveBeenCalledWith(expect.objectContaining({ ...call, chainId: activeChain.id }));
    });

    it("a profile with only a buyer side registers, with no seller side pinned", async () => {
        w.state = { ...w.state, processDesignBindings: [], buyerProcessDesigns: [{ processDesignHash: DESIGN }] };
        render(<OnboardingReviewPage />);
        expect(screen.queryByRole("alert")).toBeNull();
        fireEvent.click(await screen.findByRole("button", { name: "Publish & register" }));
        await screen.findByText("Registered.");
        const profile = w.published[0] as Record<string, unknown>;
        expect(profile.buyerProcessDesigns).toEqual([{ processDesignHash: DESIGN }]);
        expect(profile.processDesignBindings).toEqual([]);
        expect(w.send).toHaveBeenCalledWith(expect.objectContaining({ functionName: "register", args: ["ipfs://bafyprofile"] }));
    });

    it("a profile with neither side is refused, and nothing is pinned or sent", () => {
        w.state = { ...w.state, processDesignBindings: [], buyerProcessDesigns: [] };
        render(<OnboardingReviewPage />);
        expect(screen.getByRole("alert").textContent).toMatch(/both empty: pick at least one published process design/);
        expect(screen.queryByRole("button", { name: "Publish & register" })).toBeNull();
        expect(w.published).toEqual([]);
        expect(w.send).not.toHaveBeenCalled();
    });

    it("a draft holding a token whose symbol was not read is refused, and nothing is pinned or sent", () => {
        const profile = w.state.profile as { acceptedTokens: object[] };
        w.state = { ...w.state, profile: { ...profile, acceptedTokens: [...profile.acceptedTokens, { address: ZERO_ADDRESS.replace(/0$/, "9"), symbol: "" }] } };
        render(<OnboardingReviewPage />);
        expect(screen.getByRole("alert").textContent).toMatch(/symbol of an accepted token has not been read/);
        expect(screen.queryByRole("button", { name: "Publish & register" })).toBeNull();
        expect(w.published).toEqual([]);
        expect(w.send).not.toHaveBeenCalled();
    });

    it("a wallet the chain says is already registered updates its profile and sends no stake", async () => {
        w.chain = { ...w.chain, registered: true };
        render(<OnboardingReviewPage />);
        fireEvent.click(await screen.findByRole("button", { name: "Update profile" }));
        await screen.findByText("Profile updated");
        expect(w.send).toHaveBeenCalledWith(expect.objectContaining({
            address: MEMBERS_REGISTRY, functionName: "updateProfile", args: ["ipfs://bafyprofile"], value: undefined,
        }));
        expect(w.unpinned).toEqual(["bafypriorprofile"]);
    });
});

// The registry call takes the profile's URI, which exists only once the
// profile is pinned: no gas cost shows before the click, and the call's own
// shows while the wallet asks to send it.
describe("/members/review — the gas cost of the registry call, while the wallet asks", () => {
    function holdTheWallet(): () => void {
        let answer!: () => void;
        w.send = vi.fn(() => new Promise<`0x${string}`>((resolve) => { answer = () => resolve(w.tx); }));
        return () => answer();
    }

    it("shows no figure before the click, then the estimate for register(profileURI) with the stake while the wallet asks, and none after", async () => {
        const answer = holdTheWallet();
        render(<OnboardingReviewPage />);
        const publish = await screen.findByRole("button", { name: "Publish & register" });
        expect(screen.queryByTestId("review-publish-gas-cost")).toBeNull();
        fireEvent.click(publish);
        // 60,000 gas at 2 gwei.
        expect((await screen.findByTestId("review-publish-gas-cost-figure")).textContent).toBe("0.00012");
        expect(w.estimate).toHaveBeenCalledWith(expect.objectContaining({
            address: MEMBERS_REGISTRY, functionName: "register", args: ["ipfs://bafyprofile"], value: 5n * 10n ** 16n, account: w.address,
        }));
        await act(async () => { answer(); });
        await screen.findByText("Registered.");
        expect(screen.queryByTestId("review-publish-gas-cost")).toBeNull();
    });

    it("shows nothing while the wallet asks when the estimate fails", async () => {
        w.estimate = vi.fn(async () => { throw new Error("execution reverted"); });
        holdTheWallet();
        render(<OnboardingReviewPage />);
        fireEvent.click(await screen.findByRole("button", { name: "Publish & register" }));
        await waitFor(() => expect(w.send).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.queryByTestId("review-publish-gas-cost-reading")).toBeNull());
        expect(screen.queryByTestId("review-publish-gas-cost")).toBeNull();
    });
});
