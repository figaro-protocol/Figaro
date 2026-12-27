/**
 * YourTurnCard — the `/orders` card for a relayed order whose next act is
 * this wallet's. `act="accept"`: an order awaiting this wallet's
 * counter-signature, as the seller of a buyer's order or as the buyer of a
 * seller-initiated one. Accepting opens the accept flow, whose first act is
 * the terms confirm; the acting party's OWN bond allowance is approved only
 * after that confirm, inside the flow, so a party who reads the terms and
 * declines has sent no transaction and left no allowance behind. The card
 * hands the flow the approval step (`beforeBroadcast`); clicking Accept
 * approves nothing. The bond is the party's: a seller locks 2 × cumulative
 * value, a buyer 2 × payment. `act="submit"`: a fully signed order relayed
 * back for the seller's broadcast — the same step, run after the commit
 * confirm; clicking Submit approves nothing.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUYER, SELLER } from "../support/parties";
import { gasPricedClient } from "../support/gasClient";
import { fireEvent, render, screen } from "@testing-library/react";
import { calculateBonds } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";


const approval = vi.hoisted(() => ({
    covered: false,
    approve: (() => {}) as (amount: bigint) => void,
    /** What the card handed the approval hook: the token, the owner and the spender. */
    args: [] as unknown[],
}));
const wallet = vi.hoisted(() => ({
    address: "0x00000000000000000000000000000000000000a1",
    path: { status: "present", value: "direct" } as { status: "pending" } | { status: "present"; value: "direct" | "batch" },
    /** The relay in use for a batch-path order, as the relay check reports it. */
    relay: null as null | { url: string; client: string },
    /** The page's public client: absent unless a case gives one. */
    client: undefined as unknown,
    /** Each call the client was asked to estimate. */
    estimated: [] as Array<{ functionName: string; address: string; args: unknown[] }>,
    /** The latest block the chain answers; null while the read fails. */
    block: { timestamp: 1_000_000_000n } as { timestamp: bigint } | null,
}));

// The token's contract panel reads the chain on its own; it is held by
// `TokenContractPanel.test.tsx` and `TokenContractPanelOnPages.test.tsx`.
vi.mock("@/components/runtime/TokenContractPanel", () => ({ TokenContractPanel: () => null }));
// The relay check and its panel are held by their own tests; here the check's verdict is the input.
vi.mock("@/lib/registries/useCheckedRelay", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useCheckedRelay")>()),
    useCheckedRelay: () => ({
        relay: wallet.relay,
        read: { status: "present", value: { relay: wallet.relay, passing: [], checks: [] } },
        setting: null, setSetting: () => true, choose: () => {},
    }),
}));
vi.mock("@/components/runtime/RelayPanel", () => ({ RelayPanel: () => null }));
vi.mock("wagmi", async (importOriginal) => {
    const actual = await importOriginal<typeof import("wagmi")>();
    // The order's path is read from its signature on the page's chain; a
    // relay is read only for an order signed for the batch path.
    return {
        ...actual, useAccount: () => ({ address: wallet.address }), useChainId: () => 31337, usePublicClient: () => wallet.client,
        ...(await import("../support/chainTimeMock")).chainTimeMock(() => wallet.block),
    };
});
// The path the payload's signature names is read by `usePayloadPath`
// (pinned in relayTransport.test.ts); here the order is a direct-path one.
vi.mock("@/lib/checkout/pathChoice", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/pathChoice")>()),
    usePayloadPath: () => wallet.path,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: "0x1111111111111111111111111111111111111111", batchVerifier: "0x3333333333333333333333333333333333333333" }, batchVerifier: () => "0x3333333333333333333333333333333333333333" }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(6));
vi.mock("@/lib/core/useTokenApproval", async () => (await import("../support/tokenApprovalMock")).tokenApprovalMock(
    (args) => { approval.args.push(args); },
    (args) => ({
        needsApproval: () => !approval.covered,
        approve: (amount: bigint) => approval.approve(amount),
        // The approval call as the hook sends it: the order's token, to the spender handed in.
        approveCall: (amount: bigint) => ({
            address: args.tokenAddress,
            abi: [],
            functionName: "approve",
            args: [args.spender, amount],
            account: args.owner,
        }),
    }),
));

import { YourTurnCard } from "@/app/(app)/orders/_components/OrdersList";
import { markedOrder } from "../support/signedOrder";
import { tokenFigure } from "@/lib/shared/utils";

const PAYMENT = 25_000_000n;
const CUMULATIVE = 40_000_000n; // a sub-order: the seller bond is 2 × cumulative, the buyer bond 2 × payment

const PAYLOAD = {
    ...markedOrder({ processId: `0x${"11".repeat(32)}`, buyer: BUYER, seller: SELLER }, { payment: PAYMENT, runningTotal: CUMULATIVE }),
    agreement: { clauses: [] },
} as unknown as CommitmentPayload;

function renderCard(onAccept = vi.fn(), payload: CommitmentPayload = PAYLOAD) {
    render(<YourTurnCard act="accept" payload={payload} onAct={onAccept} onDismiss={() => {}} isActing={false} listings={[]} />);
    return onAccept;
}

/**
 * Runs the step a card handed to the flow, and expects it to approve the
 * seller bond, 2 × cumulative value. The allowance is the seller's own, on
 * the order's token, to the contract of the path the order was signed for:
 * the Core here.
 */
function expectSellerBondApprovedToCore(beforeBroadcast: () => Promise<void>) {
    void beforeBroadcast();
    const { sellerBond } = calculateBonds(CUMULATIVE, PAYMENT);
    expect(approval.approve).toHaveBeenCalledWith(sellerBond);
    expect(approval.args.at(-1)).toEqual({
        tokenAddress: "0x00000000000000000000000000000000000000c1",
        owner: SELLER,
        spender: "0x1111111111111111111111111111111111111111",
    });
}

/** The card `renderIt` draws hands its flow one step when `button` is pressed, and approves nothing itself. */
function expectFlowOpenedWithNoApproval(renderIt: () => ReturnType<typeof vi.fn>, button: string) {
    const opened = renderIt();
    fireEvent.click(screen.getByTestId(button));
    expect(approval.approve).not.toHaveBeenCalled();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(typeof opened.mock.calls[0][0]).toBe("function");
}

/** With an allowance that covers the bond, the step the card hands its flow resolves and sends no approval. */
async function expectNoApprovalOfACoveredBond(renderIt: () => ReturnType<typeof vi.fn>, button: string) {
    approval.covered = true;
    const opened = renderIt();
    fireEvent.click(screen.getByTestId(button));
    const beforeBroadcast = opened.mock.calls[0][0] as () => Promise<void>;
    await expect(beforeBroadcast()).resolves.toBeUndefined();
    expect(approval.approve).not.toHaveBeenCalled();
}

describe("YourTurnCard — no act while the order's path is read", () => {
    afterEach(() => { wallet.path = { status: "present", value: "direct" }; });

    it("the accept is held until the path is known, and then opens", () => {
        wallet.address = SELLER;
        wallet.path = { status: "pending" };
        const onAccept = renderCard();
        expect((screen.getByTestId("btn-accept-order") as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId("btn-accept-order"));
        expect(onAccept).not.toHaveBeenCalled();
    });
});

describe("YourTurnCard accept — the seller's bond is approved after the terms confirm", () => {
    beforeEach(() => {
        wallet.address = SELLER;
        approval.covered = false;
        approval.approve = vi.fn();
    });

    it("clicking Accept opens the accept flow and approves nothing", () => {
        expectFlowOpenedWithNoApproval(renderCard, "btn-accept-order");
    });

    it("the step handed to the flow approves the seller bond, 2 × cumulative value, exactly the bond shown", () => {
        const onAccept = renderCard();
        expect(screen.getByText("Your seller bond:")).toBeTruthy();
        fireEvent.click(screen.getByTestId("btn-accept-order"));
        expectSellerBondApprovedToCore(onAccept.mock.calls[0][0] as () => Promise<void>);
    });

    it("an allowance that already covers the bond sends no approval, and the step resolves", async () => {
        await expectNoApprovalOfACoveredBond(renderCard, "btn-accept-order");
    });
});

describe("YourTurnCard accept on the batch path: the bond goes to the verifier and the order to the relay in use", () => {
    const RELAY = { url: "https://relay.example", client: "stub" };
    afterEach(() => { wallet.path = { status: "present", value: "direct" }; wallet.relay = null; });
    beforeEach(() => {
        wallet.address = SELLER;
        wallet.path = { status: "present", value: "batch" };
        approval.covered = false;
        approval.approve = vi.fn();
    });

    it("hands the flow the relay in use, and approves the seller bond to the batch verifier", () => {
        wallet.relay = RELAY;
        const onAccept = renderCard();
        fireEvent.click(screen.getByTestId("btn-accept-order"));
        expect(onAccept.mock.calls[0][1]).toBe(RELAY);
        const beforeBroadcast = onAccept.mock.calls[0][0] as () => Promise<void>;
        void beforeBroadcast();
        expect(approval.approve).toHaveBeenCalledWith(calculateBonds(CUMULATIVE, PAYMENT).sellerBond);
        expect(approval.args.at(-1)).toEqual({
            tokenAddress: "0x00000000000000000000000000000000000000c1",
            owner: SELLER,
            spender: "0x3333333333333333333333333333333333333333",
        });
    });

    it("holds the accept while no relay passes its check", () => {
        wallet.relay = null;
        const onAccept = renderCard();
        expect((screen.getByTestId("btn-accept-order") as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByTestId("btn-accept-order"));
        expect(onAccept).not.toHaveBeenCalled();
    });
});

describe("YourTurnCard — the flow's check runs only when an approval is about to be sent", () => {
    beforeEach(() => {
        wallet.address = SELLER;
        approval.covered = false;
        approval.approve = vi.fn();
    });

    const step = () => {
        const onAccept = renderCard();
        fireEvent.click(screen.getByTestId("btn-accept-order"));
        return onAccept.mock.calls[0][0] as (beforeApproval: () => Promise<void>) => Promise<void>;
    };

    it("sends no approval when the check refuses", async () => {
        await expect(step()(async () => { throw new Error("refused"); })).rejects.toThrow("refused");
        expect(approval.approve).not.toHaveBeenCalled();
    });

    it("asks nothing when the allowance already covers the bond", async () => {
        approval.covered = true;
        const check = vi.fn(async () => { throw new Error("refused"); });
        await expect(step()(check)).resolves.toBeUndefined();
        expect(check).not.toHaveBeenCalled();
    });
});

describe("YourTurnCard accept as the buyer — a seller-initiated order pulls the buyer's own bond", () => {
    // The seller originated and signed; the buyer counter-signs. The Core
    // pulls 2 × payment from the buyer, never 2 × cumulative value.
    const SELLER_INITIATED = { ...PAYLOAD, buyerSig: undefined, sellerSig: "0x123456" } as unknown as CommitmentPayload;
    beforeEach(() => {
        wallet.address = BUYER;
        approval.covered = false;
        approval.approve = vi.fn();
    });

    it("names the bond as the buyer's and approves exactly 2 × payment, the bond shown", () => {
        const onAccept = renderCard(vi.fn(), SELLER_INITIATED);
        expect(screen.getByText("Your buyer bond:")).toBeTruthy();
        expect(screen.queryByText("Your seller bond:")).toBeNull();
        fireEvent.click(screen.getByTestId("btn-accept-order"));
        const beforeBroadcast = onAccept.mock.calls[0][0] as () => Promise<void>;
        void beforeBroadcast();
        const { buyerBond, sellerBond } = calculateBonds(CUMULATIVE, PAYMENT);
        expect(buyerBond).not.toBe(sellerBond);
        expect(approval.approve).toHaveBeenCalledWith(buyerBond);
        // The buyer's own allowance, on the order's token, to the Core.
        expect(approval.args.at(-1)).toEqual({
            tokenAddress: "0x00000000000000000000000000000000000000c1",
            owner: BUYER,
            spender: "0x1111111111111111111111111111111111111111",
        });
    });
});

describe("YourTurnCard — the bond figure on the card is the SDK's calculateBonds", () => {
    const SELLER_INITIATED = { ...PAYLOAD, buyerSig: undefined, sellerSig: "0x123456" } as unknown as CommitmentPayload;
    it.each([
        ["the seller", SELLER, PAYLOAD, "Your seller bond:", "sellerBond"],
        ["the buyer", BUYER, SELLER_INITIATED, "Your buyer bond:", "buyerBond"],
    ] as const)("%s of a sub-order reads its own bond, over the running total and the payment", (_who, address, payload, label, bond) => {
        wallet.address = address;
        renderCard(vi.fn(), payload);
        const bonds = calculateBonds(CUMULATIVE, PAYMENT);
        const line = screen.getByText(label).parentElement!.textContent ?? "";
        expect(line).toContain(`${label} ${tokenFigure(bonds[bond], 6)}`);
    });
});

describe("YourTurnCard — a wallet that is neither party has no bond", () => {
    it.each([
        ["a third wallet", "0x00000000000000000000000000000000000000c9"],
        ["no wallet", undefined],
    ] as const)("%s reads no bond: not the seller's, not zero, and nothing is approved", (_who, address) => {
        wallet.address = address as typeof wallet.address;
        approval.covered = false;
        approval.approve = vi.fn();
        const onAccept = renderCard();
        expect(screen.getByTestId("orders-no-own-bond")).toBeTruthy();
        expect(screen.queryByText("Your seller bond:")).toBeNull();
        expect(screen.queryByText("Your buyer bond:")).toBeNull();
        // No allowance is read for a wallet that locks nothing.
        expect((approval.args.at(-1) as { owner?: string }).owner).toBeUndefined();
        fireEvent.click(screen.getByTestId("btn-accept-order"));
        void (onAccept.mock.calls[0][0] as () => Promise<void>)();
        expect(approval.approve).not.toHaveBeenCalled();
    });
});

describe("YourTurnCard submit — the seller's bond is approved after the commit confirm", () => {
    const SIGNED = { ...PAYLOAD, sellerSig: "0x123456" } as unknown as CommitmentPayload;
    function renderReady(onSubmit = vi.fn()) {
        render(<YourTurnCard act="submit" payload={SIGNED} onAct={onSubmit} onDismiss={() => {}} isActing={false} listings={[]} />);
        return onSubmit;
    }
    beforeEach(() => {
        wallet.address = SELLER;
        approval.covered = false;
        approval.approve = vi.fn();
    });

    it("clicking Submit opens the commit flow and approves nothing", () => {
        expectFlowOpenedWithNoApproval(renderReady, "btn-submit-ready-order");
    });

    it("the step handed to the flow approves the seller bond, 2 × cumulative value, exactly the bond shown", () => {
        const onSubmit = renderReady();
        fireEvent.click(screen.getByTestId("btn-submit-ready-order"));
        expectSellerBondApprovedToCore(onSubmit.mock.calls[0][0] as () => Promise<void>);
    });

    it("an allowance that already covers the bond sends no approval, and the step resolves", async () => {
        await expectNoApprovalOfACoveredBond(renderReady, "btn-submit-ready-order");
    });
});

// The Core refuses a commitment whose deadline is before the block that
// carries it, and the bond approval runs before the broadcast: an act offered
// past the deadline would have the party pay for an approval no commit can use.
describe("YourTurnCard — no act past the commitment's deadline, by the chain's time", () => {
    const SIGNED = { ...PAYLOAD, sellerSig: "0x123456" } as unknown as CommitmentPayload;
    const DEADLINE = PAYLOAD.commitment.commitDeadline;
    beforeEach(() => { wallet.address = SELLER; });
    afterEach(() => { wallet.block = { timestamp: 1_000_000_000n }; });

    it.each([
        ["submit", SIGNED, "btn-submit-ready-order", "btn-dismiss-ready-order"],
        ["accept", PAYLOAD, "btn-accept-order", "btn-dismiss-order"],
    ] as const)("the %s is offered at the deadline's own second, and not one second past it; Dismiss stays", (act, payload, actId, dismissId) => {
        wallet.block = { timestamp: DEADLINE };
        const first = render(<YourTurnCard act={act} payload={payload} onAct={vi.fn()} onDismiss={() => {}} isActing={false} listings={[]} />);
        expect(screen.getByTestId(actId)).toBeTruthy();
        expect(screen.queryByTestId("orders-act-expired")).toBeNull();
        first.unmount();

        wallet.block = { timestamp: DEADLINE + 1n };
        render(<YourTurnCard act={act} payload={payload} onAct={vi.fn()} onDismiss={() => {}} isActing={false} listings={[]} />);
        expect(screen.queryByTestId(actId)).toBeNull();
        expect(screen.getByTestId("orders-act-expired").textContent).toBe("Its deadline has passed on the chain, so this order can no longer be sent.");
        expect(screen.getByTestId(dismissId)).toBeTruthy();
    });

    it("the submit is not offered while the chain's time cannot be read, and the card says so", () => {
        wallet.block = null;
        render(<YourTurnCard act="submit" payload={SIGNED} onAct={vi.fn()} onDismiss={() => {}} isActing={false} listings={[]} />);
        expect(screen.queryByTestId("btn-submit-ready-order")).toBeNull();
        expect(screen.getByTestId("orders-act-time-unread")).toBeTruthy();
    });

    it("past the deadline no gas cost is read: no approval is priced for a commit the Core refuses", async () => {
        wallet.block = { timestamp: DEADLINE + 1n };
        wallet.estimated = [];
        wallet.client = { estimateContractGas: (c: { functionName: string; address: string; args: unknown[] }) => { wallet.estimated.push(c); return Promise.resolve(50_000n); }, getGasPrice: () => Promise.resolve(1n) };
        approval.covered = false;
        render(<YourTurnCard act="submit" payload={SIGNED} onAct={vi.fn()} onDismiss={() => {}} isActing={false} listings={[]} />);
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.queryByTestId("orders-gas-cost")).toBeNull();
        expect(wallet.estimated).toEqual([]);
        wallet.client = undefined;
    });
});

describe("YourTurnCard — the gas cost of the next transaction the act sends", () => {
    const SIGNED = { ...PAYLOAD, sellerSig: "0x123456" } as unknown as CommitmentPayload;
    beforeEach(() => {
        wallet.address = SELLER;
        wallet.estimated = [];
        wallet.client = gasPricedClient({
            chain: undefined,
            gas: 50_000n,
            gasPrice: 2_000_000_000n,
            estimated: (config: { functionName: string; address: string; args: unknown[] }) => { wallet.estimated.push(config); },
        });
    });
    afterEach(() => {
        wallet.client = undefined;
        wallet.path = { status: "present", value: "direct" };
        wallet.relay = null;
    });

    it("prices the bond approval while the allowance falls short of the bond", async () => {
        approval.covered = false;
        renderCard();
        expect(await screen.findByTestId("orders-gas-cost-figure")).toBeTruthy();
        const { sellerBond } = calculateBonds(CUMULATIVE, PAYMENT);
        expect(wallet.estimated.at(-1)).toMatchObject({ functionName: "approve", args: ["0x1111111111111111111111111111111111111111", sellerBond] });
    });

    it("prices the direct-path broadcast of a fully signed order once the allowance covers the bond", async () => {
        approval.covered = true;
        render(<YourTurnCard act="submit" payload={SIGNED} onAct={vi.fn()} onDismiss={() => {}} isActing={false} listings={[]} />);
        expect(await screen.findByTestId("orders-gas-cost-figure")).toBeTruthy();
        expect(wallet.estimated.at(-1)).toMatchObject({ functionName: "commit", address: "0x1111111111111111111111111111111111111111" });
    });

    it("shows nothing for an accept whose bond is already allowed: its broadcast waits on a signature", async () => {
        approval.covered = true;
        renderCard();
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.queryByTestId("orders-gas-cost")).toBeNull();
        expect(screen.queryByTestId("orders-gas-cost-reading")).toBeNull();
        expect(wallet.estimated).toEqual([]);
    });

    // The accept's commit exists only once this wallet has signed; while the
    // flow sends it, the card shows that call's gas cost.
    const SENDING = { address: "0x1111111111111111111111111111111111111111", abi: [], functionName: "commit", args: ["0xc0", "0xabcdef", "0x5e11"], account: SELLER } as const;
    const accepting = (sendingCall: typeof SENDING | null) =>
        render(<YourTurnCard act="accept" payload={PAYLOAD} onAct={vi.fn()} onDismiss={() => {}} isActing sendingCall={sendingCall} listings={[]} />);

    it("while the accept sends its commit, prices exactly that call", async () => {
        approval.covered = true;
        accepting(SENDING);
        expect((await screen.findByTestId("orders-accept-broadcast-gas-cost-figure")).textContent).toBe("0.0001");
        expect(wallet.estimated).toEqual([expect.objectContaining({ functionName: "commit", args: SENDING.args, account: SELLER })]);
    });

    it("while the accept sends its commit, shows nothing when the estimate fails", async () => {
        approval.covered = true;
        wallet.client = gasPricedClient({ chain: undefined, gas: () => Promise.reject(new Error("execution reverted")), gasPrice: 2_000_000_000n });
        accepting(SENDING);
        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.queryByTestId("orders-accept-broadcast-gas-cost")).toBeNull();
        expect(screen.queryByTestId("orders-accept-broadcast-gas-cost-reading")).toBeNull();
    });

    it("while the accept signs, before any commit exists, shows nothing and reads nothing", async () => {
        approval.covered = true;
        accepting(null);
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.queryByTestId("orders-accept-broadcast-gas-cost")).toBeNull();
        expect(wallet.estimated).toEqual([]);
    });

    it("shows nothing for a batch-path commit, which goes to the relay", async () => {
        approval.covered = true;
        wallet.path = { status: "present", value: "batch" };
        wallet.relay = { url: "https://relay.example", client: "stub" };
        render(<YourTurnCard act="submit" payload={SIGNED} onAct={vi.fn()} onDismiss={() => {}} isActing={false} listings={[]} />);
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.queryByTestId("orders-gas-cost")).toBeNull();
        expect(wallet.estimated).toEqual([]);
    });
});
