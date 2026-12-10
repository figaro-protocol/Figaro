/**
 * A transport registered by role name carries a ceremony, with no change to
 * the code that chooses (`registerHandoffTransport`,
 * `frontend/lib/data/handoff/channel.ts`).
 *
 * The test registers a mailbox transport shaped unlike the site's own: it
 * keeps one mailbox per wallet, stores each message as an opaque string, and
 * serves only the pair of this order's two parties. The site's transports
 * serve neither party: no e2e session runs, and the buyer has no wallet
 * inbox. The address panel then runs the whole ceremony (the seller asks, the
 * buyer sends, the seller reads the detail against the buyer's anchor), and
 * every message crosses the mailbox, none the site's transports.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { keccak256, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { EcdhPubkeyMessage, EcdhWrappedKeyMessage } from "@figaro-protocol/sdk/handoff";

const SELLER_ACCOUNT = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const BUYER_ACCOUNT = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const SELLER = SELLER_ACCOUNT.address;
const BUYER = BUYER_ACCOUNT.address;

type Row = { orderHash: string; clauseId: string; stage: number; attester: string; contentRef: string; blockNumber: number; universe: "direct" };

const net = vi.hoisted(() => ({
    connected: undefined as undefined | {
        address: string;
        signMessage: (a: { message: string }) => Promise<string>;
        signTypedData: (typed: unknown) => Promise<string>;
    },
    chain: [] as unknown[],
    hash: (_content: string): string => "",
    /** The wallets the site's inbox probe finds an inbox for. */
    inboxes: new Set<string>(),
    /** Every open of one of the site's transports. */
    siteOpens: [] as string[],
}));

vi.mock("wagmi", () => ({
    useAccount: () => ({ address: net.connected?.address }),
    useWalletClient: () => ({ data: net.connected ? { signMessage: net.connected.signMessage, signTypedData: net.connected.signTypedData } : undefined }),
    useChainId: () => 31337,
    usePublicClient: () => ({}),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x1111111111111111111111111111111111111111" }));
// No e2e session: the site's message bus serves no one.
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false, isE2EDevnetSession: () => false }));
// The site's inbox: the probe reads `net.inboxes`, and an open is recorded.
vi.mock("@/lib/data/handoff/xmtpChannel", () => ({
    walletHasXmtpInbox: async (address: string) => net.inboxes.has(address.toLowerCase()),
    createXmtpChannel: async (address: string) => {
        net.siteOpens.push(`wallet-inbox:${address}`);
        throw new Error("the site's inbox must not open");
    },
}));
// No member publishes a profile here: the site's inbox reads no declaration
// and falls to its probe.
vi.mock("@/lib/registries/profileFetcher", () => ({ profileReaderForChain: () => async () => null }));
vi.mock("@/lib/data/handoff/mockChannel", () => ({
    createMockChannel: (address: string) => {
        net.siteOpens.push(`e2e-message-bus:${address}`);
        throw new Error("the site's bus must not open");
    },
}));
vi.mock("@/lib/core/attestationIndexer", () => ({
    getAttestationsByOrder: async (_id: number, orderHash: string) =>
        (net.chain as Row[]).filter((row) => row.orderHash.toLowerCase() === orderHash.toLowerCase()),
}));
vi.mock("@/lib/core/useAttestationCoordinatorActions", () => ({
    useAttestationCoordinatorActions: () => ({
        submitAttestation: async (_role: string, a: { orderHash: string; clauseId: string; stage: number; content: string }) => {
            net.chain.push({
                orderHash: a.orderHash, clauseId: a.clauseId, stage: a.stage,
                attester: net.connected!.address, contentRef: net.hash(a.content), blockNumber: 10 + net.chain.length, universe: "direct",
            });
        },
    }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true, errors: [] }) }));

import { AddressDetailPanel } from "@/components/runtime/AddressDetailPanel";
import { registerHandoffTransport, type HandoffTransportPair } from "@/lib/data/handoff/channel";
import type { FigaroHandoffChannel } from "@/lib/data/handoff/sealedOrders";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";

/** One mailbox per wallet: each entry is the message as an opaque string. */
const mailboxes = new Map<string, string[]>();
/** Every message the mailbox transport carried, as it carried it. */
const carried: string[] = [];
const listeners = new Set<(owner: string, raw: string) => void>();

function post(recipient: string, message: unknown) {
    const raw = JSON.stringify(message);
    const owner = recipient.toLowerCase();
    carried.push(raw);
    mailboxes.set(owner, [...(mailboxes.get(owner) ?? []), raw]);
    for (const l of listeners) l(owner, raw);
}

/** The wallet's mailbox, as a channel: it hands each listener what arrived
 *  for its owner, then what arrives later. */
function openMailbox(owner: string): FigaroHandoffChannel {
    const listen = <M,>(type: string, orderId: string, callback: (msg: M, sender: string) => void) => {
        const hand = (raw: string) => {
            const msg = JSON.parse(raw) as { type: string; orderId: string; senderAddress: string };
            if (msg.type === type && msg.orderId === orderId) callback(msg as M, msg.senderAddress);
        };
        for (const raw of mailboxes.get(owner) ?? []) queueMicrotask(() => hand(raw));
        const l = (to: string, raw: string) => { if (to === owner) hand(raw); };
        listeners.add(l);
        return () => { listeners.delete(l); };
    };
    const none = () => () => {};
    return {
        async sendEcdhPubkey({ recipientAddress, ...rest }) { post(recipientAddress, { type: "ECDH_PUBKEY", ...rest }); },
        onEcdhPubkey: (orderId, cb) => listen<EcdhPubkeyMessage>("ECDH_PUBKEY", orderId, cb),
        async sendWrappedKey({ recipientAddress, ...rest }) { post(recipientAddress, { type: "ECDH_WRAPPED_KEY", ...rest }); },
        onWrappedKey: (orderId, cb) => listen<EcdhWrappedKeyMessage>("ECDH_WRAPPED_KEY", orderId, cb),
        onCommitmentPayload: none,
        onAnyCommitmentPayload: none,
        async sendSealedOrder({ recipientAddress, message }) { post(recipientAddress, message); },
        onAnySealedOrder: none,
        destroy() {},
    };
}

/** Serves only the order's two parties, each to the other. */
const servesThePair = ({ address, counterparty }: HandoffTransportPair) => {
    const pair = new Set([SELLER.toLowerCase(), BUYER.toLowerCase()]);
    return !!counterparty && address !== counterparty && pair.has(address) && pair.has(counterparty);
};
registerHandoffTransport("test-mailbox", {
    serves: servesThePair,
    open: async ({ address }) => openMailbox(address),
});

let addressKey: string;
beforeAll(async () => {
    await primeClauseSpecs(["figaro-geolocation"]);
    addressKey = keyOf("figaro-geolocation");
    net.hash = (content) => keccak256(content as Hex);
});

function connect(account: PrivateKeyAccount) {
    net.connected = {
        address: account.address,
        signMessage: ({ message }) => account.signMessage({ message }),
        signTypedData: (typed) => account.signTypedData(typed as Parameters<typeof account.signTypedData>[0]),
    };
}

beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
    net.connected = undefined;
    net.chain = [];
    net.siteOpens = [];
    // The seller has a wallet inbox and the buyer none: the site's inbox
    // serves neither direction of the pair.
    net.inboxes = new Set([SELLER.toLowerCase()]);
});

describe("a ceremony over a transport registered by role name", () => {
    const order = `0x${"ce5e".padStart(64, "0")}` as Hex;
    const panel = () => <AddressDetailPanel processId="0xab" orderHash={order} clauseKey={addressKey} buyer={BUYER} seller={SELLER} />;

    it("every message of the ceremony crosses the registered mailbox, and none the site's transports", async () => {
        connect(SELLER_ACCOUNT);
        render(panel());
        const ask = await screen.findByTestId("interaction-address-request");
        await waitFor(() => expect((ask as HTMLButtonElement).disabled).toBe(false));
        await act(async () => { fireEvent.click(ask); });
        await waitFor(() => expect(screen.getByTestId("interaction-address-request").textContent).toMatch(/waiting for the buyer/i));
        cleanup();

        connect(BUYER_ACCOUNT);
        render(panel());
        const send = await screen.findByTestId("interaction-address-send", undefined, { timeout: 5000 });
        fireEvent.change(screen.getByTestId("interaction-address-name"), { target: { value: "Ada Door" } });
        fireEvent.change(screen.getByTestId("interaction-address-street"), { target: { value: "12 Canal Street" } });
        await act(async () => { fireEvent.click(send); });
        await screen.findByTestId("interaction-address-sent", undefined, { timeout: 5000 });
        cleanup();

        connect(SELLER_ACCOUNT);
        render(panel());
        const detail = await screen.findByTestId("interaction-address-detail", undefined, { timeout: 5000 });
        expect(detail.textContent).toContain("Ada Door");
        await screen.findByTestId("interaction-address-verified", undefined, { timeout: 5000 });

        // The seller's key, the buyer's key and the buyer's wrapped detail,
        // each in the other party's mailbox.
        const kinds = carried.map((raw) => (JSON.parse(raw) as { type: string; senderAddress: string }));
        expect(kinds.map((m) => `${m.type}:${m.senderAddress.toLowerCase()}`).sort()).toEqual([
            `ECDH_PUBKEY:${BUYER.toLowerCase()}`,
            `ECDH_PUBKEY:${SELLER.toLowerCase()}`,
            `ECDH_WRAPPED_KEY:${BUYER.toLowerCase()}`,
        ]);
        // The transport held opaque bytes: no message names the detail.
        for (const raw of carried) {
            expect(raw).not.toContain("Ada Door");
            expect(raw).not.toContain("Canal");
        }
        expect(net.siteOpens).toEqual([]);
    });
});
