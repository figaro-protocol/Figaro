/**
 * A ceremony on the links-only floor (`createNullChannel`): no push channel
 * is open for the wallet, so nothing can be sent. Every send of the floor
 * refuses, as the commitment send does, so no caller believes content was
 * delivered: the real ceremony core rejects and takes back the keypair it
 * made (a stored keypair marks a request already sent), and the real panel
 * shows the refusal and never claims to be waiting on the counterparty.
 *
 * Stood in: the transport factory, which hands the floor itself, and the
 * attestation write, which records any anchor a panel would file.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const SELLER_ACCOUNT = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const BUYER_ACCOUNT = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const SELLER = SELLER_ACCOUNT.address;
const BUYER = BUYER_ACCOUNT.address;
const ORDER = `0x${"cf".repeat(32)}` as Hex;

const net = vi.hoisted(() => ({ filed: [] as unknown[] }));

vi.mock("wagmi", () => {
    const publicClient = {};
    const walletClient = {
        signMessage: ({ message }: { message: string }) => SELLER_ACCOUNT.signMessage({ message }),
        signTypedData: (typed: Parameters<typeof SELLER_ACCOUNT.signTypedData>[0]) => SELLER_ACCOUNT.signTypedData(typed),
    };
    return {
        useAccount: () => ({ address: SELLER }),
        useWalletClient: () => ({ data: walletClient }),
        useChainId: () => 31337,
        usePublicClient: () => publicClient,
    };
});
// The order's contract: the domain every ceremony message is signed under.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x1111111111111111111111111111111111111111" }));
vi.mock("@/lib/data/handoff/channel", async () => {
    const { createNullChannel } = await import("@/lib/data/handoff/nullChannel");
    return { getHandoffChannel: async () => createNullChannel() };
});
vi.mock("@/lib/core/attestationIndexer", () => ({ getAttestationsByOrder: async () => [] }));
vi.mock("@/lib/core/useAttestationCoordinatorActions", () => ({
    useAttestationCoordinatorActions: () => ({
        submitAttestation: async (role: string, a: unknown) => { net.filed.push({ role, a }); },
    }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true, errors: [] }) }));

import { AddressDetailPanel } from "@/components/runtime/AddressDetailPanel";
import { createNullChannel, NO_PUSH_CHANNEL_LINE, NoPushChannelError } from "@/lib/data/handoff/nullChannel";
import { requestCeremonyKey, sendCeremonyBlob } from "@/lib/data/handoff/ceremony";
import { getOrCreateOrderEcdhKeypair, getOrderEcdhKeypair } from "@/lib/data/handoff/ecdh";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { channelSigner } from "../support/recordingChannel";

const signAuth = channelSigner(SELLER_ACCOUNT);

let addressKey: string;
beforeAll(async () => {
    await primeClauseSpecs(["figaro-geolocation"]);
    addressKey = keyOf("figaro-geolocation");
});

beforeEach(() => {
    cleanup();
    window.sessionStorage.clear();
    net.filed = [];
});

describe("the ceremony core on the links-only floor", () => {
    it("a request refuses with NoPushChannelError and leaves no keypair behind", async () => {
        const sent = requestCeremonyKey(createNullChannel(), {
            myAddress: SELLER, recipientAddress: BUYER, ceremonyId: ORDER, signAuth,
        });
        await expect(sent).rejects.toBeInstanceOf(NoPushChannelError);
        expect(getOrderEcdhKeypair(SELLER, ORDER)).toBeNull();
    });

    it("an answer refuses, so no blob is handed back to anchor, and no keypair is left behind", async () => {
        const peer = getOrCreateOrderEcdhKeypair(BUYER, `${ORDER}#peer`);
        const sent = sendCeremonyBlob(createNullChannel(), {
            myAddress: SELLER, recipientAddress: BUYER, ceremonyId: ORDER,
            recipientPubKeyHex: peer.publicKeyHex, plain: "door 12", signAuth,
        });
        await expect(sent).rejects.toThrow(NO_PUSH_CHANNEL_LINE);
        expect(getOrderEcdhKeypair(SELLER, ORDER)).toBeNull();
    });

    it("a keypair already sent in an earlier request is kept when a later send refuses", async () => {
        const kept = getOrCreateOrderEcdhKeypair(SELLER, ORDER);
        await expect(requestCeremonyKey(createNullChannel(), {
            myAddress: SELLER, recipientAddress: BUYER, ceremonyId: ORDER, signAuth,
        })).rejects.toBeInstanceOf(NoPushChannelError);
        expect(getOrderEcdhKeypair(SELLER, ORDER)?.publicKeyHex).toBe(kept.publicKeyHex);
    });
});

describe("the address panel on the links-only floor", () => {
    it("the request shows the refusal and never claims to wait on the counterparty", async () => {
        render(<AddressDetailPanel processId="0xab" orderHash={ORDER} clauseKey={addressKey} buyer={BUYER} seller={SELLER} />);
        const button = await screen.findByTestId("interaction-address-request");
        await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
        await act(async () => { fireEvent.click(button); });
        const error = await screen.findByTestId("interaction-address-error");
        expect(error.textContent).toBe(NO_PUSH_CHANNEL_LINE);
        expect(screen.getByTestId("interaction-address-request").textContent).not.toMatch(/waiting for the buyer/i);
        expect(getOrderEcdhKeypair(SELLER, ORDER)).toBeNull();
        expect(net.filed).toHaveLength(0);
    });
});
