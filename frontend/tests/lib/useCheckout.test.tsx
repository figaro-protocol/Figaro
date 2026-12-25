/**
 * `useCheckout` (`lib/checkout/useCheckout.ts`): the one handle the checkout
 * page drives, over the token's reads, the ERC-20 authorization and the order
 * signing flow.
 *
 * The token is read for the connected wallet and the path's contract. Signing
 * the root order hands its payload to the page and keeps it for the tab under
 * the wallet and the chain, so leaving before Send does not lose it. Resetting
 * the order clears both the flow and the held payload.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { CommerceProvider, useCheckout } from "@/lib/checkout";
import type { OrderPreview } from "@/lib/checkout/orderPreview";

const WALLET = "0x00000000000000000000000000000000000000b2";
const TOKEN = "0x00000000000000000000000000000000000000c3";
const PATH_CONTRACT = "0x00000000000000000000000000000000000000d4";
const PAYLOAD = { commitment: { seller: "0x00000000000000000000000000000000000000e5" }, signature: "0xsigned" };
const PREVIEW = { payment: 7n } as unknown as OrderPreview;
const FUNDING = { tokenIn: TOKEN } as never;

const m = vi.hoisted(() => ({
    address: undefined as string | undefined,
    bondToken: vi.fn(),
    signCommitment: vi.fn(),
    signAndShare: vi.fn(),
    quoteBuyerFunding: vi.fn(),
    reset: vi.fn(),
    flow: { step: "idle", error: null as string | null },
    remember: vi.fn(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
    address: () => m.address,
    chainId: 11155111,
}));
vi.mock("@/lib/core/useBondToken", () => ({ default: m.bondToken }));
vi.mock("@/lib/checkout/signedUnsentOrders", () => ({ rememberSignedUnsent: m.remember }));
vi.mock("@/lib/checkout/orderCommitmentFlow", () => ({
    useOrderCommitmentFlow: () => ({
        signCommitment: m.signCommitment,
        signAndShare: m.signAndShare,
        quoteBuyerFunding: m.quoteBuyerFunding,
        step: m.flow.step,
        error: m.flow.error,
        reset: m.reset,
    }),
}));

const approve = vi.fn();
const approveCall = { address: TOKEN, functionName: "approve" };

const underProvider = ({ children }: { children: ReactNode }) => <CommerceProvider>{children}</CommerceProvider>;
const mount = () => renderHook(() => useCheckout(TOKEN, PATH_CONTRACT), { wrapper: underProvider });

beforeEach(() => {
    vi.clearAllMocks();
    m.address = WALLET;
    m.flow = { step: "idle", error: null };
    m.signCommitment.mockResolvedValue(PAYLOAD);
    m.bondToken.mockReturnValue({
        decimals: 6,
        balance: 1234n,
        needsApproval: true,
        approve,
        approveCall,
        isApprovePending: true,
        isApproveConfirming: false,
        isApproveSuccess: true,
        isApproveError: false,
    });
});

describe("useCheckout", () => {
    it("reads the token for the connected wallet and the path's contract", () => {
        mount();
        expect(m.bondToken).toHaveBeenLastCalledWith(TOKEN, WALLET, PATH_CONTRACT);
    });

    it("reads no balance for a wallet when none is connected, and names no spender before the path is known", () => {
        m.address = undefined;
        renderHook(() => useCheckout(TOKEN, undefined), { wrapper: underProvider });
        expect(m.bondToken).toHaveBeenLastCalledWith(TOKEN, undefined, undefined);
    });

    it("hands on the token's decimals and balance and each state of the authorization under its own name", () => {
        const { result } = mount();
        expect(result.current.decimals).toBe(6);
        expect(result.current.balance).toBe(1234n);
        expect(result.current.needsAuthorization).toBe(true);
        expect(result.current.authorize).toBe(approve);
        expect(result.current.authorizationCall).toBe(approveCall);
        expect(result.current.authorization).toEqual({ isPending: true, isConfirming: false, isSuccess: true, isError: false });
    });

    it("hands on the flow's step, error and its signing and quoting calls, and holds no payload before a root is signed", () => {
        m.flow = { step: "signing", error: "the wallet refused" };
        const { result } = mount();
        expect(result.current.order).toEqual({ step: "signing", error: "the wallet refused", payload: null });
        expect(result.current.signAndShare).toBe(m.signAndShare);
        expect(result.current.quoteBuyerFunding).toBe(m.quoteBuyerFunding);
    });

    it("signRoot signs the preview with its funding, returns the payload, holds it, and keeps it for the tab under the wallet and chain", async () => {
        const { result } = mount();
        let returned: unknown;
        await act(async () => { returned = await result.current.signRoot(PREVIEW, FUNDING); });
        expect(m.signCommitment).toHaveBeenCalledWith(PREVIEW, FUNDING);
        expect(returned).toBe(PAYLOAD);
        expect(result.current.order.payload).toBe(PAYLOAD);
        expect(m.remember).toHaveBeenCalledTimes(1);
        expect(m.remember).toHaveBeenCalledWith({ address: WALLET, chainId: 11155111, payload: PAYLOAD });
    });

    it("signRoot with no wallet connected holds the payload and keeps nothing for the tab", async () => {
        m.address = undefined;
        const { result } = mount();
        await act(async () => { await result.current.signRoot(PREVIEW); });
        expect(result.current.order.payload).toBe(PAYLOAD);
        expect(m.remember).not.toHaveBeenCalled();
    });

    it("a refused signature rejects, holds no payload and keeps nothing", async () => {
        m.signCommitment.mockRejectedValue(new Error("the wallet refused"));
        const { result } = mount();
        await act(async () => {
            await expect(result.current.signRoot(PREVIEW)).rejects.toThrow("the wallet refused");
        });
        expect(result.current.order.payload).toBeNull();
        expect(m.remember).not.toHaveBeenCalled();
    });

    it("resetOrder resets the flow and drops the held payload", async () => {
        const { result } = mount();
        await act(async () => { await result.current.signRoot(PREVIEW); });
        act(() => result.current.resetOrder());
        expect(m.reset).toHaveBeenCalledTimes(1);
        expect(result.current.order.payload).toBeNull();
    });
});
