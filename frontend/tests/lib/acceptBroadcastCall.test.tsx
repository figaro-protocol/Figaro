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
    ZERO_PROCESS_ID,
    type Commitment,
    type Hex,
} from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { primeClauseSpecs } from "./primeClauseSpecs";
import type { ContractCall } from "@/lib/shared/contractWrite";
import { ANVIL_KEYS } from "../anvilAccounts";
import { oneItemOrder, signCommitment } from "../support/signedOrder";
import { WALLET_SIGNATURE } from "../support/wagmiMock";
import { CORE } from "../support/parties";

const CHAIN_ID = 31337;
const TOKEN = `0x${"ab".repeat(20)}` as Hex;
const TX = `0x${"cc".repeat(32)}` as Hex;

// Deterministic anvil test keys (devnet-only, publicly known).
const buyerAccount = privateKeyToAccount(ANVIL_KEYS[1]);
const sellerAccount = privateKeyToAccount(ANVIL_KEYS[2]);

const s = vi.hoisted(() => ({
    address: "" as string,
    committed: [] as Array<[Commitment, Hex, Hex]>,
    release: undefined as undefined | (() => void),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).signingWagmiMock({ address: () => s.address }));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: (await import("../support/parties")).CORE }));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    checkSellerBindsProcessDesign: async () => ({ ok: true }),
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
// The accept reads which orders are committed before the bond approval: none here.
vi.mock("@/lib/core/indexer", async () => (await import("../support/withdrawGateNet")).quietOrderScanMock());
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
    const { agreement, commitment } = oneItemOrder(buyerAccount.address, sellerAccount.address, {
        processId: ZERO_PROCESS_ID as Hex, token: TOKEN, payment: 100n, runningTotal: 100n, salt: 9n,
    });
    const buyerSig = await signCommitment(buyerAccount, commitment, CORE, CHAIN_ID);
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
        expect(sellerSig).toBe(WALLET_SIGNATURE);
        expect(calldata(held!)).toBe(calldata(coreCommitCall(c, buyerSig, sellerSig)));
        await act(async () => {
            s.release?.();
            await accepting;
        });
        expect(result.current.step).toBe("done");
        expect(result.current.broadcastCall).toBeNull();
    });
});
