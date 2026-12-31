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
 *
 * What the order costs on the batch path is shown in the confirm before the
 * wallet signs; the wallet is then asked for one ETH allowance to the relay's
 * operator, and its delegation goes with the order. A wallet that cannot grant
 * one, and a relay that pays another DAO, sign and send nothing.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/orderFlowQuiet";
import { renderHook } from "@testing-library/react";
import { FEE_CONFIRMATION } from "../support/orderFeeMock";
import { GRANTED, OPERATOR, QUOTE_DAO, payingWallet, quoteBody } from "../support/batchPaymentMock";
import { privateKeyToAccount } from "viem/accounts";
import {
    ZERO_PROCESS_ID,
    computeOrderHash,
    orderFee,
    type Commitment,
    type Hex,
} from "@figaro-protocol/sdk";
import { SequencerClient, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import { encodePresentation } from "@figaro-protocol/sdk/clauses";
import { heldOwnPresentation } from "@/lib/core/witnessContent";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../anvilAccounts";
import { acted as run } from "../support/readStates";
import { oneItemOrder, signCommitment } from "../support/signedOrder";
import { CORE, RETIRED_VERIFIER, VERIFIER } from "../support/parties";

const CHAIN_ID = 31337;
const TOKEN = `0x${"ab".repeat(20)}` as Hex;

const buyerAccount = privateKeyToAccount(ANVIL_KEYS[1]);
// The connected wallet of the wagmi stand-in.
const sellerAccount = privateKeyToAccount(ANVIL_KEYS[5]);

const s = vi.hoisted(() => ({
    wallet: null as unknown,
    client: {
        chain: { id: 31337 },
        getCode: async () => "0x6001",
        getBlock: async () => ({ timestamp: 5_000n, baseFeePerGas: 1_000_000_000n }),
    },
    walletPrompts: [] as Array<{ domain: { verifyingContract: string }; primaryType: string }>,
    bindingPaths: [] as (string | undefined)[],
    heldPath: null as "direct" | "batch" | null,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).signingWagmiMock<{ domain: { verifyingContract: string }; primaryType: string }>({ address: () => "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", client: () => s.client }, (typedData) => { s.walletPrompts.push(typedData); }, { useWalletClient: () => ({ data: s.wallet }) }));
vi.mock("@/lib/core/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/contracts")>();
    const { CORE, VERIFIER } = await import("../support/parties");
    return {
        ...actual,
        CONTRACTS: { core: CORE, batchVerifier: VERIFIER },
        getBatchVerifier: () => VERIFIER,
    };
});
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    processPath: async () => s.heldPath,
}));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    checkSellerBindsProcessDesign: async (_a: unknown, _s: unknown, _r: unknown, path?: string) => {
        s.bindingPaths.push(path);
        return { ok: true };
    },
    followedOrderIssues: () => [],
}));
vi.mock("@/lib/checkout/orderPreview", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPreview")>()),
    requestSignConfirmation: async (...args: unknown[]) => { confirmed.push(args); return true; },
    requestCommitConfirmation: async (...args: unknown[]) => { committed.push(args); return true; },
}));
// The arguments of each sign confirm: its last is the order fee the send
// carries.
const confirmed: unknown[][] = [];
/** The arguments of each commit confirm: its last is the same. */
const committed: unknown[][] = [];
const commitSignedOrder = vi.fn(async (_args: { payload: CommitmentPayload }) => `0x${"cc".repeat(32)}` as Hex);
vi.mock("@/lib/core/orderCommitted", () => ({ commitSignedOrder: (args: Parameters<typeof commitSignedOrder>[0]) => commitSignedOrder(args) }));

const { useOrderCommitmentFlow } = await import("@/lib/checkout/orderCommitmentFlow");

function order(processId: Hex): { agreement: CommitmentPayload["agreement"]; commitment: Commitment } {
    return oneItemOrder(buyerAccount.address, sellerAccount.address, {
        processId, token: TOKEN, payment: 100n, runningTotal: processId === ZERO_PROCESS_ID ? 100n : 300n, salt: 9n,
    });
}

const buyerSignsFor = (contract: Hex, commitment: Commitment) => signCommitment(buyerAccount, commitment, contract);

/** A relay that quotes `quote` and admits every commitment, keeping each it
 *  was sent. */
function relay(quote: Record<string, unknown> = quoteBody()) {
    const sent: unknown[] = [];
    const client = new SequencerClient({
        url: "http://relay.test",
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).endsWith("/quote")) return new Response(JSON.stringify(quote), { status: 200 });
            sent.push(JSON.parse(String(init?.body)));
            return new Response(JSON.stringify({ id: 7 }), { status: 200 });
        }) as typeof globalThis.fetch,
    });
    return { known: { url: "http://relay.test", client }, sent };
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
let wallet: ReturnType<typeof payingWallet>;
beforeEach(() => {
    process.env.NEXT_PUBLIC_DAO_TREASURY = QUOTE_DAO;
    wallet = payingWallet();
    s.wallet = wallet.wallet;
    confirmed.length = 0;
    committed.length = 0;
    s.walletPrompts = [];
    s.bindingPaths = [];
    s.heldPath = null;
    commitSignedOrder.mockClear();
});

/** A root order the buyer signed for the verifier. */
async function signedForVerifier() {
    const { agreement, commitment } = order(ZERO_PROCESS_ID as Hex);
    const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(VERIFIER, commitment) };
    return { commitment, payload };
}

describe("an order of a process a replaced verifier holds", () => {
    beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS", RETIRED_VERIFIER); });
    afterEach(() => { vi.unstubAllEnvs(); });

    /** A further order of a process, which the buyer signed for the replaced verifier. */
    async function signedForReplaced() {
        const { agreement, commitment } = order(`0x${"7a".repeat(32)}` as Hex);
        const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(RETIRED_VERIFIER, commitment) };
        return { commitment, payload };
    }

    it("the seller signs for that verifier and the order goes to a relay that lands there", async () => {
        s.heldPath = "batch";
        const { payload } = await signedForReplaced();
        const r = relay();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: { ...r.known, batchVerifier: RETIRED_VERIFIER } }));
        expect(out.caught).toBeUndefined();
        expect(s.walletPrompts.map((p) => [p.primaryType, p.domain.verifyingContract])).toEqual([["Commitment", RETIRED_VERIFIER]]);
        expect(r.sent).toHaveLength(1);
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it.each([
        ["a relay checked against the live verifier", { batchVerifier: VERIFIER }],
        ["a relay the check named no verifier for", {}],
    ])("%s: nothing is signed or sent", async (_name, landsAt) => {
        s.heldPath = "batch";
        const { payload } = await signedForReplaced();
        const r = relay();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: { ...r.known, ...landsAt } }));
        expect(String((out.caught as Error).message)).toMatch(new RegExp(`signed for the batch verifier ${RETIRED_VERIFIER}, and the relay in use lands its batches at ${VERIFIER}`));
        expect(s.walletPrompts).toHaveLength(0);
        expect(r.sent).toHaveLength(0);
    });

    it("a first order signed for the replaced verifier is the two parties' choice: the seller signs for it, through a relay that lands there", async () => {
        const { agreement, commitment } = order(ZERO_PROCESS_ID as Hex);
        const payload: CommitmentPayload = { agreement, commitment, buyerSig: await buyerSignsFor(RETIRED_VERIFIER, commitment) };
        const r = relay();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: { ...r.known, batchVerifier: RETIRED_VERIFIER } }));
        expect(out.caught).toBeUndefined();
        expect(s.walletPrompts.map((p) => [p.primaryType, p.domain.verifyingContract])).toEqual([["Commitment", RETIRED_VERIFIER]]);
        expect(r.sent).toHaveLength(1);
    });

    it("an order signed for the live verifier does not go to a relay of the replaced one", async () => {
        const { payload } = await signedForVerifier();
        const r = relay();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: { ...r.known, batchVerifier: RETIRED_VERIFIER } }));
        expect(String((out.caught as Error).message)).toMatch(/the relay in use lands its batches at/);
        expect(s.walletPrompts).toHaveLength(0);
        expect(r.sent).toHaveLength(0);
    });

    it("a verifier the record does not name is no path: the order is refused", async () => {
        vi.stubEnv("NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS", "");
        const { payload } = await signedForReplaced();
        const r = relay();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: { ...r.known, batchVerifier: RETIRED_VERIFIER } }));
        expect(String((out.caught as Error).message)).toMatch(/counterparty signature is missing or invalid/);
        expect(s.walletPrompts).toHaveLength(0);
    });
});

describe("acceptOrder follows the path the buyer signed for", () => {
    it("a buyer signature for the verifier: the seller signs for the verifier, the binding is checked for the batch path, and the order goes to the relay", async () => {
        const { commitment, payload } = await signedForVerifier();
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
        // The direct path's fee and the order's share of the batch's gas, in
        // the confirm before the signature.
        const fee = orderFee(true, 1_000_000_000n);
        const allowance = orderFee(true, 2_000_000_000n) + 1_000_000n * 2_000_000_000n;
        expect(confirmed.map((args) => args[4])).toEqual([expect.objectContaining({
            feeWei: fee,
            batch: { operator: OPERATOR, gasShareWei: 10n ** 15n, allowanceWei: allowance, landingSecs: 3600 },
        })]);
        // The wallet is asked once, for this order's cost, for as long as the
        // operator takes to land it, and what it grants goes with the order.
        const asked = wallet.calls.filter((c) => c.method === "wallet_requestExecutionPermissions");
        expect(asked).toHaveLength(1);
        expect(asked[0].params).toEqual([expect.objectContaining({
            to: OPERATOR,
            permission: expect.objectContaining({ isAdjustmentAllowed: true, data: expect.objectContaining({ allowanceAmount: `0x${allowance.toString(16)}` }) }),
            rules: [{ type: "expiry", data: { timestamp: 8_600 } }],
        })]);
        expect((r.sent[0] as { payment: unknown }).payment).toEqual({ delegation: GRANTED });
    });

    it.each([
        ["a wallet that does not know ERC-7715", () => { s.wallet = payingWallet({ grants: false }).wallet; }, quoteBody(), /does not offer the ETH allowance.*Ask for the order on the direct path/],
        ["no wallet client", () => { s.wallet = null; }, quoteBody(), /does not offer the ETH allowance/],
        ["a relay that pays another DAO", () => {}, quoteBody({ dao: OPERATOR }), /another DAO or founder than this site states/],
        ["a relay that pays another founder", () => {}, quoteBody({ founder: OPERATOR }), /another DAO or founder than this site states/],
    ])("%s: nothing is signed or sent", async (_name, arrange, quote, message) => {
        arrange();
        const { payload } = await signedForVerifier();
        const r = relay(quote);
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: r.known }));
        expect(String((out.caught as Error).message)).toMatch(message);
        expect(s.walletPrompts).toHaveLength(0);
        expect(r.sent).toHaveLength(0);
    });

    it("a party that declines the allowance in its wallet: the order is not sent", async () => {
        s.wallet = { request: async (call: { method: string; params?: unknown }) => {
            if (call.method === "wallet_requestExecutionPermissions") throw new Error("User rejected the request.");
            return wallet.wallet.request(call);
        } };
        const { payload } = await signedForVerifier();
        const r = relay();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: r.known }));
        expect(String((out.caught as Error).message)).toMatch(/rejected/);
        expect(r.sent).toHaveLength(0);
    });

    it("the relay's own operator sends an order: it is asked for no allowance", async () => {
        s.wallet = null;
        const { payload } = await signedForVerifier();
        const r = relay(quoteBody({ operator: ANVIL_ACCOUNTS[5] }));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: r.known }));
        expect(out.caught).toBeUndefined();
        expect((confirmed[0][4] as { batch: { allowanceWei: unknown } }).batch.allowanceWei).toBeNull();
        expect((r.sent[0] as { payment: unknown }).payment).toEqual({});
    });

    it("the relay's operator is the order's other party: it pays from its own account, and this wallet is asked for no allowance", async () => {
        // A wallet that could grant none: none is needed.
        s.wallet = null;
        const { commitment, payload } = await signedForVerifier();
        const r = relay(quoteBody({ operator: commitment.buyer }));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.acceptOrder(payload, undefined, { relay: r.known }));
        expect(out.caught).toBeUndefined();
        expect((confirmed[0][4] as { batch: { allowanceWei: unknown } }).batch.allowanceWei).toBeNull();
        expect(wallet.calls.filter((c) => c.method === "wallet_requestExecutionPermissions")).toHaveLength(0);
        expect((r.sent[0] as { payment: unknown }).payment).toEqual({});
    });

    it("a buyer signature for the verifier with no checked relay: nothing is signed or sent", async () => {
        const { payload } = await signedForVerifier();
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

describe("commitOrder on the batch path", () => {
    /** An order both parties signed for the verifier. */
    const signedByBoth = async (seller = sellerAccount) => {
        const base = order(ZERO_PROCESS_ID as Hex);
        const commitment = { ...base.commitment, seller: seller.address };
        const sellerSig = await signCommitment(seller, commitment, VERIFIER);
        return { ...base, commitment, buyerSig: await buyerSignsFor(VERIFIER, commitment), sellerSig } as CommitmentPayload;
    };

    it("shows the cost, asks the wallet for the allowance and sends the delegation with the order", async () => {
        const r = relay();
        const payload = await signedByBoth();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.commitOrder(payload, { relay: r.known }));
        expect(out.caught).toBeUndefined();
        expect((committed[0][3] as { batch: { operator: string } }).batch.operator).toBe(OPERATOR);
        expect((r.sent[0] as { payment: unknown }).payment).toEqual({ delegation: GRANTED });
    });

    it("a wallet that is no party of the order is refused before its wallet is asked", async () => {
        const r = relay();
        const payload = await signedByBoth(privateKeyToAccount(ANVIL_KEYS[3]));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const out = await run(() => result.current.commitOrder(payload, { relay: r.known }));
        expect(String((out.caught as Error).message)).toMatch(/buyer or its seller pays/);
        expect(wallet.calls).toHaveLength(0);
        expect(r.sent).toHaveLength(0);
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

