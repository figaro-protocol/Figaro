import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { COMMITMENT_TYPES, buildDomain, type Commitment, type Hex } from "@figaro-protocol/sdk";
import { serializeCommitmentPayload } from "@figaro-protocol/sdk/agent";
import {
    usePendingSellerSignature,
    awaitsMyCounterSign,
    isCommitmentParty,
} from "@/lib/checkout/orderPendingSellerSignature";
import { RuntimeServicesProvider } from "@/lib/data/runtimeServicesContext";
import type { RuntimeServices } from "@/lib/data/runtimeServices";
import { publishAgreement } from "@/lib/data/agreementPublish";

/**
 * Regression for the unsolicited-pin finding (frontend security audit,
 * finding 2): `COMMITMENT_PAYLOAD` carries no wallet-auth, so any
 * inbox that can DM the wallet can deliver one. Pre-fix, the handler pinned the
 * referenced agreement to THIS wallet's own IPFS node BEFORE checking party
 * membership — a "pin arbitrary data to a stranger's node" + storage-
 * amplification primitive. The pin must now be gated behind `isCommitmentParty`
 * and behind a signature that really recovers to its named party.
 *
 * The signatures here are real: made by viem accounts over the whole
 * commitment, under the Core's domain or the batch verifier's, and checked by
 * the SDK's own recovery. A payload carries a whole commitment, as the relay
 * delivers one.
 */

// Deterministic anvil test keys (devnet-only, publicly known): four distinct wallets.
const sellerAccount = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const buyerAccount = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const strangerA = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const strangerB = privateKeyToAccount("0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a");
const SELLER = sellerAccount.address;
const BUYER = buyerAccount.address;

const CHAIN_ID = 31337;
const CORE = "0x00000000000000000000000000000000000000c0" as Hex;
const VERIFIER = "0x00000000000000000000000000000000000000b0" as Hex;

const useAccountMock = vi.fn();
const useWalletClientMock = vi.fn();

vi.mock("wagmi", () => ({
    useAccount: () => useAccountMock(),
    useWalletClient: () => useWalletClientMock(),
    useChainId: () => 31337,
    usePublicClient: () => CLIENT,
}));
const CLIENT = { chain: { id: 31337 } };

// The order history the committed-order filter reads: no order is on-chain yet.
vi.mock("@/lib/core/indexer", () => ({
    getCoreEvents: async () => ({ events: { orderCommitted: [], orderResolved: [], processResolved: [] }, committedLogs: [] }),
}));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));

vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));

// A stable devnet core and batch verifier so the signature gate has both
// domains (partial mock — other modules import MEMBERS_REGISTRY_ABI etc. from here).
vi.mock("@/lib/core/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/contracts")>();
    return {
        ...actual,
        CONTRACTS: { ...actual.CONTRACTS, core: "0x00000000000000000000000000000000000000c0" },
        getBatchVerifier: () => "0x00000000000000000000000000000000000000b0",
    };
});

// The pin — the side effect the gate must protect. We assert on its calls.
vi.mock("@/lib/data/agreementPublish", () => ({
    publishAgreement: vi.fn().mockResolvedValue(undefined),
}));

let callbacks: Array<(cid: string, orderId: string) => Promise<void> | void>;

function makeServices(): RuntimeServices {
    return {
        catalog: {} as RuntimeServices["catalog"],
        discovery: {} as RuntimeServices["discovery"],
        evidenceTransport: {
            resolveFetchUrl: (uri: string) => `https://gateway.test/${uri}`,
        } as unknown as RuntimeServices["evidenceTransport"],
        handoffMessaging: {
            subscribeAnyCommitmentPayload: ({
                callback,
            }: {
                callback: (cid: string, orderId: string) => Promise<void> | void;
            }) => {
                callbacks.push(callback);
                return Promise.resolve(() => undefined);
            },
        } as unknown as RuntimeServices["handoffMessaging"],
        handoffPersistence: {} as RuntimeServices["handoffPersistence"],
    };
}

function wrapper(services: RuntimeServices) {
    return function Wrapper({ children }: { children: ReactNode }) {
        return <RuntimeServicesProvider services={services}>{children}</RuntimeServicesProvider>;
    };
}

/** A whole commitment between `buyer` and `seller`, as a relay delivers one. */
const commitmentOf = (buyer: Hex, seller: Hex, over: Partial<Commitment> = {}): Commitment => ({
    processId: `0x${"00".repeat(32)}`,
    buyer,
    seller,
    token: "0x00000000000000000000000000000000000000d1",
    payment: 10n,
    runningTotal: 10n,
    checkoutHash: `0x${"22".repeat(32)}`,
    salt: 1n,
    commitDeadline: 2_000_000_000n,
    ...over,
} as Commitment);

/** The EIP-712 signature `account` makes over `commitment` under `contract`'s domain. */
const signBy = (account: PrivateKeyAccount, commitment: Commitment, contract: Hex = CORE): Promise<Hex> =>
    account.signTypedData({
        domain: buildDomain(CHAIN_ID, contract),
        types: COMMITMENT_TYPES,
        primaryType: "Commitment",
        message: commitment,
    });

/** The inbound body: the commitment, its agreement and the buyer's signature. */
const bodyOf = (commitment: Commitment, buyerSig: Hex): string =>
    serializeCommitmentPayload({ commitment, agreement: { clauses: [] } as never, buyerSig });

describe("isCommitmentParty gate (finding 2)", () => {
    it("is true only for the buyer or seller of the commitment", () => {
        const p = { commitment: commitmentOf(BUYER, SELLER) } as never;
        expect(isCommitmentParty(p, BUYER)).toBe(true);
        expect(isCommitmentParty(p, SELLER)).toBe(true);
        expect(isCommitmentParty(p, strangerA.address)).toBe(false);
    });
});

describe("usePendingSellerSignature does not pin a stranger's payload (finding 2)", () => {
    beforeEach(() => {
        callbacks = [];
        useAccountMock.mockReset();
        useWalletClientMock.mockReset();
        vi.mocked(publishAgreement).mockClear();
        // The connected wallet is a STRANGER to the payloads it receives.
        useAccountMock.mockReturnValue({ address: strangerA.address });
        useWalletClientMock.mockReturnValue({ data: null });
    });

    it("never calls publishAgreement for a payload the wallet is not a party to, though its signature is genuine", async () => {
        const services = makeServices();
        renderHook(() => usePendingSellerSignature(awaitsMyCounterSign), { wrapper: wrapper(services) });

        // Two OTHER parties' order, genuinely signed by its buyer, delivered to this wallet.
        const commitment = commitmentOf(BUYER, strangerB.address);
        const inboundBody = bodyOf(commitment, await signBy(buyerAccount, commitment));

        await act(async () => {
            for (const cb of callbacks) await cb(inboundBody, "order-evil");
        });

        // The pin must never fire — the stranger cannot force this node to host
        // its content.
        expect(publishAgreement).not.toHaveBeenCalled();
    });

    it("does pin when the wallet IS a party and the buyer's signature is genuine (the legitimate witness path)", async () => {
        useAccountMock.mockReturnValue({ address: SELLER });
        const services = makeServices();
        renderHook(() => usePendingSellerSignature(awaitsMyCounterSign), { wrapper: wrapper(services) });

        const commitment = commitmentOf(BUYER, SELLER);
        const inboundBody = bodyOf(commitment, await signBy(buyerAccount, commitment));

        await act(async () => {
            for (const cb of callbacks) await cb(inboundBody, "order-mine");
        });

        await waitFor(() => expect(publishAgreement).toHaveBeenCalledTimes(1));
    });
});

describe("pin gate also requires a REAL counterparty signature", () => {
    beforeEach(() => {
        callbacks = [];
        useAccountMock.mockReset();
        useWalletClientMock.mockReset();
        vi.mocked(publishAgreement).mockClear();
        // This wallet is genuinely NAMED as the seller — passing isCommitmentParty.
        useAccountMock.mockReturnValue({ address: SELLER });
        useWalletClientMock.mockReturnValue({ data: null });
    });

    const deliver = async (body: string, orderId: string) => {
        const services = makeServices();
        renderHook(() => usePendingSellerSignature(awaitsMyCounterSign), { wrapper: wrapper(services) });
        await act(async () => {
            for (const cb of callbacks) await cb(body, orderId);
        });
    };

    it("does NOT pin when a targeted attacker names the victim but signs the buyer's place with another key", async () => {
        // The attacker names SELLER (the victim) as a party — isCommitmentParty
        // passes — but the buyerSig comes from a key that is not the buyer.
        const commitment = commitmentOf(BUYER, SELLER);
        await deliver(bodyOf(commitment, await signBy(strangerB, commitment)), "order-forged");
        expect(publishAgreement).not.toHaveBeenCalled();
    });

    it("does NOT pin when the buyer's signature is over another commitment than the one delivered", async () => {
        const signed = commitmentOf(BUYER, SELLER, { payment: 10n });
        const delivered = commitmentOf(BUYER, SELLER, { payment: 11n, runningTotal: 11n });
        await deliver(bodyOf(delivered, await signBy(buyerAccount, signed)), "order-swapped");
        expect(publishAgreement).not.toHaveBeenCalled();
    });

    it("does pin when a real counterparty signature recovers (the genuine inbound order)", async () => {
        const commitment = commitmentOf(BUYER, SELLER);
        await deliver(bodyOf(commitment, await signBy(buyerAccount, commitment)), "order-real");
        await waitFor(() => expect(publishAgreement).toHaveBeenCalledTimes(1));
    });

    it("pins an order signed for the batch path: the signature recovers under the verifier's domain alone", async () => {
        const commitment = commitmentOf(BUYER, SELLER);
        await deliver(bodyOf(commitment, await signBy(buyerAccount, commitment, VERIFIER)), "order-batch-path");
        await waitFor(() => expect(publishAgreement).toHaveBeenCalledTimes(1));
    });

    it("does NOT pin a signature made under an address that is neither the Core nor the verifier", async () => {
        const commitment = commitmentOf(BUYER, SELLER);
        const elsewhere = "0x00000000000000000000000000000000000000e5" as Hex;
        await deliver(bodyOf(commitment, await signBy(buyerAccount, commitment, elsewhere)), "order-elsewhere");
        expect(publishAgreement).not.toHaveBeenCalled();
    });
});
