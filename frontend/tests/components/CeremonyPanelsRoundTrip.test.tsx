/**
 * The content delivery and address panels over the real `useCeremonyPanel`,
 * from one party's request to the other party's verified copy.
 *
 * Nothing between a panel and the channel is stood in: the real hook opens
 * the channel, signs each message with the connected wallet's key, seals to
 * the counterparty's key, hands the anchor to the attestation write, and on
 * the receiving side unseals and reads the order's attestations for the
 * anchor the panel expects. The stand-ins are the channel's transport (the
 * mock channel), the attestation write, which records what the coordinator
 * would log (the caller as attester, the hash of the content as reference),
 * and the read of the order's attestations, which returns those records.
 *
 * The two browsers are one jsdom; the two wallets hold two keys.
 *
 * On an order of the batch path each panel offers no send once the
 * counterparty's key is known, and shows the line that says why: the send
 * files its anchor through the attestation coordinator, which does not know
 * a batched order. Mutation caught: dropping `path !== "batch"` from either
 * panel's send condition shows the send control.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import { BUYER_ACCOUNT, SELLER_ACCOUNT, ceremony, connect, request, resetCeremony, sellerAsksBuyerSends } from "../support/ceremonyPanels";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { keccak256, type Hex } from "viem";

const THIRD_ACCOUNT = MEMBER_ACCOUNTS[3];
const SELLER = SELLER_ACCOUNT.address;
const BUYER = BUYER_ACCOUNT.address;

// The order's contract: the domain every ceremony message is signed under.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        core: "0x1111111111111111111111111111111111111111",
        batchVerifier: () => "0x2222222222222222222222222222222222222222",
    }));
vi.mock("@/lib/data/handoff/channel", async () => {
    const { createMockChannel } = await import("@/lib/data/handoff/mockChannel");
    return { getHandoffChannel: async (address: string) => createMockChannel(address) };
});

import { ContentDeliveryPanel } from "@/components/runtime/ContentDeliveryPanel";
import { AddressDetailPanel } from "@/components/runtime/AddressDetailPanel";
import { contentDigestOf } from "@/lib/data/handoff/contentDelivery";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { MEMBER_ACCOUNTS } from "../support/signedSealingKey";
import { RETIRED_VERIFIER } from "../support/parties";

let contentKey: string;
let addressKey: string;

beforeAll(async () => {
    await primeClauseSpecs(["figaro-content-handoff", "figaro-geolocation"]);
    contentKey = keyOf("figaro-content-handoff");
    addressKey = keyOf("figaro-geolocation");
});

let orderSeq = 0;
/** A fresh order per test, so no message of another test is replayed. */
function freshOrder(): Hex {
    orderSeq += 1;
    return `0x${(0xce00 + orderSeq).toString(16).padStart(64, "0")}` as Hex;
}

beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.__FIGARO_COORDINATION_MOCK__ = undefined;
    resetCeremony();
});

describe("the address panel over the real ceremony", () => {
    const panel = (order: Hex) => <AddressDetailPanel processId="0xab" orderHash={order} clauseKey={addressKey} buyer={BUYER} seller={SELLER} />;

    it("useCeremonyPanel signs each message: the seller asks, the buyer sends, and the seller reads the buyer's detail against the buyer's anchor", async () => {
        const order = freshOrder();
        await sellerAsksBuyerSends(() => panel(order));

        // The buyer filed one anchor: as buyer, on this order, under the panel's clause, at stage 0.
        expect(ceremony.filed).toHaveLength(1);
        const filed = ceremony.filed[0];
        expect({ role: filed.role, orderHash: filed.orderHash, clauseId: filed.clauseId, stage: filed.stage })
            .toEqual({ role: "buyer", orderHash: order, clauseId: addressKey, stage: 0 });
        // Only a hash went to the chain: the content names neither the addressee nor the street.
        expect(filed.content).toMatch(/^0x[0-9a-f]{64}$/);

        connect(SELLER_ACCOUNT);
        render(panel(order));
        const detail = await screen.findByTestId("interaction-address-detail", undefined, { timeout: 5000 });
        expect(detail.textContent).toContain("Ada Door");
        expect(detail.textContent).toContain("12 Canal Street");
        await screen.findByTestId("interaction-address-verified", undefined, { timeout: 5000 });
    });

    it("the same reference filed by another wallet is no anchor: the seller reads the detail with no verdict of a match", async () => {
        const order = freshOrder();
        ceremony.attesterOverride = THIRD_ACCOUNT.address;
        await sellerAsksBuyerSends(() => panel(order));

        connect(SELLER_ACCOUNT);
        render(panel(order));
        await screen.findByTestId("interaction-address-detail", undefined, { timeout: 5000 });
        await screen.findByTestId("interaction-address-unanchored", undefined, { timeout: 5000 });
        expect(screen.queryByTestId("interaction-address-verified")).toBeNull();
    });

    it("a wallet that is no party to the order sees no panel", () => {
        connect(THIRD_ACCOUNT);
        const { container } = render(panel(freshOrder()));
        expect(container.innerHTML).toBe("");
    });
});

describe("the content delivery panel over the real ceremony", () => {
    const panel = (order: Hex) => <ContentDeliveryPanel processId="0xab" orderHash={order} clauseKey={contentKey} buyer={BUYER} seller={SELLER} />;
    const BYTES = new TextEncoder().encode("the deliverable's bytes");

    it("the buyer asks, the seller delivers a file, and the buyer's rehash matches the seller's anchor", async () => {
        const order = freshOrder();
        connect(BUYER_ACCOUNT);
        render(panel(order));
        await request("interaction-content-request", /waiting for the seller/i);

        connect(SELLER_ACCOUNT);
        render(panel(order));
        const input = await screen.findByTestId("interaction-content-file", undefined, { timeout: 5000 });
        const file = new File([BYTES], "report.txt", { type: "text/plain" });
        await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
        await screen.findByTestId("interaction-content-sent", undefined, { timeout: 5000 });
        cleanup();

        // The seller filed one anchor: as seller, under the panel's clause, at the stage its spec marks.
        expect(ceremony.filed).toHaveLength(1);
        const filed = ceremony.filed[0];
        expect({ role: filed.role, orderHash: filed.orderHash, clauseId: filed.clauseId, stage: filed.stage })
            .toEqual({ role: "seller", orderHash: order, clauseId: contentKey, stage: contentDigestOf(getClauseSpec(contentKey)!)!.stage });

        connect(BUYER_ACCOUNT);
        render(panel(order));
        const received = await screen.findByTestId("interaction-content-received", undefined, { timeout: 5000 });
        expect(received.textContent).toContain("report.txt");
        expect(received.textContent).toContain(`${BYTES.length} bytes`);
        expect(screen.getByTestId("interaction-content-hash").textContent).toBe(keccak256(BYTES));
        await screen.findByTestId("interaction-content-verified", undefined, { timeout: 5000 });
    });
});

describe("the two panels on an order of the batch path", () => {
    it("the seller asks, and the buyer's address panel offers no send and states why", async () => {
        const order = freshOrder();
        const panel = <AddressDetailPanel processId="0xab" orderHash={order} clauseKey={addressKey} buyer={BUYER} seller={SELLER} path="batch" />;
        connect(SELLER_ACCOUNT);
        render(panel);
        await request("interaction-address-request", /waiting for the buyer/i);

        connect(BUYER_ACCOUNT);
        render(panel);
        await screen.findByTestId("interaction-address-batch-path");
        // The waiting line goes once the seller's key is known: the point where the direct path offers the send.
        await waitFor(() => expect(screen.queryByTestId("interaction-address-waiting")).toBeNull(), { timeout: 5000 });
        expect(screen.queryByTestId("interaction-address-send")).toBeNull();
        expect(screen.queryByTestId("interaction-address-name")).toBeNull();
        expect(screen.getByTestId("interaction-address-batch-path").textContent).toMatch(/batch path.*no send is offered/i);
        expect(ceremony.filed).toHaveLength(0);
    });

    it("an order a replaced verifier holds: the two parties' messages are signed and read under that verifier", async () => {
        const order = freshOrder();
        const held = { processId: "0xab", orderHash: order, clauseKey: addressKey, buyer: BUYER, seller: SELLER, path: "batch" as const };
        connect(SELLER_ACCOUNT);
        render(<AddressDetailPanel {...held} contract={RETIRED_VERIFIER} />);
        await request("interaction-address-request", /waiting for the buyer/i);

        // Read under the live verifier's domain, the seller's request verifies under no key: the buyer still waits.
        connect(BUYER_ACCOUNT);
        const live = render(<AddressDetailPanel {...held} />);
        await screen.findByTestId("interaction-address-batch-path");
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(screen.queryByTestId("interaction-address-waiting")).not.toBeNull();
        live.unmount();

        // Read under the verifier that holds the order, it is the seller's.
        render(<AddressDetailPanel {...held} contract={RETIRED_VERIFIER} />);
        await waitFor(() => expect(screen.queryByTestId("interaction-address-waiting")).toBeNull(), { timeout: 5000 });
    });

    it("the buyer asks, and the seller's content panel offers no file to deliver and states why", async () => {
        const order = freshOrder();
        const panel = <ContentDeliveryPanel processId="0xab" orderHash={order} clauseKey={contentKey} buyer={BUYER} seller={SELLER} path="batch" />;
        connect(BUYER_ACCOUNT);
        render(panel);
        await request("interaction-content-request", /waiting for the seller/i);

        connect(SELLER_ACCOUNT);
        render(panel);
        await screen.findByTestId("interaction-content-batch-path");
        await waitFor(() => expect(screen.queryByTestId("interaction-content-waiting")).toBeNull(), { timeout: 5000 });
        expect(screen.queryByTestId("interaction-content-file")).toBeNull();
        expect(screen.getByTestId("interaction-content-batch-path").textContent).toMatch(/batch path.*no send is offered/i);
        expect(ceremony.filed).toHaveLength(0);
    });

    it("on the direct path neither panel shows the batch path's line", () => {
        connect(BUYER_ACCOUNT);
        render(<AddressDetailPanel processId="0xab" orderHash={freshOrder()} clauseKey={addressKey} buyer={BUYER} seller={SELLER} path="direct" />);
        render(<ContentDeliveryPanel processId="0xab" orderHash={freshOrder()} clauseKey={contentKey} buyer={BUYER} seller={SELLER} path="direct" />);
        expect(screen.queryByTestId("interaction-address-batch-path")).toBeNull();
        expect(screen.queryByTestId("interaction-content-batch-path")).toBeNull();
    });
});
