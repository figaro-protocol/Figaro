/**
 * useSemanticProcessWorkspace — failed reads take no action: a failed
 * attestation read is never `[]`, so no process model and no attest/resolve
 * capability is derived on it. (A registration stake that cannot be read sends
 * no transaction: `useRegisterMember` reads it at call time, tested in
 * contractWriteSites.test.tsx.)
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { OrderState, type Order } from "@/lib/core/store";

const PROCESS = `0x${"ab".repeat(32)}`;
// One active order as the store folds it from OrderCommitted.
const ORDER: Order = {
    orderHash: `0x${"01".repeat(32)}`,
    processId: PROCESS,
    buyer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    seller: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    token: "0x0000000000000000000000000000000000000001",
    payment: 100n,
    runningTotal: 100n,
    buyerBond: 200n,
    sellerBond: 200n,
    salt: 1n,
    commitDeadline: 0n,
    checkoutHash: `0x${"cd".repeat(32)}`,
    state: OrderState.Active,
};

const mocks = vi.hoisted(() => ({
    attestations: vi.fn(),
    derive: vi.fn(),
    register: vi.fn(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" }, {
    useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false }),
    useSignTypedData: () => ({ signTypedDataAsync: vi.fn() }),
}));
vi.mock("@/hooks/useWalletProcessIds", () => ({ useWalletProcessIds: () => [] }));
const ORDERS = { status: "present", value: [ORDER] };
vi.mock("@/hooks/useProcessOrders", () => ({ useProcessOrders: () => ORDERS }));
vi.mock("@/hooks/useProcessAgreements", () => ({ useProcessAgreements: () => new Map() }));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, approve: vi.fn(), refetchAllowance: vi.fn() }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/lib/core/useFigaroActions", () => ({ useFigaroActions: () => ({ resolveProcess: vi.fn(), hash: undefined, isPending: false }) }));
vi.mock("@/lib/rewards/useUsageRecorder", () => ({ useUsageRecorder: () => ({}) }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0 }) }));
vi.mock("@/lib/core/useAttestationCoordinatorActions", () => ({
    useAttestationCoordinatorActions: () => ({ isPending: false, isConfirming: false, isSuccess: false, submitAttestation: vi.fn() }),
}));
vi.mock("@/lib/registries/useMembersRegistry", () => ({
    useRegisterMember: () => ({ register: mocks.register, isPending: false, isConfirming: false, isSuccess: false }),
    useUpdateProfile: () => ({ updateProfile: vi.fn(), isPending: false, isConfirming: false, isSuccess: false }),
    useWithdrawDeposit: () => ({ withdraw: vi.fn(), isPending: false, isConfirming: false, isSuccess: false }),
    useWithdrawalCooldown: () => ({ data: 60n }),
}));
vi.mock("@/lib/core/attestationIndexer", () => ({ getAttestationsByProcess: (...a: unknown[]) => mocks.attestations(...a) }));
vi.mock("@/lib/semantic/deriveProcessModelFromRuntime", () => ({
    deriveProcessModelFromRuntime: (...a: unknown[]) => mocks.derive(...a),
}));
vi.mock("@/lib/semantic/createCapabilityExecutors", () => ({
    createCapabilityExecutors: () => ({ executorCallbacks: {} }),
}));

import { useSemanticProcessWorkspace } from "@/hooks/useSemanticProcessWorkspace";

const MODEL = { capabilities: [{ id: "attest" }], orders: [] };

describe("useSemanticProcessWorkspace — failed reads take no action", () => {
    afterEach(() => { vi.clearAllMocks(); });

    it("a failed attestation read derives no model and offers no capability", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.attestations.mockRejectedValue(new Error("fetch failed: RPC unreachable"));
        mocks.derive.mockReturnValue(MODEL);
        const { result } = renderHook(() => useSemanticProcessWorkspace({ processId: PROCESS }));
        await waitFor(() => expect(mocks.attestations).toHaveBeenCalled());
        await new Promise((r) => setTimeout(r, 20));
        expect(result.current.processModel).toBeNull();
        expect(result.current.runtimeCapabilities).toEqual([]);
        // The model is derived from what was read, never from a stand-in empty list.
        expect(mocks.derive).not.toHaveBeenCalled();
    });

    // The positive beside it: with the same reads, a present attestation read
    // derives the model, so the absence above is the failed read's doing.
    it("a present attestation read derives the model from the attestations read", async () => {
        mocks.attestations.mockResolvedValue([]);
        mocks.derive.mockReturnValue(MODEL);
        const { result } = renderHook(() => useSemanticProcessWorkspace({ processId: PROCESS }));
        await waitFor(() => expect(result.current.processModel).toBe(MODEL));
        expect(mocks.derive.mock.calls.at(-1)?.[5]).toEqual([]);
    });
});
