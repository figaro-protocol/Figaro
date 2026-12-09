/**
 * YourTurnCard on the batch path: the order's own signature names the path,
 * and the act is handed the relay that passed the check.
 *
 * The join under test: the buyer's signature on the payload → the real
 * `usePayloadPath` (the path whose contract the signature verifies under) →
 * the real `useCheckedRelay` (the verifier's key read from the chain, the
 * relay's status read over HTTP, the real `checkRelay`) → the card's act,
 * which receives that relay, and the approval hook, which receives that
 * path's contract as spender. The stand-ins are the node's read of the
 * verifier's key, the relay's HTTP answer, and the approval hook, which
 * keeps the arguments the card handed it.
 *
 * The buyer signs with a real key, once for the batch verifier and once for
 * the Core, so the two paths are two different signatures over one order.
 *
 * The card also names the party the order came from: the other party to
 * the connected wallet. A seller may sign first and relay the order to its
 * buyer, so with the buyer connected the card names the seller.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import { COMMITMENT_TYPES, buildDomain, type Hex } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";

const BUYER_ACCOUNT = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const SELLER_ACCOUNT = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CORE = "0x1111111111111111111111111111111111111111" as const;
const VERIFIER = "0x2222222222222222222222222222222222222222" as const;
const OTHER_VERIFIER = "0x9999999999999999999999999999999999999999" as const;
const VKEY = `0x${"5a".repeat(32)}` as Hex;
const RELAY = "http://relay.test";
const CHAIN_ID = 31337;

const wallet = vi.hoisted(() => ({
    /** The connected wallet; the seller's unless a test connects the buyer. */
    address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
}));
const approval = vi.hoisted(() => ({
    /** What the card handed the approval hook, on each render. */
    args: [] as Array<{ tokenAddress?: string; owner?: string; spender?: string }>,
}));
const CLIENT = vi.hoisted(() => ({
    chain: { id: 31337 },
    readContract: async () => `0x${"5a".repeat(32)}`,
}));

// The token's contract panel reads the chain on its own; it is held by
// `TokenContractPanel.test.tsx` and `TokenContractPanelOnPages.test.tsx`.
vi.mock("@/components/runtime/TokenContractPanel", () => ({ TokenContractPanel: () => null }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
    address: () => wallet.address,
    client: () => CLIENT,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: "0x1111111111111111111111111111111111111111", batchVerifier: "0x2222222222222222222222222222222222222222" },
        batchVerifier: () => "0x2222222222222222222222222222222222222222",
    }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
// No party's profile names a relay: the one candidate is this browser's setting.
vi.mock("@/lib/registries/profileFetcher", () => ({ profileReaderForChain: () => async () => null }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(6));
vi.mock("@/lib/core/useTokenApproval", () => ({
    default: (args: { tokenAddress?: string; owner?: string; spender?: string }) => (approval.args.push(args), {
        needsApproval: () => false,
        approve: vi.fn(),
        isApprovePending: false,
        isApproveConfirming: false,
        isApproveSuccess: false,
        isApproveError: false,
    }),
}));

import { YourTurnCard } from "@/app/(app)/orders/_components/OrdersList";

const COMMITMENT = {
    processId: `0x${"11".repeat(32)}` as Hex,
    buyer: BUYER_ACCOUNT.address,
    seller: SELLER_ACCOUNT.address,
    token: "0x00000000000000000000000000000000000000c1" as Hex,
    payment: 25_000_000n,
    runningTotal: 40_000_000n,
    checkoutHash: `0x${"22".repeat(32)}` as Hex,
    salt: 7n,
    commitDeadline: 1_893_456_000n,
};

let batchPayload: CommitmentPayload;
let directPayload: CommitmentPayload;
let sellerFirstPayload: CommitmentPayload;

beforeAll(async () => {
    // The connected wallet of the wagmi stand-in is the seller's.
    expect(SELLER_ACCOUNT.address).toBe("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
    const signFor = (contract: Hex) => BUYER_ACCOUNT.signTypedData({
        domain: buildDomain(CHAIN_ID, contract), types: COMMITMENT_TYPES, primaryType: "Commitment", message: COMMITMENT,
    });
    batchPayload = { commitment: COMMITMENT, agreement: { clauses: [] }, buyerSig: await signFor(VERIFIER) } as unknown as CommitmentPayload;
    directPayload = { commitment: COMMITMENT, agreement: { clauses: [] }, buyerSig: await signFor(CORE) } as unknown as CommitmentPayload;
    const sellerSig = await SELLER_ACCOUNT.signTypedData({
        domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment", message: COMMITMENT,
    });
    sellerFirstPayload = { commitment: COMMITMENT, agreement: { clauses: [] }, sellerSig } as unknown as CommitmentPayload;
});

/** The relay's status answer; every request is kept. */
let asked: string[] = [];
function relayNames(batchVerifier: string) {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        if (!url.endsWith("/status")) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify({
            wire_format_version: 1, chain_id: CHAIN_ID, browser_submit_origins: [window.location.origin],
            batch_verifier: batchVerifier, program_vkey: VKEY,
            state_root: `0x${"00".repeat(31)}01`, pending_ops: 0, pending_usage_claims: 0, batches_settled: 0,
        }), { status: 200 });
    }));
}

beforeEach(() => {
    cleanup();
    wallet.address = SELLER_ACCOUNT.address;
    approval.args = [];
    asked = [];
    window.localStorage.setItem("figaro-relay-url", RELAY);
});
afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
});

/** Both parties' member listings, so the card names each by its listed name. */
const LISTINGS = [
    { address: BUYER_ACCOUNT.address, name: "Listed Buyer" },
    { address: SELLER_ACCOUNT.address, name: "Listed Seller" },
] as never;

function renderCard(payload: CommitmentPayload) {
    const onAct = vi.fn();
    render(<YourTurnCard act="accept" payload={payload} onAct={onAct} onDismiss={() => {}} isActing={false} listings={LISTINGS} />);
    return onAct;
}
const sender = () => screen.getByText(/^From /);
const accept = () => screen.getByTestId("btn-accept-order") as HTMLButtonElement;
const lastSpender = () => approval.args[approval.args.length - 1]?.spender;

describe("YourTurnCard — an order the buyer signed for the batch verifier", () => {
    it("opens once a relay passes the check, hands the act that relay, and approves the bond to the verifier", async () => {
        relayNames(VERIFIER);
        const onAct = renderCard(batchPayload);
        // Held while the signature and the relay are read.
        expect(accept().disabled).toBe(true);
        await screen.findByTestId("orders-relay-in-use", undefined, { timeout: 5000 });
        await waitFor(() => expect(accept().disabled).toBe(false));
        expect(asked).toContain(`${RELAY}/status`);

        fireEvent.click(accept());
        expect(onAct).toHaveBeenCalledTimes(1);
        const [beforeBroadcast, relay] = onAct.mock.calls[0] as [() => Promise<void>, { url: string; client: unknown } | null];
        expect(typeof beforeBroadcast).toBe("function");
        expect(relay?.url).toBe(RELAY);
        expect(relay?.client).toBeTruthy();
        // The bond's allowance goes to the contract the order was signed for.
        expect(lastSpender()?.toLowerCase()).toBe(VERIFIER);
        expect(approval.args[approval.args.length - 1]?.owner).toBe(SELLER_ACCOUNT.address);
    });

    it("stays closed when the only relay answers for another verifier, and names no relay in use", async () => {
        relayNames(OTHER_VERIFIER);
        const onAct = renderCard(batchPayload);
        await screen.findByTestId("orders-relay-none", undefined, { timeout: 5000 });
        expect(screen.queryByTestId("orders-relay-in-use")).toBeNull();
        expect(accept().disabled).toBe(true);
        fireEvent.click(accept());
        expect(onAct).not.toHaveBeenCalled();
    });
});

describe("YourTurnCard — the same order signed for the Core", () => {
    it("opens with no relay read, hands the act no relay, and approves the bond to the Core", async () => {
        relayNames(VERIFIER);
        const onAct = renderCard(directPayload);
        await waitFor(() => expect(accept().disabled).toBe(false), { timeout: 5000 });
        expect(screen.queryByTestId("orders-relay-panel")).toBeNull();
        expect(asked).toHaveLength(0);

        fireEvent.click(accept());
        expect(onAct).toHaveBeenCalledTimes(1);
        expect(onAct.mock.calls[0][1]).toBeNull();
        expect(lastSpender()?.toLowerCase()).toBe(CORE);
    });
});

describe("YourTurnCard — the party the order came from", () => {
    it("names the buyer when the seller is connected and the buyer signed first", async () => {
        relayNames(VERIFIER);
        renderCard(directPayload);
        await waitFor(() => expect(accept().disabled).toBe(false), { timeout: 5000 });
        expect(sender().textContent).toBe("From Listed Buyer");
    });

    it("names the seller when the buyer is connected and only the seller signed", async () => {
        relayNames(VERIFIER);
        wallet.address = BUYER_ACCOUNT.address;
        renderCard(sellerFirstPayload);
        await waitFor(() => expect(accept().disabled).toBe(false), { timeout: 5000 });
        expect(sender().textContent).toBe("From Listed Seller");
        expect(screen.getByTestId("order-your-turn-card").textContent).not.toMatch(/Listed Buyer/);
        // The bond named is the buyer's own.
        expect(screen.getByTestId("order-your-turn-card").textContent).toMatch(/Your buyer bond:/);
    });
});
