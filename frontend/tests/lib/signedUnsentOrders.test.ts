import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import {
    SIGNED_SENT_STORAGE_KEY,
    SIGNED_UNSENT_STORAGE_KEY,
    forgetSentOrder,
    forgetSignedUnsent,
    keepSentOrder,
    rememberSignedUnsent,
    useSentOrders,
    useSignedUnsentOrders,
} from "@/lib/checkout/signedUnsentOrders";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";

/**
 * A buyer's signed order must survive navigation until it is sent — the beta
 * panel's agent-owner and procurement buyer both lost one — and it must not
 * leak across wallets, across chains, or past its relay.
 */

// The order hash needs a core domain; the app reads it from the environment.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));

const BUYER = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const CHAIN = 31337;

const payload = (salt: bigint): CommitmentPayload => ({
    commitment: {
        processId: `0x${"00".repeat(32)}`,
        buyer: BUYER,
        seller: "0x1111111111111111111111111111111111111111",
        token: `0x${"44".repeat(20)}`,
        payment: 3n,
        runningTotal: 3n,
        checkoutHash: `0x${"ab".repeat(32)}`,
        salt,
        commitDeadline: 4_000_000_000n,
    },
    // An agreement as the checkout carries it, and a signature of 65 bytes.
    agreement: { version: "a1", buyer: BUYER, seller: "0x1111111111111111111111111111111111111111", clauses: [] },
    buyerSig: `0x${"5a".repeat(65)}`,
} as unknown as CommitmentPayload);

/** What the orders surface reads: the hook's current value. */
const readSignedUnsent = ({ address, chainId }: { address: string; chainId: number }) =>
    renderHook(() => useSignedUnsentOrders(address, chainId)).result.current;

const readSent = ({ address, chainId }: { address: string; chainId: number }) =>
    renderHook(() => useSentOrders(address, chainId)).result.current;

beforeEach(() => {
    sessionStorage.removeItem(SIGNED_UNSENT_STORAGE_KEY);
    sessionStorage.removeItem(SIGNED_SENT_STORAGE_KEY);
});

describe("signedUnsentOrders", () => {
    it("remembers a signed payload and lists it back, bigints intact", () => {
        const orderId = rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        const listed = readSignedUnsent({ address: BUYER, chainId: CHAIN });
        expect(listed.map((o) => o.orderId)).toEqual([orderId]);
        expect(listed[0]!.payload.commitment.payment).toBe(3n);
        expect(listed[0]!.payload.buyerSig).toBe(`0x${"5a".repeat(65)}`);
    });

    it("keeps one entry per order, however often it is remembered", () => {
        rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(2n) });
        expect(readSignedUnsent({ address: BUYER, chainId: CHAIN })).toHaveLength(2);
    });

    it("scopes by wallet and by chain", () => {
        rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        expect(readSignedUnsent({ address: OTHER, chainId: CHAIN })).toEqual([]);
        expect(readSignedUnsent({ address: BUYER, chainId: 11155111 })).toEqual([]);
        expect(readSignedUnsent({ address: BUYER.toUpperCase(), chainId: CHAIN })).toHaveLength(1);
    });

    it("forgets an order once it is sent or discarded", () => {
        const orderId = rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        forgetSignedUnsent({ address: BUYER, chainId: CHAIN, orderId });
        expect(readSignedUnsent({ address: BUYER, chainId: CHAIN })).toEqual([]);
        expect(sessionStorage.getItem(SIGNED_UNSENT_STORAGE_KEY)).toBe("{}");
    });

    it("lives in the tab, never in durable storage", () => {
        rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        keepSentOrder({ address: BUYER, chainId: CHAIN, payload: payload(2n) });
        expect(localStorage.getItem(SIGNED_UNSENT_STORAGE_KEY)).toBeNull();
        expect(localStorage.getItem(SIGNED_SENT_STORAGE_KEY)).toBeNull();
    });
});

describe("the tab's sent orders", () => {
    it("a send moves the order from unsent to sent, under the same order hash", () => {
        const orderId = rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        expect(keepSentOrder({ address: BUYER, chainId: CHAIN, payload: payload(1n) })).toBe(orderId);
        expect(readSignedUnsent({ address: BUYER, chainId: CHAIN })).toEqual([]);
        const sent = readSent({ address: BUYER, chainId: CHAIN });
        expect(sent.map((o) => o.orderId)).toEqual([orderId]);
        expect(sent[0]!.payload.buyerSig).toBe(`0x${"5a".repeat(65)}`);
    });

    it("keeps a sent order the tab never held unsent, and leaves other unsent orders alone", () => {
        const other = rememberSignedUnsent({ address: BUYER, chainId: CHAIN, payload: payload(2n) });
        keepSentOrder({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        expect(readSignedUnsent({ address: BUYER, chainId: CHAIN }).map((o) => o.orderId)).toEqual([other]);
        expect(readSent({ address: BUYER, chainId: CHAIN })).toHaveLength(1);
    });

    it("scopes by wallet and by chain, and forgets an order on dismiss", () => {
        const orderId = keepSentOrder({ address: BUYER, chainId: CHAIN, payload: payload(1n) });
        expect(readSent({ address: OTHER, chainId: CHAIN })).toEqual([]);
        expect(readSent({ address: BUYER, chainId: 11155111 })).toEqual([]);
        forgetSentOrder({ address: BUYER, chainId: CHAIN, orderId });
        expect(readSent({ address: BUYER, chainId: CHAIN })).toEqual([]);
        expect(sessionStorage.getItem(SIGNED_SENT_STORAGE_KEY)).toBe("{}");
    });
});
