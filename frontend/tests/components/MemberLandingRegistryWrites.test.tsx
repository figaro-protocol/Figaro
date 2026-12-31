/**
 * /members/manage, the member's own page, into the members registry: leaving
 * sends `requestWithdrawal()` and reclaiming the owed stake sends `withdraw()`,
 * each to the members registry this page's deployment names, simulated as the
 * connected wallet before it is sent, on the page's chain, with no value. The
 * page's buttons run the real write hooks (`useRequestWithdrawal`,
 * `useWithdrawDeposit`) down to the wallet's send; only the reads of the
 * member's state and the wallet are stood in for.
 */
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import "../support/mounted";
import { REGISTERED_MEMBER, leaveRegistry, sellerProfile, withdrawalStatus } from "../support/memberLandingReads";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";

const w = vi.hoisted(() => {
    process.env.NEXT_PUBLIC_MEMBERS_REGISTRY = "0x00000000000000000000000000000000000e3b01";
    return {
        address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
        tx: `0x${"ab".repeat(32)}` as `0x${string}`,
        simulate: undefined as unknown as Mock<(call: unknown) => Promise<unknown>>,
        send: undefined as unknown as Mock<(call: unknown) => Promise<`0x${string}`>>,
        withdrawal: {} as Record<string, unknown>,
        /** Each call the page's public client was asked to estimate. */
        estimated: [] as unknown[],
    };
});

// The wallet: its sends are recorded, the hash a send returns is the write's
// data, and that transaction's receipt reads success.
vi.mock("wagmi", async () => {
    const R = await import("react");
    // One client object, as wagmi's is across renders.
    const client = (await import("../support/gasClient")).gasPricedClient({
        chain: undefined,
        // The gas cost line's two reads: 40,000 gas at 2 gwei.
        gas: 40_000n,
        gasPrice: 2_000_000_000n,
        estimated: (call: unknown) => { w.estimated.push(call); },
        simulateContract: (call: unknown) => w.simulate(call),
        waitForTransactionReceipt: async () => ({ status: "success" }),
    });
    return (await import("../support/wagmiMock")).wagmiMock({
        address: () => w.address,
        client: () => client,
    }, {
        useWriteContract: () => {
            const [data, setData] = R.useState<`0x${string}` | undefined>(undefined);
            return {
                writeContractAsync: async (call: unknown) => {
                    const hash = await w.send(call);
                    setData(hash);
                    return hash;
                },
                data, isPending: false, error: null,
            };
        },
        useWaitForTransactionReceipt: ({ hash }: { hash?: string }) => ({
            isLoading: false, isSuccess: hash !== undefined, data: hash ? { status: "success" } : undefined,
        }),
        useReadContract: () => ({ data: undefined, isLoading: false, refetch: () => {} }),
    });
});
// The member's state, read: registered, with its stake, and what the chain says it is owed.
vi.mock("@/lib/registries/useMembersRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useMembersRegistry")>()),
    useMemberProfile: () => REGISTERED_MEMBER,
    useRegistrationDeposit: () => ({ status: "present", value: 10n ** 16n }),
    useWithdrawalStatus: () => w.withdrawal,
    useWithdrawalCooldown: () => ({ data: 60n }),
}));
vi.mock("@/lib/registries/profileFetcher", () => ({
    fetchMemberProfile: async () => sellerProfile(w.address),
}));
vi.mock("@/lib/registries/profileErasure", () => ({ unpinSupersededProfileArtifacts: async () => undefined }));

import ManageMembershipPage from "@/app/(app)/members/manage/page";
import { activeChain } from "@/lib/shared/chains";
import { CONFIGURED_MEMBERS_REGISTRY as MEMBERS_REGISTRY } from "../support/writeSiteMock";

const OWED = 5n * 10n ** 16n;

beforeEach(() => {
    w.simulate = vi.fn(async () => ({}));
    w.send = vi.fn(async () => w.tx);
    w.estimated = [];
    w.withdrawal = withdrawalStatus();
});

/** What the page asked the wallet to send, as the contract reads it. */
function sent() {
    return w.send.mock.calls.map(([c]) => {
        const call = c as { address: string; abi: unknown; functionName: string; args: unknown[]; value?: bigint; chainId: number };
        return { address: call.address, abi: call.abi, functionName: call.functionName, args: call.args, value: call.value, chainId: call.chainId };
    });
}

describe("/members/manage — the member's acts reach the members registry", () => {
    it("leaving sends requestWithdrawal() to the members registry, simulated as the wallet first, and the receipt shows", async () => {
        render(<ManageMembershipPage />);
        await leaveRegistry();

        const call = { address: MEMBERS_REGISTRY, abi: MEMBERS_REGISTRY_ABI, functionName: "requestWithdrawal", args: [] };
        expect(w.simulate).toHaveBeenCalledTimes(1);
        expect(w.simulate).toHaveBeenCalledWith(expect.objectContaining({ ...call, account: w.address, value: undefined }));
        expect(sent()).toEqual([{ ...call, value: undefined, chainId: activeChain.id }]);
        expect(w.simulate.mock.invocationCallOrder[0]).toBeLessThan(w.send.mock.invocationCallOrder[0]);
    });

    it("reclaiming the owed stake sends withdraw(the member's own address) to the members registry, and the receipt carries its transaction", async () => {
        w.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED }, withdrawable: { status: "present", value: true } });
        render(<ManageMembershipPage />);
        fireEvent.click(await screen.findByRole("button", { name: "Reclaim stake" }));
        const receipt = await screen.findByTestId("stake-reclaim-receipt");

        const call = { address: MEMBERS_REGISTRY, abi: MEMBERS_REGISTRY_ABI, functionName: "withdraw", args: [w.address] };
        expect(w.simulate).toHaveBeenCalledWith(expect.objectContaining({ ...call, account: w.address }));
        expect(sent()).toEqual([{ ...call, value: undefined, chainId: activeChain.id }]);
        expect(receipt.textContent).toContain("Your stake is back in your wallet: 0.05 tokens.");
        expect(receipt.textContent).toContain(w.tx.slice(0, 6));
    });

    it("a reclaim the registry refuses in simulation sends nothing and says why, by the registry's own error", async () => {
        const { revertOf } = await import("../support/contractRevert");
        w.simulate = vi.fn(async () => { throw revertOf(MEMBERS_REGISTRY_ABI, "CooldownActive"); });
        w.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED }, withdrawable: { status: "present", value: true } });
        render(<ManageMembershipPage />);
        fireEvent.click(await screen.findByRole("button", { name: "Reclaim stake" }));
        const alert = await screen.findByRole("alert");
        await waitFor(() => expect(alert.textContent).toMatch(/cooldown/i));
        expect(w.send).not.toHaveBeenCalled();
        expect(screen.queryByTestId("stake-reclaim-receipt")).toBeNull();
    });

    it("a wallet whose own code refuses its stake is told so and offered a field: the claim then names the address entered", async () => {
        const { revertOf } = await import("../support/contractRevert");
        const { SELLER_2: other } = await import("../support/parties");
        w.simulate = vi.fn(async (call: unknown) => {
            if ((call as { args: unknown[] }).args[0] === w.address) throw revertOf(MEMBERS_REGISTRY_ABI, "TransferFailed");
            return {};
        });
        w.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED }, withdrawable: { status: "present", value: true } });
        render(<ManageMembershipPage />);
        const button = await screen.findByRole("button", { name: "Reclaim stake" }) as HTMLButtonElement;
        // Before any refusal the field does not stand.
        expect(screen.queryByTestId("stake-reclaim-recipient")).toBeNull();
        fireEvent.click(button);
        const field = await screen.findByTestId("stake-reclaim-recipient") as HTMLInputElement;
        expect(screen.getAllByRole("alert").map((a) => a.textContent).join(" ")).toContain("it was refused by the code your wallet carries");
        expect(w.send).not.toHaveBeenCalled();
        // With no address, or with text that is not one, a second claim to the same wallet stays closed.
        expect(button.disabled).toBe(true);
        fireEvent.change(field, { target: { value: "0x1234" } });
        expect(button.disabled).toBe(true);
        expect(screen.getAllByRole("alert").map((a) => a.textContent)).toContain("This is not a wallet address.");

        // No claim can leave with the field empty or wrong, so no cost is shown.
        expect(screen.queryByTestId("stake-reclaim-gas-cost")).toBeNull();

        fireEvent.change(field, { target: { value: other } });
        expect(button.disabled).toBe(false);
        // The cost shown is that of the claim to the address entered, never to the wallet that refused.
        await screen.findByTestId("stake-reclaim-gas-cost");
        expect((w.estimated.at(-1) as { args: unknown[] }).args).toEqual([other]);
        fireEvent.click(button);
        const receipt = await screen.findByTestId("stake-reclaim-receipt");
        const call = { address: MEMBERS_REGISTRY, abi: MEMBERS_REGISTRY_ABI, functionName: "withdraw", args: [other] };
        expect(w.simulate).toHaveBeenLastCalledWith(expect.objectContaining({ ...call, account: w.address }));
        expect(sent()).toEqual([{ ...call, value: undefined, chainId: activeChain.id }]);
        expect(receipt.textContent).toContain(`Your stake was paid to ${other}: 0.05 tokens.`);
    });

    it("the leave step prices the exact requestWithdrawal() it sends, gas alone, once the member is at the confirm", async () => {
        render(<ManageMembershipPage />);
        await screen.findByRole("heading", { name: "Seller" });
        expect(screen.queryByTestId("leave-gas-cost")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Begin" }));
        // 40,000 gas at 2 gwei: 0.00008 tokens of the native token.
        const line = await screen.findByTestId("leave-gas-cost");
        expect(screen.getByTestId("leave-gas-cost-figure").textContent).toBe("0.00008");
        expect(line.textContent).not.toMatch(/stake/i);
        fireEvent.click(screen.getByRole("button", { name: "Confirm and leave" }));
        await screen.findByText("You have left the registry.");
        const { revertMessage: _r, ...estimated } = w.estimated.at(-1) as Record<string, unknown>;
        expect(estimated).toEqual(w.simulate.mock.calls[0][0]);
    });

    it("the reclaim prices the exact withdraw() it sends, gas alone, and nothing while the stake is not yet withdrawable", async () => {
        w.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED } });
        const { unmount } = render(<ManageMembershipPage />);
        await screen.findByRole("button", { name: "Reclaim stake" });
        expect(screen.queryByTestId("stake-reclaim-gas-cost")).toBeNull();
        expect(screen.queryByTestId("stake-reclaim-gas-cost-reading")).toBeNull();
        unmount();
        w.withdrawal = withdrawalStatus({ pending: { status: "present", value: OWED }, withdrawable: { status: "present", value: true } });
        render(<ManageMembershipPage />);
        const line = await screen.findByTestId("stake-reclaim-gas-cost");
        expect(screen.getByTestId("stake-reclaim-gas-cost-figure").textContent).toBe("0.00008");
        expect(line.textContent).not.toMatch(/stake|0\.05/i);
        fireEvent.click(screen.getByRole("button", { name: "Reclaim stake" }));
        await screen.findByTestId("stake-reclaim-receipt");
        const { revertMessage: _r, ...estimated } = w.estimated.at(-1) as Record<string, unknown>;
        expect(estimated).toEqual(w.simulate.mock.calls[0][0]);
    });
});
