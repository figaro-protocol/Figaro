/**
 * The accept of `useOrderCommitmentFlow` on the batch path: the path is the
 * one the buyer's signature was made for, read from the domain it recovers
 * under, and the seller signs for the same path and sends to a relay.
 *
 * Real crypto throughout: the buyer signs with a viem local account under the
 * verifier's domain or FigaroCore's, and the flow reads the path with the
 * SDK's real `verifyCommitmentSignature`. Stood in for: the wallet prompt, the
 * confirm, the seller's profile read, the order-event read, the relay's
 * answers and the direct broadcast.
 *
 * Proves: a buyer signature for the verifier has the seller sign for the
 * verifier's domain, checks the seller's binding for the batch path, and
 * sends the order to the relay, broadcasting nothing; with no checked relay
 * nothing is signed; a sub-order signed for the direct path that joins a
 * process the chain holds on the batch path is refused before any signature;
 * a buyer signature for FigaroCore keeps the direct broadcast. The wallet's
 * own presentations are kept before it signs, under the order's hash for the
 * contract of the path it signs for (`keepOwnPresentations`).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { FEE_CONFIRMATION } from "../support/orderFeeMock";
import { privateKeyToAccount } from "viem/accounts";
import {
    COMMITMENT_TYPES,
    ZERO_PROCESS_ID,
    buildDomain,
    buildOrderAgreement,
    computeCheckoutHash,
    computeOrderHash,
    type Commitment,
    type Hex,
} from "@figaro-protocol/sdk";
import { SequencerClient, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { encodePresentation } from "@figaro-protocol/sdk/clauses";
import { heldOwnPresentation } from "@/lib/core/witnessContent";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../anvilAccounts";

const CHAIN_ID = 31337;
const CORE = "0x00000000000000000000000000000000000000c0" as Hex;
const VERIFIER = "0x00000000000000000000000000000000000000b7" as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;

const buyerAccount = privateKeyToAccount(ANVIL_KEYS[1]);
const sellerAccount = privateKeyToAccount(ANVIL_KEYS[2]);

const s = vi.hoisted(() => ({
    walletPrompts: [] as Array<{ domain: { verifyingContract: string }; primaryType: string }>,
    bindingPaths: [] as (string | undefined)[],
    heldPath: null as "direct" | "batch" | null,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc" }, {
    useWalletClient: () => ({ data: null }),
    useSignTypedData: () => ({
        signTypedDataAsync: async (typedData: { domain: { verifyingContract: string }; primaryType: string }) => {
            s.walletPrompts.push(typedData);
            return `0x${"11".repeat(65)}`;
        },
    }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/contracts")>();
    return {
        ...actual,
        CONTRACTS: { core: "0x00000000000000000000000000000000000000c0", batchVerifier: "0x00000000000000000000000000000000000000b7" },
        getBatchVerifier: () => "0x00000000000000000000000000000000000000b7",
    };
});
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    processPath: async () => s.heldPath,
}));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    checkSellerBindsProcess: async (_a: unknown, _s: unknown, _r: unknown, path?: string) => {
        s.bindingPaths.push(path);
        return { ok: true };
    },
    followedOrderIssues: () => [],
}));
vi.mock("@/lib/checkout/orderPreview", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPreview")>()),
    requestSignConfirmation: async (...args: unknown[]) => { confirmed.push(args); return true; },
}));
// The arguments of each sign confirm: its last is the order fee the send
// carries, a confirmation on the direct path and null on the batch path.
const confirmed: unknown[][] = [];
const commitSignedOrder = vi.fn(async (_args: { payload: CommitmentPayload }) => `0x${"cc".repeat(32)}` as Hex);
vi.mock("@/lib/core/orderCommitted", () => ({ commitSignedOrder: (args: Parameters<typeof commitSignedOrder>[0]) => commitSignedOrder(args) }));
vi.mock("@/lib/fee/orderFee", async () => (await import("../support/orderFeeMock")).orderFeeMock());
vi.mock("@/lib/core/useFigaroActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/core/useFigaroActions")>()), useFigaroActions: () => ({ commit: vi.fn() }) }));
vi.mock("@/lib/composability/useSwapAndCommitActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/composability/useSwapAndCommitActions")>()), useSwapAndCommitActions: () => ({ swapAndCommit: vi.fn() }) }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({}) }));

const { useOrderCommitmentFlow } = await import("@/lib/checkout/orderCommitmentFlow");

function order(processId: Hex): { agreement: CommitmentPayload["agreement"]; commitment: Commitment } {
    const { agreement } = buildOrderAgreement(buyerAccount.address, sellerAccount.address, {
        [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: "100" }] },
    }, specSource());
    const commitment: Commitment = {
        processId, buyer: buyerAccount.address, seller: sellerAccount.address, token: CURRENCY,
        payment: 100n, runningTotal: processId === ZERO_PROCESS_ID ? 100n : 300n,
        checkoutHash: computeCheckoutHash(agreement), salt: 9n, commitDeadline: 9_999_999_999n,
    };
    return { agreement, commitment };
}

const buyerSignsFor = (contract: Hex, commitment: Commitment) => buyerAccount.signTypedData({
    domain: buildDomain(CHAIN_ID, contract), types: COMMITMENT_TYPES, primaryType: "Commitment", message: commitment,
});

/** A relay that admits every commitment, keeping each it was sent. */
function relay() {
    const sent: unknown[] = [];
    const client = new SequencerClient({
        url: "http://relay.test",
        fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
            sent.push(JSON.parse(String(init?.body)));
            return new Response(JSON.stringify({ id: 7 }), { status: 200 });
        }) as typeof globalThis.fetch,
    });
    return { known: { url: "http://relay.test", client }, sent };
}

async function run<T>(act_: () => Promise<T>): Promise<{ value?: T; caught?: unknown }> {
    let out: { value?: T; caught?: unknown } = {};
    await act(async () => {
        try { out = { value: await act_() }; } catch (e) { out = { caught: e }; }
    });
    return out;
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
beforeEach(() => {
    confirmed.length = 0;
    s.walletPrompts = [];
    s.bindingPaths = [];
    s.heldPath = null;
    commitSignedOrder.mockClear();
});

describe("acceptOrder follows the path the buyer signed for", () => {
    it("a buyer signature for the verifier: the seller signs for the verifier, the binding is checked for the batch path, and the order goes to the relay", async () => {
        const { agreement, commitment } = order(ZERO_PROCESS_ID as Hex);
        const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(VERIFIER, commitment) };
        const r = relay();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: r.known }));
        expect(out.caught).toBeUndefined();
        expect(out.value).toEqual({ act: "commit", operationId: 7, relayUrl: "http://relay.test", commitDeadline: commitment.commitDeadline });
        expect(s.walletPrompts.map((p) => [p.primaryType, p.domain.verifyingContract])).toEqual([["Commitment", VERIFIER]]);
        expect(s.bindingPaths).toEqual(["batch"]);
        expect(r.sent).toHaveLength(1);
        expect(Object.keys((r.sent[0] as { operation: object }).operation)).toEqual(["Commit"]);
        expect(commitSignedOrder).not.toHaveBeenCalled();
        expect(result.current.relayReceipt?.operationId).toBe(7);
        // The batch path carries no order fee: the confirm shows none.
        expect(confirmed.map((args) => args[4])).toEqual([null]);
    });

    it("a buyer signature for the verifier with no checked relay: nothing is signed or sent", async () => {
        const { agreement, commitment } = order(ZERO_PROCESS_ID as Hex);
        const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(VERIFIER, commitment) };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: null }));
        expect(String((out.caught as Error).message)).toMatch(/no relay that passes the check/);
        expect(s.walletPrompts).toHaveLength(0);
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("a sub-order signed for FigaroCore that joins a process the chain holds on the batch path is refused before any signature", async () => {
        s.heldPath = "batch";
        const { agreement, commitment } = order(`0x${"0f".repeat(32)}` as Hex);
        const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(CORE, commitment) };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload));
        expect(String((out.caught as Error).message)).toMatch(/holds on the batch path, and it was signed for the direct path/);
        expect(s.walletPrompts).toHaveLength(0);
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("a buyer signature for FigaroCore: the seller signs for FigaroCore and the order is broadcast directly", async () => {
        const { agreement, commitment } = order(ZERO_PROCESS_ID as Hex);
        const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(CORE, commitment) };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload));
        expect(out.caught).toBeUndefined();
        expect(s.walletPrompts.map((p) => p.domain.verifyingContract)).toEqual([CORE]);
        expect(s.bindingPaths).toEqual(["direct"]);
        expect(commitSignedOrder).toHaveBeenCalledTimes(1);
        // The direct path's send carries the order fee, shown in the confirm.
        expect(confirmed.map((args) => args[4])).toEqual([FEE_CONFIRMATION]);
    });
});

describe("acceptOrder keeps this wallet's own presentations before it signs", () => {
    const WALLET = ANVIL_ACCOUNTS[5];
    const shown = encodePresentation({ standard: "a-standard", presentation: { p: 1 } });
    const at = (commitment: Commitment, contract: Hex) => ({
        orderHash: computeOrderHash(commitment, CHAIN_ID, contract), clause: keyOf("figaro-commerce"), stage: 1, field: "shown",
    });
    const own = () => [{ clause: keyOf("figaro-commerce") as Hex, stage: 1, content: { shown } }];

    it.each([
        { name: "the direct path", contract: CORE, relayed: false },
        { name: "the batch path", contract: VERIFIER, relayed: true },
    ])("on $name, under the order's hash for that path's contract", async ({ contract, relayed }) => {
        localStorage.clear();
        const { agreement, commitment } = order(ZERO_PROCESS_ID as Hex);
        const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(contract, commitment) };
        const r = relay();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: relayed ? r.known : null, ownPresentations: own() }));
        expect(out.caught).toBeUndefined();
        expect(heldOwnPresentation({ address: WALLET, chainId: CHAIN_ID }, at(commitment, contract))).toBe(shown);
        expect(heldOwnPresentation({ address: WALLET, chainId: CHAIN_ID }, at(commitment, contract === CORE ? VERIFIER : CORE))).toBeNull();
    });

    it("keeps nothing when the wallet attached none", async () => {
        localStorage.clear();
        const { agreement, commitment } = order(ZERO_PROCESS_ID as Hex);
        const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(CORE, commitment) };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        expect((await run(() => result.current.acceptOrder(payload))).caught).toBeUndefined();
        expect(heldOwnPresentation({ address: WALLET, chainId: CHAIN_ID }, at(commitment, CORE))).toBeNull();
    });
});

