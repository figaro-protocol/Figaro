/**
 * `acceptOrder` on the direct path: the commit it sends exists only once the
 * seller has signed, so the flow holds that call (`broadcastCall`, built by
 * `commitBroadcastCall`) from the signature until the send ends, and the page
 * shows its gas cost while the wallet asks. Before the signature, and once
 * the send ends, the flow holds nothing.
 *
 * Real crypto for the buyer's signature (a viem local account over the SDK's
 * domain), as in `orderCommitmentFlowCounterSignature.test.tsx`; the wallet
 * prompt, the confirm and the send are stood in. The call held encodes to the
 * calldata of the commit the broadcaster is handed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import { encodeFunctionData } from "viem";
import {
    COMMITMENT_TYPES,
    ZERO_PROCESS_ID,
    buildDomain,
    buildOrderAgreement,
    computeCheckoutHash,
    type Commitment,
    type Hex,
} from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import type { ContractCall } from "@/lib/shared/contractWrite";
import { ANVIL_KEYS } from "../anvilAccounts";

const CHAIN_ID = 31337;
const CORE = "0x00000000000000000000000000000000000000c0" as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;
const SELLER_SIG = `0x${"11".repeat(65)}` as Hex;
const TX = `0x${"cc".repeat(32)}` as Hex;

// Deterministic anvil test keys (devnet-only, publicly known).
const buyerAccount = privateKeyToAccount(ANVIL_KEYS[1]);
const sellerAccount = privateKeyToAccount(ANVIL_KEYS[2]);

const s = vi.hoisted(() => ({
    address: "" as string,
    committed: [] as Array<[Commitment, Hex, Hex]>,
    release: undefined as undefined | (() => void),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => s.address }, {
    useWalletClient: () => ({ data: null }),
    useSignTypedData: () => ({ signTypedDataAsync: async () => SELLER_SIG }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    checkSellerBindsProcess: async () => ({ ok: true }),
}));
vi.mock("@/lib/checkout/orderPreview", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPreview")>()),
    requestSignConfirmation: async () => true,
}));
// The broadcaster is handed the commit; the send is held until released.
vi.mock("@/lib/core/orderCommitted", () => ({
    commitSignedOrder: async ({ payload, commit }: { payload: CommitmentPayload; commit: (c: Commitment, b: Hex, s: Hex) => Promise<Hex> }) =>
        commit(payload.commitment, payload.buyerSig as Hex, payload.sellerSig as Hex),
}));
vi.mock("@/lib/fee/orderFee", async () => (await import("../support/orderFeeMock")).orderFeeMock());
vi.mock("@/lib/core/useFigaroActions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/useFigaroActions")>()),
    useFigaroActions: () => ({
        commit: (c: Commitment, b: Hex, sig: Hex) => {
            s.committed.push([c, b, sig]);
            return new Promise<Hex>((resolve) => { s.release = () => resolve(TX); });
        },
    }),
}));
vi.mock("@/lib/composability/useSwapAndCommitActions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/useSwapAndCommitActions")>()),
    useSwapAndCommitActions: () => ({ swapAndCommit: vi.fn() }),
}));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({}) }));

const { useOrderCommitmentFlow } = await import("@/lib/checkout/orderCommitmentFlow");
const { coreCommitCall } = await import("@/lib/core/useFigaroActions");

const calldata = (call: Pick<ContractCall, "abi" | "functionName" | "args">) =>
    encodeFunctionData({ abi: call.abi, functionName: call.functionName, args: call.args });

async function incoming(): Promise<CommitmentPayload> {
    const { agreement } = buildOrderAgreement(buyerAccount.address, sellerAccount.address, {
        [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: "100" }] },
    }, specSource());
    const commitment: Commitment = {
        processId: ZERO_PROCESS_ID as Hex,
        buyer: buyerAccount.address, seller: sellerAccount.address, token: CURRENCY,
        payment: 100n, runningTotal: 100n,
        checkoutHash: computeCheckoutHash(agreement), salt: 9n, commitDeadline: 9_999_999_999n,
    };
    const buyerSig = await buyerAccount.signTypedData({
        domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment", message: commitment,
    });
    return { commitment, agreement, buyerSig };
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
beforeEach(() => {
    s.address = sellerAccount.address;
    s.committed = [];
    s.release = undefined;
});

describe("acceptOrder — the commit held while it is sent, on the direct path", () => {
    it("holds no call before the accept, holds the commit with both signatures from this wallet while it is sent, and none after", async () => {
        const { result } = renderHook(() => useOrderCommitmentFlow());
        expect(result.current.broadcastCall).toBeNull();
        const order = await incoming();
        let accepting!: Promise<unknown>;
        await act(async () => {
            accepting = result.current.acceptOrder(order);
            for (let i = 0; i < 10 && s.committed.length === 0; i++) await new Promise((r) => setTimeout(r, 0));
        });
        expect(s.committed).toHaveLength(1);
        const held = result.current.broadcastCall;
        expect(held).toMatchObject({ address: CORE, functionName: "commit", account: sellerAccount.address });
        const [c, buyerSig, sellerSig] = s.committed[0];
        expect(sellerSig).toBe(SELLER_SIG);
        expect(calldata(held!)).toBe(calldata(coreCommitCall(c, buyerSig, sellerSig)));
        await act(async () => {
            s.release?.();
            await accepting;
        });
        expect(result.current.step).toBe("done");
        expect(result.current.broadcastCall).toBeNull();
    });
});
