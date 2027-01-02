/**
 * /sign — the counter-sign page, rendered from the order flow's step and the
 * wallet's one coordination-channel inbox.
 *
 * - Listening (a connected wallet, nothing pasted, linked or parsed), it reads
 *   the shared inbox: the newest payload naming this wallet loads as
 *   "Received over your wallet's message channel", a payload that does not parse says
 *   so, and a channel that could not be opened shows its reason.
 * - The terms are checked against the signed checkoutHash: a match is
 *   "Terms verified", a mismatch is the do-not-proceed warning.
 * - The seller counter-signs with its funding leg when one is chosen
 *   (`useSwapFunding`), and the button waits on the funding authorization.
 * - The step drives the page: "signing" and "committing" hold the button,
 *   "error" shows the flow's message, "awaiting-buyer" shows the returned
 *   offer and "done" the submitted commitment, each in place of the review.
 * - An order sealed to the connected wallet's sealing key opens with the key
 *   this browser keeps for it; the page says when no wallet is connected to
 *   open it with, or when no kept key opens it. Before a seller answers a
 *   draft, the page shows where the answer goes, read from the buyer's
 *   member profile (stood in) or the reply key the buyer signed into it.
 */
import React from "react";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { CLAUSE_KIND, buildOrderAgreement, calculateBonds, computeCheckoutHash, publicForm, type Commitment, type Hex } from "@figaro-protocol/sdk";
import { registeredLog } from "../support/registeredLog";
import { tokenFigure } from "@/lib/shared/utils";
import { serializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { keyOf, pinSpec, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { loadPinnedBesideFiles } from "../support/pinnedSpec";
import { _resetClauseSpecCache_TESTING_ONLY, specSource } from "@/lib/shared/clauseSpecSource";

const BUYER = ANVIL_ACCOUNTS[1] as Hex;
const SELLER = ANVIL_ACCOUNTS[2] as Hex;
const FUNDING_TOKEN = `0x${"1a".repeat(20)}` as Hex;

type Step = "idle" | "signing" | "sharing" | "awaiting-seller" | "awaiting-buyer" | "committing" | "done" | "error";
const m = vi.hoisted(() => ({
    client: { chain: { id: 31337 }, readContract: async () => `0x${"5a".repeat(32)}` },
    address: undefined as string | undefined,
    search: "",
    flow: undefined as unknown as { step: Step; error: string | null; acceptOrder: (...a: unknown[]) => Promise<unknown>; reset: () => void; broadcastCall?: unknown },
    inbox: { entries: [] as unknown[], status: "listening" as "idle" | "listening" | "error", error: null as string | null, unopenedSealed: [] as Array<{ threadId: string; reason: string }> },
    swap: undefined as unknown as { fundingToken: Hex | null; authorization: string; candidates?: Array<{ address: Hex; symbol: string }> },
    // What the seller typed in the chooser's slippage margin field (null: untouched).
    marginText: null as string | null,
    // The clause registrations in the list of keys the review reads a spec's address from.
    registryRows: [] as Array<{ args: { kind: string; key: string; contentURI: string } }>,
    // The path the payload's signature names, as the page reads it
    // (`usePayloadPath`): the read itself is pinned in relayTransport.test.ts.
    path: { status: "present", value: "direct" } as { status: "pending" } | { status: "absent" } | { status: "present"; value: "direct" | "batch" },
    // The contract the payload's signature verifies under (`usePayloadContract`),
    // where a test names one; absent reads as the path's own contract.
    signedFor: { status: "absent" } as { status: "absent" } | { status: "present"; value: { path: "direct" | "batch"; contract: `0x${string}` } },
    // The spender the page hands the approval flow.
    approvalSpender: undefined as string | undefined,
    // The seller-binding gate's answer (`readSellerBinding`), and the paths it was read on.
    binding: { ok: true } as { ok: true } | { ok: false; reason: string },
    bindingReads: [] as Array<string | undefined>,
    // The answer to a draft: the flow's counter-sign-and-return, recorded.
    counterSign: undefined as unknown as (...a: unknown[]) => Promise<unknown>,
    // The unsigned answer to a public form: the flow's answer-and-return, recorded.
    answer: undefined as unknown as (...a: unknown[]) => Promise<unknown>,
    // The buyer's member profile, read for where an answer goes: no profile,
    // a profile publishing `buyerKey`, or a read that fails.
    buyerProfile: "absent" as "absent" | "with-key" | "failed",
    buyerKey: "",
    // The chain read of which orders are committed (`useIsUncommitted`).
    uncommitted: { isUncommitted: (_p: unknown) => true, known: true } as { isUncommitted: (p: CommitmentPayload) => boolean; known: boolean },
    // Holds an opening of a received order until the test releases it, by its text.
    held: new Map<string, Promise<void>>(),
    // The latest block the chain answers; null while the read fails.
    block: { timestamp: 1_000_000_000n } as { timestamp: bigint } | null,
    // The sender's own bond allowance, and each approval it was asked for.
    designRefusal: undefined as string | undefined,
    allowanceCovers: true,
    // What the page hands the approval flow to run before the approval leaves.
    beforeApprove: undefined as undefined | (() => Promise<void>),
    approved: [] as Array<{ amount: bigint; owner?: string; spender?: string }>,
    // The flow's send of a fully signed order, recorded.
    commits: [] as Array<{ payload: unknown; opts: { beforeBroadcast?: () => Promise<void>; relay?: unknown } }>,
}));
vi.mock("@/lib/data/handoff/sealedOrders", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/data/handoff/sealedOrders")>();
    return {
        ...actual,
        openOrderText: async (...a: Parameters<typeof actual.openOrderText>) => {
            const opening = await actual.openOrderText(...a);
            await m.held.get(a[0]);
            return opening;
        },
    };
});
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) =>
    (await import("../support/signedSealingKey")).memberProfileUriMock(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>(), () => m.buyerProfile, "ipfs://bafybuyer"));
vi.mock("@/lib/checkout/pathChoice", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/pathChoice")>()),
    usePayloadPath: () => m.path,
    usePayloadContract: () => m.signedFor,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: "0x1111111111111111111111111111111111111111", batchVerifier: "0x2222222222222222222222222222222222222222" }, batchVerifier: () => "0x2222222222222222222222222222222222222222" }));
// No relay is named: the batch path's acts wait on one.
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) =>
    (await import("../support/signedSealingKey")).memberProfileMock(await importOriginal<typeof import("@/lib/registries/profileFetcher")>(),
        () => ({ member: BUYER, name: "Buyer", key: m.buyerKey }), { profileReaderForChain: () => async () => null }));
vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/sign", () => new URLSearchParams(m.search)));
// One client for every render, as wagmi's hook keeps it.
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => m.address, client: () => m.client }, {
    ...(await import("../support/chainTimeMock")).chainTimeMock(() => m.block),
}));
// The allowance read and the approve are the hook's own; here the allowance
// either covers the sender's bond or does not, and each approval is recorded.
vi.mock("@/lib/core/useTokenApproval", async () => (await import("../support/tokenApprovalMock")).tokenApprovalMock(undefined, (args) => ({
    needsApproval: () => !m.allowanceCovers,
    approve: (amount: bigint) => { m.approved.push({ amount, owner: args.owner, spender: args.spender }); },
    approveCall: () => null,
})));
// The review's reads are the sign action's own (`readSigningInputs`): the
// clause specs through the registry, then the design. No design is read here.
vi.mock("@/lib/checkout/orderCommitmentFlow", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderCommitmentFlow")>()),
    readSellerBinding: async (_agreement: unknown, _seller: unknown, _chainId: unknown, readPath?: string) => {
        m.bindingReads.push(readPath);
        return m.binding;
    },
    useOrderCommitmentFlow: () => ({
        ...m.flow,
        counterSignAndReturn: (...a: unknown[]) => m.counterSign(...a), quoteAndReturn: vi.fn(),
        commitOrder: async (payload: unknown, opts: { beforeBroadcast?: () => Promise<void>; relay?: unknown }) => { m.commits.push({ payload, opts }); return "0x01"; },
        answerAndReturn: (...a: unknown[]) => m.answer(...a),
    }),
}));
// Why the SDK refused the design the review read, as the reader keeps it.
vi.mock("@/lib/registries/useAgreementRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useAgreementRegistry")>()),
    getProcessDesignRefusal: () => m.designRefusal,
}));
vi.mock("@/lib/registries/useProcessDesignRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessDesignRegistry")>()),
    fetchHydratedProcessDesignByHash: async () => null,
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).keyRegistryAt(await importOriginal<typeof import("@/lib/registries/contracts")>(), "0x00000000000000000000000000000000000000c1"));
vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    cachedGetContractEvents: async () => m.registryRows,
}));
vi.mock("@/lib/checkout/orderPendingSellerSignature", () => ({ useCommitmentPayloadInbox: () => m.inbox, useIsUncommitted: () => m.uncommitted }));
vi.mock("@/lib/composability/useSwapFunding", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/useSwapFunding")>()),
    useSwapFunding: () => ({
        contracts: null, candidates: m.swap.candidates ?? [], fundingToken: m.swap.fundingToken, setFundingToken: () => {},
        authorizationFor: () => m.swap.authorization, authorize: () => {}, authorizeFailed: false,
    }),
}));
// The margin's chain reads (the venue quote) are the hook's own; here the venue's
// margin is 1% and its quote 1000, and the real `fundingMargin` derives the rest.
vi.mock("@/lib/composability/useFundingMargin", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/composability/useFundingMargin")>();
    return {
        ...actual,
        useFundingMargin: () => ({
            marginFor: () => ({
                ...actual.fundingMargin({ text: m.marginText, defaultBps: 100, quotedInput: 1_000n, balance: 10n ** 30n }),
                venue: "uniswap-v3", decimals: 6, symbol: "AAA", onChange: () => {},
            }),
        }),
    };
});
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(6));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "TKN" }) }));
vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));
vi.mock("@/lib/registries/useMembersRegistry", () => ({ useMemberProfile: () => ({ read: { status: "absent" } }) }));
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => ({ read: { status: "absent" } }) }));
vi.mock("@/components/runtime/AgreementReview", () => ({ AgreementReview: () => null, pricedLineItems: () => ({ lines: [], sum: null }) }));
vi.mock("@/components/runtime/TokenApprovalFlow", () => ({
    TokenApprovalFlow: ({ onApprovalComplete, beforeApprove, spender }: { onApprovalComplete: () => void; beforeApprove?: () => Promise<void>; spender?: string }) => {
        m.beforeApprove = beforeApprove;
        m.approvalSpender = spender;
        return <button type="button" onClick={onApprovalComplete}>approve the bond</button>;
    },
}));

import "../support/tokenBalanceHeld";
import SignPage from "@/app/(app)/sign/page";
import { RETIRED_VERIFIER } from "../support/parties";
import { privateKeyToAccount } from "viem/accounts";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { orderLinkText, prepareOrder, resetSealedOrderRoutes, signReplyKey, unopenedSealedLine } from "@/lib/data/handoff/sealedOrders";
import { keepSealingKey } from "@/lib/core/witnessContent";
import { sealedLinkSearch } from "../support/sealedLink";
import { signedKeyRead } from "../support/signedSealingKey";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../anvilAccounts";
import { PRIVATE_PLACE as SECRET, dropOffClause } from "../support/privateGradeClause";
import { signedOrder, OTHER_SIGNATURE, ORDER_TOKEN as TOKEN, SELLER_SIGNATURE } from "../support/signedOrder";
import { gasPricedClient } from "../support/gasClient";
import { chainTimeClient } from "../support/chainTimeMock";
import { DEADLINE_PASSED_TEXT } from "@/lib/checkout/commitDeadline";
import { processDesignRefusedText } from "@/lib/registries/useAgreementRegistry";
import { flush as flushOnce } from "../support/readStates";

// The act reads the chain's time again from the public client before an
// approval leaves (`assertDeadlineStands`).
Object.assign(m.client, chainTimeClient(() => m.block));
const PLAIN_CLIENT = m.client;
afterEach(() => { m.client = PLAIN_CLIENT; });

/** Stands in a client that estimates `gas` at 2 gwei, and answers the list it
 *  records each estimated call in. */
function priceGas<Config>(gas: Parameters<typeof gasPricedClient>[0]["gas"]): Config[] {
    const estimated: Config[] = [];
    m.client = gasPricedClient({
        ...PLAIN_CLIENT,
        gas,
        gasPrice: 2_000_000_000n,
        estimated: (config: Config) => { estimated.push(config); },
    }) as typeof m.client;
    return estimated;
}

/** The `/sign?payload=` search a link carries: the order sealed to the
 *  connected wallet's published key, which this browser keeps. A link
 *  carries a sealed order only. */
function sealedLink(order: CommitmentPayload, to: string = m.address ?? SELLER): Promise<string> {
    return sealedLinkSearch(order, to);
}

/** A buyer-signed order awaiting the seller, its agreement merkling to its
 *  checkoutHash unless `tamper` changes the signed hash. */
function payload(opts: { tamper?: boolean; salt?: bigint; processId?: Hex; runningTotal?: bigint; payment?: bigint } = {}): CommitmentPayload {
    return signedOrder(BUYER, SELLER, { buyer: true }, opts.runningTotal ?? opts.payment ?? 1000n, {
        ...(opts.processId ? { processId: opts.processId } : {}),
        ...(opts.payment !== undefined ? { payment: opts.payment } : {}),
        ...(opts.salt !== undefined ? { salt: opts.salt } : {}),
        ...(opts.tamper ? { checkoutHash: `0x${"ee".repeat(32)}` as Hex } : {}),
    });
}

/** Waits until the page has settled: a sealed order is opened and its terms
 *  are checked by asynchronous cryptography whose time varies with the
 *  machine, so one tick is no bound. The page is settled once its markup
 *  stands unchanged over two waits in a row. */
async function flush() {
    let last = "";
    let quiet = 0;
    for (let i = 0; i < 200 && quiet < 2; i++) {
        await flushOnce();
        const now = document.body.innerHTML;
        quiet = now === last ? quiet + 1 : 0;
        last = now;
    }
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
beforeEach(() => {
    m.address = SELLER;
    m.search = "";
    m.flow = { step: "idle", error: null, acceptOrder: vi.fn(async () => `0x${"cc".repeat(32)}`), reset: vi.fn() };
    m.inbox = { entries: [], status: "listening", error: null, unopenedSealed: [] };
    m.swap = { fundingToken: null, authorization: "none" };
    m.marginText = null;
    m.registryRows = [];
    m.path = { status: "present", value: "direct" };
    m.signedFor = { status: "absent" };
    m.approvalSpender = undefined;
    m.binding = { ok: true };
    m.bindingReads = [];
    m.designRefusal = undefined;
    m.counterSign = vi.fn(async (p: unknown) => p);
    m.answer = vi.fn(async (p: unknown) => p);
    m.buyerProfile = "absent";
    m.buyerKey = "";
    m.uncommitted = { isUncommitted: () => true, known: true };
    m.held = new Map();
    localStorage.clear();
    resetSealedOrderRoutes();
});

describe("/sign — the coordination-channel inbox", () => {
    it("listening with an empty inbox says so", () => {
        render(<SignPage />);
        expect(screen.getByTestId("commitment-channel-status").textContent).toBe("Listening for incoming commitment payloads on your wallet's message channel…");
    });

    it("loads a payload from the inbox and says it arrived over the channel", async () => {
        const p = payload();
        m.inbox = { entries: [{ payload: p, json: serializeCommitmentPayload(p), orderId: "order-1", witnessed: true }], status: "listening", error: null, unopenedSealed: [] };
        render(<SignPage />);
        await flush();
        expect(screen.getByText("Received over your wallet's message channel.")).toBeTruthy();
        expect(screen.getByText("Order Commitment")).toBeTruthy();
    });

    it("a payload that does not parse says so", async () => {
        m.inbox = { entries: [{ payload: {}, json: "{not json", orderId: "order-x", witnessed: true }], status: "listening", error: null, unopenedSealed: [] };
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("commitment-channel-status").textContent).toBe("Received an invalid commitment payload over your wallet's message channel.");
    });

    it("sealed messages the page could not open are counted by their reason, one line each", () => {
        m.inbox = {
            entries: [], status: "listening", error: null,
            unopenedSealed: [
                { threadId: "0x01", reason: "no-key" }, { threadId: "0x02", reason: "no-key" },
                { threadId: "0x03", reason: "failed" },
            ],
        };
        render(<SignPage />);
        const lines = screen.getAllByTestId("sign-sealed-unopened");
        expect(lines.map((l) => l.getAttribute("data-reason"))).toEqual(["no-key", "failed"]);
        expect(lines[0]!.textContent).toBe(unopenedSealedLine("no-key", 2));
        expect(lines[1]!.textContent).toBe(unopenedSealedLine("failed", 1));
    });

    it("a channel that could not be opened shows its reason", () => {
        m.inbox = { entries: [], status: "error", error: "XMTP is unreachable", unopenedSealed: [] };
        render(<SignPage />);
        expect(screen.getByTestId("commitment-channel-status").textContent).toBe("XMTP is unreachable");
    });
});

describe("/sign — which received order the page shows", () => {
    /** Holds the opening of `text` until the returned release is called. */
    function hold(text: string): () => void {
        let release!: () => void;
        m.held.set(text, new Promise<void>((r) => { release = r; }));
        return release;
    }
    const received = (p: CommitmentPayload, orderId: string, json = serializeCommitmentPayload(p)) => ({ payload: p, json, orderId, witnessed: true });
    const inboxOf = (...entries: ReturnType<typeof received>[]) => ({ entries, status: "listening" as const, error: null, unopenedSealed: [] });
    // A (older) pays 1000, B (newer) pays 2000.
    const older = () => payload({ salt: 1n });
    const newer = () => payload({ salt: 2n, payment: 2000n });

    // Mutation caught: letting each finished opening set the order on screen
    // shows A, which finished last, in place of B.
    it("two orders whose openings finish newest first: the newest stays, and its controls are the same nodes after the older one opens", async () => {
        m.swap = { ...m.swap, candidates: [{ address: FUNDING_TOKEN, symbol: "AAA" }] };
        const a = older();
        const releaseA = hold(serializeCommitmentPayload(a));
        m.inbox = inboxOf(received(a, "order-a"), received(newer(), "order-b"));
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.002 TKN");
        const toggle = screen.getByTestId("seller-funding-toggle");
        await act(async () => { releaseA(); });
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.002 TKN");
        expect(screen.getByTestId("seller-funding-toggle")).toBe(toggle);
    });

    // Mutation caught: a failed opening clearing the order on screen.
    it("an older order that fails to open after the newest opened: the newest stays, and no error replaces it", async () => {
        const releaseA = hold("{not json");
        m.inbox = inboxOf(received(older(), "order-a", "{not json"), received(newer(), "order-b"));
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.002 TKN");
        await act(async () => { releaseA(); });
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.002 TKN");
        expect(screen.queryByTestId("parse-error")).toBeNull();
        expect(screen.queryByTestId("commitment-channel-status")).toBeNull();
    });

    it("only orders that fail to open: the error shows", async () => {
        m.inbox = inboxOf(received(older(), "order-a", "{not json"), received(newer(), "order-b", "{not json either"));
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("commitment-channel-status").textContent).toBe("Received an invalid commitment payload over your wallet's message channel.");
        expect(screen.queryByTestId("sign-payment")).toBeNull();
    });

    it("the newest order is chosen once it opens, and the line counts the older ones known to wait", async () => {
        const b = newer();
        const releaseB = hold(serializeCommitmentPayload(b));
        m.inbox = inboxOf(received(older(), "order-a"), received(b, "order-b"));
        render(<SignPage />);
        await flush();
        expect(screen.queryByTestId("sign-payment")).toBeNull();
        await act(async () => { releaseB(); });
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.002 TKN");
        expect(screen.getByTestId("sign-others-waiting").getAttribute("data-count")).toBe("1");
    });

    // Mutation caught: offering every opened order whatever the chain read
    // says shows B, whose commit the chain holds.
    it("a newer order the chain holds committed is not offered: the older one still waiting is", async () => {
        m.uncommitted = { isUncommitted: (p) => p.commitment.salt !== 2n, known: true };
        const b = newer();
        const releaseB = hold(serializeCommitmentPayload(b));
        m.inbox = inboxOf(received(older(), "order-a"), received(b, "order-b"));
        render(<SignPage />);
        await flush();
        await act(async () => { releaseB(); });
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
        expect(screen.queryByTestId("sign-others-waiting")).toBeNull();
    });

    // As `/orders` lists no order while the read is in flight or failed.
    it("while the chain read is in flight, no received order is offered; once it answers, the order is", async () => {
        m.uncommitted = { isUncommitted: () => false, known: false };
        m.inbox = inboxOf(received(newer(), "order-b"));
        const view = render(<SignPage />);
        await flush();
        expect(screen.queryByTestId("sign-payment")).toBeNull();
        expect(screen.getByTestId("sign-received-reading")).toBeTruthy();
        m.uncommitted = { isUncommitted: () => true, known: true };
        view.rerender(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.002 TKN");
    });

    it("a linked order the chain holds committed says so, and offers no approval, counter-signature or submission", async () => {
        m.uncommitted = { isUncommitted: () => false, known: true };
        m.search = await sealedLink(payload());
        render(<SignPage />);
        await flush();
        await flush();
        expect(screen.getByTestId("sign-order-committed").textContent).toBe("This order is already committed on the chain, so there is nothing to sign or submit.");
        expect(screen.queryByRole("button", { name: "approve the bond" })).toBeNull();
        expect(screen.queryByTestId("btn-counter-sign")).toBeNull();
        expect(screen.queryByTestId("btn-broadcast")).toBeNull();
    });

    // Mutation caught: a channel opening that finishes after the user's own
    // paste setting the order on screen.
    it("a pasted order is not replaced by a channel order whose opening finishes later", async () => {
        const b = newer();
        const releaseB = hold(serializeCommitmentPayload(b));
        m.inbox = inboxOf(received(b, "order-b"));
        render(<SignPage />);
        await flush();
        fireEvent.change(screen.getByTestId("input-commitment-payload"), { target: { value: serializeCommitmentPayload(older()) } });
        await act(async () => { fireEvent.click(screen.getByTestId("btn-parse-payload")); });
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
        await act(async () => { releaseB(); });
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
        expect(screen.queryByText("Received over your wallet's message channel.")).toBeNull();
    });
});

describe("/sign — the terms check", () => {
    it("terms that merkle to the signed checkoutHash are verified", async () => {
        m.search = await sealedLink(payload());
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-agreement-verified")).toBeTruthy();
        expect(screen.queryByTestId("sign-agreement-invalid")).toBeNull();
    });

    it("terms that do not are the do-not-proceed warning", async () => {
        m.search = await sealedLink(payload({ tamper: true }));
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-agreement-refused").textContent).toBe("These terms do NOT match the signed checkoutHash — do not proceed.");
        expect(screen.queryByTestId("sign-agreement-verified")).toBeNull();
    });

    it("an agreement naming a design that could not be read is refused in the review, before any signature", async () => {
        // The gate reads the design an agreement names and refuses what it
        // cannot read. The terms merkle to the signed checkoutHash: the review
        // says which design was not read, and never that the terms do not match.
        const p = payload();
        const processDesignHash = `0x${"a5".repeat(32)}` as Hex;
        // A root order of the design: its topology leaf is the empty list.
        const agreement = { ...p.agreement, follows: [], provenance: { agreementHash: `0x${"a1".repeat(32)}` as Hex, processDesignHash } };
        const unread: CommitmentPayload = { ...p, agreement, commitment: { ...p.commitment, checkoutHash: computeCheckoutHash(agreement) } };
        m.search = await sealedLink(unread);
        render(<SignPage />);
        await flush();
        const block = screen.getByTestId("sign-agreement-invalid").textContent ?? "";
        expect(screen.getByTestId("sign-agreement-unread").textContent).toBe(
            `The process design this agreement names, ${processDesignHash}, was not read, so its designer values cannot be checked — do not proceed.`,
        );
        expect(block).not.toMatch(/do NOT match/);
        // The heading names the unread design once; no item repeats it.
        expect(block.match(/was not read/g) ?? []).toHaveLength(1);
        expect(screen.queryByTestId("sign-agreement-verified")).toBeNull();
    });

    it("an agreement naming a design the SDK refuses says it is refused, with its reason, and never that it was not read", async () => {
        m.designRefusal = "one clause key is composed twice";
        const p = payload();
        const processDesignHash = `0x${"a5".repeat(32)}` as Hex;
        const agreement = { ...p.agreement, follows: [], provenance: { agreementHash: `0x${"a1".repeat(32)}` as Hex, processDesignHash } };
        m.search = await sealedLink({ ...p, agreement, commitment: { ...p.commitment, checkoutHash: computeCheckoutHash(agreement) } });
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-agreement-design-refused").textContent).toBe(
            `${processDesignRefusedText(processDesignHash, "one clause key is composed twice")} Do not proceed.`,
        );
        expect(screen.queryByTestId("sign-agreement-unread")).toBeNull();
        expect(screen.queryByTestId("sign-agreement-verified")).toBeNull();
    });

    it("an agreement naming an unread design whose clause also breaks its spec names the design and refuses the terms, without saying they do not match", async () => {
        const p = payload();
        const processDesignHash = `0x${"a5".repeat(32)}` as Hex;
        // The commerce clause's line items are not a list: a term its spec refuses.
        const clauses = p.agreement.clauses.map((c) => ({ ...c, data: { ...(c as { data?: object }).data, lineItems: "not a list" } }));
        const agreement = { ...p.agreement, clauses, follows: [], provenance: { agreementHash: `0x${"a1".repeat(32)}` as Hex, processDesignHash } };
        const both: CommitmentPayload = { ...p, agreement: agreement as CommitmentPayload["agreement"], commitment: { ...p.commitment, checkoutHash: `0x${"ee".repeat(32)}` as Hex } };
        m.search = await sealedLink(both);
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-agreement-unread").textContent).toMatch(/was not read/);
        expect(screen.getByTestId("sign-agreement-refused").textContent).toBe("These terms are refused — do not proceed.");
        expect(screen.getByTestId("sign-agreement-invalid").textContent).not.toMatch(/do NOT match/);
    });

    it("a clause that breaks its spec under the signed checkoutHash refuses the terms, without saying they do not match it", async () => {
        // The root is computed over the refused clause, so the signed hash is
        // the agreement's own; the validator never compares it while an issue stands.
        const p = payload();
        const clauses = p.agreement.clauses.map((c) => ({ ...c, data: { ...(c as { data?: object }).data, lineItems: "not a list" } }));
        const agreement = { ...p.agreement, clauses } as CommitmentPayload["agreement"];
        const checkoutHash = computeCheckoutHash(agreement);
        const refused: CommitmentPayload = { ...p, agreement, commitment: { ...p.commitment, checkoutHash } };
        m.search = await sealedLink(refused);
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-agreement-refused").textContent).toBe("These terms are refused — do not proceed.");
        expect(screen.getByTestId("sign-agreement-invalid").textContent).toMatch(/lineItems/);
        expect(screen.getByTestId("sign-agreement-invalid").textContent).not.toMatch(/do NOT match/);
        expect(screen.queryByTestId("sign-agreement-unread")).toBeNull();
    });

    it("a malformed provenance is not called an unread design", async () => {
        const p = payload();
        const agreement = { ...p.agreement, follows: [], provenance: { agreementHash: `0x${"6f".repeat(32)}` as Hex, processDesignHash: "0x5e" as Hex } };
        const malformed: CommitmentPayload = { ...p, agreement, commitment: { ...p.commitment, checkoutHash: computeCheckoutHash(p.agreement) } };
        m.search = await sealedLink(malformed);
        render(<SignPage />);
        await flush();
        expect(screen.queryByTestId("sign-agreement-unread")).toBeNull();
        expect(screen.getByTestId("sign-agreement-invalid").textContent).toMatch(/32-byte/);
    });
});

describe("/sign — the review reads the clause specs the sign action reads", () => {
    // A made-up clause beside the commerce clause, so one spec can be left
    // out of the registry.
    const EXTRA = pinSpec({
        clauseId: "test-sign-review-extra",
        version: 1,
        title: "Extra term",
        description: "A made-up clause with one optional field.",
        fields: [{ name: "note", type: "string", required: false }],
    });
    const COMMERCE_FILE = path.resolve(process.cwd(), "../clauses/figaro-commerce.json");

    /** A payload naming an unread design whose clauses the cache does not
     *  hold: built while the specs are loaded, then the cache is emptied. */
    async function unreadPayloadWithColdCache(): Promise<{ payload: CommitmentPayload; commerce: Hex }> {
        await loadPinnedBesideFiles({ "mem://extra": EXTRA });
        const commerce = keyOf("figaro-commerce");
        const p = payload();
        const clauses = [...p.agreement.clauses, ...buildOrderAgreement(BUYER, SELLER, { [EXTRA.clauseKey]: { note: "x" } }, specSource()).agreement.clauses];
        const agreement = { ...p.agreement, clauses, follows: [], provenance: { agreementHash: `0x${"a1".repeat(32)}` as Hex, processDesignHash: `0x${"a5".repeat(32)}` as Hex } };
        const out: CommitmentPayload = { ...p, agreement, commitment: { ...p.commitment, checkoutHash: computeCheckoutHash(agreement) } };
        _resetClauseSpecCache_TESTING_ONLY();
        return { payload: out, commerce };
    }

    afterEach(async () => {
        _resetClauseSpecCache_TESTING_ONLY();
        await primeClauseSpecs(["figaro-commerce"]);
    });

    it("clause specs the cache lacks but the registry holds are loaded before the check: the unread design is the only refusal", async () => {
        const { payload: p, commerce } = await unreadPayloadWithColdCache();
        m.registryRows = [
            registeredLog({ kind: CLAUSE_KIND, key: commerce, contentURI: COMMERCE_FILE }),
            registeredLog({ kind: CLAUSE_KIND, key: EXTRA.clauseKey, contentURI: "mem://extra" }),
        ];
        m.search = await sealedLink(p);
        render(<SignPage />);
        await flush();
        await flush();
        expect(screen.getByTestId("sign-agreement-unread").textContent).toMatch(/was not read/);
        expect(screen.queryByTestId("sign-agreement-refused")).toBeNull();
    });

    it("a clause spec no registry holds stays unloaded: the review names that clause beside the unread design", async () => {
        const { payload: p, commerce } = await unreadPayloadWithColdCache();
        m.registryRows = [registeredLog({ kind: CLAUSE_KIND, key: commerce, contentURI: COMMERCE_FILE })];
        m.search = await sealedLink(p);
        render(<SignPage />);
        await flush();
        await flush();
        expect(screen.getByTestId("sign-agreement-unread").textContent).toMatch(/was not read/);
        expect(screen.getByTestId("sign-agreement-refused").textContent).toBe("These terms are refused — do not proceed.");
        const block = screen.getByTestId("sign-agreement-invalid").textContent ?? "";
        expect(block).toContain(`${EXTRA.clauseKey} clause: the clause's spec is not loaded`);
        expect(block).not.toContain(`${commerce} clause:`);
    });
});

/** Renders /sign on the link in `m.search` and approves the bond, when the
 *  page offers that. */
async function openSealed() {
    const view = render(<SignPage />);
    // The sealed link is opened, then its terms and binding are read.
    await flush();
    await flush();
    await flush();
    if (screen.queryByRole("button", { name: "approve the bond" })) fireEvent.click(screen.getByRole("button", { name: "approve the bond" }));
    return view;
}

describe("/sign — the path of the commitment, before the counter-signature", () => {
    async function open() {
        m.search = await sealedLink(payload());
        render(<SignPage />);
        await flush();
    }

    it("a commitment signed for the direct path names FigaroCore and its address, and offers the approval", async () => {
        await open();
        expect(screen.getByTestId("sign-path").textContent).toBe("Signed for the direct path: FigaroCore at 0x1111111111111111111111111111111111111111. Your signature is made for the same contract, and your bond is approved to it.");
        expect(screen.getByRole("button", { name: "approve the bond" })).toBeTruthy();
        expect(screen.queryByTestId("sign-relay-panel")).toBeNull();
    });

    it("a commitment signed for the batch path names the verifier and its address, and shows the relay setting", async () => {
        m.path = { status: "present", value: "batch" };
        await open();
        expect(screen.getByTestId("sign-path").textContent).toContain("Signed for the batch path: the batch verifier at 0x2222222222222222222222222222222222222222.");
        // The relays are read with the profile reader; none named: the line and the setting.
        await screen.findByTestId("sign-relay-setting-input");
        fireEvent.click(screen.getByRole("button", { name: "approve the bond" }));
        // No relay in use: no counter-signature is offered.
        expect(screen.queryByTestId("btn-counter-sign")).toBeNull();
    });

    it("a commitment signed for a verifier the deployment replaced names that verifier, and the bond is approved to it", async () => {
        m.path = { status: "present", value: "batch" };
        m.signedFor = { status: "present", value: { path: "batch", contract: RETIRED_VERIFIER } };
        vi.stubEnv("NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS", RETIRED_VERIFIER);
        await open();
        expect(screen.getByTestId("sign-path").textContent).toBe(`Signed for the batch path: the batch verifier at ${RETIRED_VERIFIER}. Your signature is made for the same contract, and your bond is approved to it. This deployment has replaced that verifier with 0x2222222222222222222222222222222222222222. You and the other party choose where this order is signed: counter-sign it here, or ask for it to be signed again for the new verifier.`);
        expect(screen.getByRole("button", { name: "approve the bond" })).toBeTruthy();
        expect(m.approvalSpender).toBe(RETIRED_VERIFIER);
        vi.unstubAllEnvs();
    });

    it("while the path is read: a loading line, and no approval and no act", async () => {
        m.path = { status: "pending" };
        await open();
        expect(screen.getByTestId("sign-path-reading")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "approve the bond" })).toBeNull();
        expect(screen.queryByTestId("btn-counter-sign")).toBeNull();
    });
});

describe("/sign — the refusals that need no signature come before the bond's approval", () => {
    it("the approval reads the chain's time again and is refused once the deadline has passed", async () => {
        m.beforeApprove = undefined;
        m.search = await sealedLink(payload());
        render(<SignPage />);
        await flush();
        expect(screen.getByRole("button", { name: "approve the bond" })).toBeTruthy();
        await expect(m.beforeApprove!()).resolves.toBeUndefined();
        m.block = { timestamp: 10_000_000_000n };
        try {
            await expect(m.beforeApprove!()).rejects.toThrow(DEADLINE_PASSED_TEXT);
        } finally {
            m.block = { timestamp: 1_000_000_000n };
        }
    });


    it("a seller whose profile does not bind the order's process design reads the refusal and is offered no approval and no counter-sign", async () => {
        m.binding = { ok: false, reason: "Refusing this order — the seller has not bound this process design in its member profile" };
        m.search = await sealedLink(payload());
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-binding-refused").textContent).toBe("Refusing this order — the seller has not bound this process design in its member profile");
        expect(screen.queryByRole("button", { name: "approve the bond" })).toBeNull();
        expect(screen.queryByTestId("btn-counter-sign")).toBeNull();
        expect(m.flow.acceptOrder).not.toHaveBeenCalled();
    });

    it("the binding is read on the path the buyer signed for, and a bound seller is offered the approval", async () => {
        m.path = { status: "present", value: "batch" };
        m.search = await sealedLink(payload());
        render(<SignPage />);
        await flush();
        expect(m.bindingReads).toContain("batch");
        expect(screen.queryByTestId("sign-binding-refused")).toBeNull();
        expect(screen.getByRole("button", { name: "approve the bond" })).toBeTruthy();
    });

    it("terms that do not match the signed checkoutHash are offered no approval", async () => {
        m.search = await sealedLink(payload({ tamper: true }));
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-agreement-refused")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "approve the bond" })).toBeNull();
    });
});

describe("/sign — the seller's counter-signature and the flow's step", () => {
    async function reviewing(step: Step = "idle", error: string | null = null) {
        m.flow = { ...m.flow, step, error };
        m.search = await sealedLink(payload());
        return openSealed();
    }

    it("shows the seller the token, the payment and its own bond (twice the running total) before the wallet opens", async () => {
        await reviewing();
        expect(screen.getByTestId("sign-token").textContent).toBe(TOKEN);
        // payment 1000 and running total 1000 in a 6-decimal token named TKN
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
        expect(screen.getByTestId("sign-my-bond").textContent).toBe("0.002 TKN");
    });

    it("shows the buyer its own bond, twice the payment, in the same token", async () => {
        m.address = BUYER;
        const p = payload();
        const sellerSigned: CommitmentPayload = { ...p, buyerSig: undefined, sellerSig: SELLER_SIGNATURE };
        m.search = await sealedLink(sellerSigned);
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-my-bond").textContent).toBe("0.002 TKN");
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
    });

    it("no wallet, read present: a pasted order's token, payment and terms check show; only the counter-signature asks for a wallet", async () => {
        m.address = undefined;
        render(<SignPage />);
        fireEvent.change(screen.getByTestId("input-commitment-payload"), { target: { value: serializeCommitmentPayload(payload()) } });
        await act(async () => { fireEvent.click(screen.getByTestId("btn-parse-payload")); });
        await flush();
        expect(screen.getByTestId("sign-token").textContent).toBe(TOKEN);
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
        expect(screen.getByTestId("sign-agreement-verified")).toBeTruthy();
        // The one line that names the wallet is the signature's: the terms above it stand without one.
        expect(screen.getByText("Connect your wallet to counter-sign a commitment.")).toBeTruthy();
    });

    it("no wallet, or a wallet that is neither party: no bond row, never a zero bond", async () => {
        for (const address of [undefined, "0x00000000000000000000000000000000000000c9"] as const) {
            m.address = address as typeof m.address;
            const view = render(<SignPage />);
            fireEvent.change(screen.getByTestId("input-commitment-payload"), { target: { value: serializeCommitmentPayload(payload()) } });
            await act(async () => { fireEvent.click(screen.getByTestId("btn-parse-payload")); });
            await flush();
            expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
            expect(screen.queryByTestId("sign-my-bond")).toBeNull();
            view.unmount();
        }
    });

    it.each([
        ["the seller", SELLER, "sellerBond"],
        ["the buyer", BUYER, "buyerBond"],
    ] as const)("a sub-order: %s is shown the SDK's calculateBonds over the running total and the payment", async (_who, wallet, bond) => {
        m.address = wallet;
        // Earlier orders of the process committed 2000; this one pays 1000, so its running total is 3000.
        const p = payload({ processId: `0x${"5b".repeat(32)}` as Hex, runningTotal: 3000n });
        const awaiting: CommitmentPayload = wallet === BUYER ? { ...p, buyerSig: undefined, sellerSig: SELLER_SIGNATURE } : p;
        m.search = await sealedLink(awaiting);
        render(<SignPage />);
        await flush();
        const bonds = calculateBonds(3000n, 1000n);
        expect(bonds.sellerBond).not.toBe(bonds.buyerBond);
        expect(screen.getByTestId("sign-my-bond").textContent).toBe(`${tokenFigure(bonds[bond], 6)} TKN`);
    });

    it("counter-signs the parsed order with no funding leg", async () => {
        await reviewing();
        await act(async () => { fireEvent.click(screen.getByTestId("btn-counter-sign")); });
        // The order the seller counter-signs is the linked one, every signed field of it:
        // a different payment, running total or terms hash would be another commitment.
        const linked = payload();
        expect(m.flow.acceptOrder).toHaveBeenCalledWith(
            expect.objectContaining({ commitment: linked.commitment, buyerSig: linked.buyerSig }), undefined, { relay: null, ownPresentations: null });
    });

    it("counter-signs with the chosen funding token's leg once it is authorized", async () => {
        m.swap = { fundingToken: FUNDING_TOKEN, authorization: "ready" };
        await reviewing();
        await act(async () => { fireEvent.click(screen.getByTestId("btn-counter-sign")); });
        // Untouched, the margin is the venue's own, and the leg is quoted with it.
        expect(m.flow.acceptOrder).toHaveBeenCalledWith(expect.anything(), { inputToken: FUNDING_TOKEN, slippageBps: 100 }, { relay: null, ownPresentations: null });
    });

    it("counter-signs with the slippage margin the seller set in the chooser", async () => {
        m.swap = { fundingToken: FUNDING_TOKEN, authorization: "ready" };
        m.marginText = "2.5";
        await reviewing();
        await act(async () => { fireEvent.click(screen.getByTestId("btn-counter-sign")); });
        expect(m.flow.acceptOrder).toHaveBeenCalledWith(expect.anything(), { inputToken: FUNDING_TOKEN, slippageBps: 250 }, { relay: null, ownPresentations: null });
    });

    it("holds the counter-signature while the slippage margin is refused", async () => {
        m.swap = { fundingToken: FUNDING_TOKEN, authorization: "ready" };
        m.marginText = "11";
        await reviewing();
        const button = screen.getByTestId("btn-counter-sign") as HTMLButtonElement;
        expect(button.textContent).toBe("Fix the slippage margin first");
        expect(button.disabled).toBe(true);
    });

    it("holds the counter-signature while the chosen funding token still needs its authorization", async () => {
        m.swap = { fundingToken: FUNDING_TOKEN, authorization: "needed" };
        await reviewing();
        const button = screen.getByTestId("btn-counter-sign") as HTMLButtonElement;
        expect(button.textContent).toBe("Authorize the funding token first");
        expect(button.disabled).toBe(true);
    });

    it("signing and committing hold the button under their own words", async () => {
        const { unmount } = await reviewing("signing");
        expect((screen.getByTestId("btn-counter-sign") as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByTestId("btn-counter-sign").textContent).toBe("Signing…");
        unmount();
        await reviewing("committing");
        expect(screen.getByTestId("btn-counter-sign").textContent).toBe("Submitting…");
    });

    it("error shows the flow's message beside the review", async () => {
        await reviewing("error", "The relayed order's counterparty signature is missing or invalid — refusing to counter-sign.");
        expect(screen.getByTestId("sign-error").textContent).toBe("The relayed order's counterparty signature is missing or invalid — refusing to counter-sign.");
        expect(screen.getByTestId("btn-counter-sign")).toBeTruthy();
    });

    it("a countersigned offer the channel refused: the refusal, that nothing was returned and why, and never 'Offer returned to the buyer.'", async () => {
        const refusal = "No push channel is open between this wallet and the counterparty (no transport this site carries serves both, or the wallet has not been asked to sign yet), so nothing was sent.";
        m.flow = { ...m.flow, step: "error", error: refusal };
        const { buyerSig: _b, ...draft } = payload();
        m.search = await sealedLink(draft as CommitmentPayload);
        render(<SignPage />);
        await flush();
        expect(screen.getByTestId("sign-error").textContent).toBe(refusal);
        expect(screen.getByTestId("sign-offer-not-returned").textContent).toBe(
            "Nothing was returned to the buyer. A countersigned offer reaches the buyer only over a push channel, so it cannot be handed over by copying.",
        );
        expect(screen.queryByTestId("sign-offer-returned")).toBeNull();
        expect(document.body.textContent).not.toContain("Offer returned to the buyer.");
    });

    it("awaiting-buyer shows the returned offer in place of the review", async () => {
        await reviewing("awaiting-buyer");
        expect(screen.getByTestId("sign-offer-returned").textContent).toBe("Offer returned to the buyer.");
        expect(screen.queryByText("Order Commitment")).toBeNull();
    });

    it("done shows the submitted commitment in place of the review", async () => {
        await reviewing("done");
        expect(screen.getByText("Commitment submitted on-chain.")).toBeTruthy();
        expect(screen.queryByText("Order Commitment")).toBeNull();
        expect(screen.queryByTestId("btn-counter-sign")).toBeNull();
    });
});

// A payload that carries both signatures is submitted from this page. On the
// direct path the submit is FigaroCore's `commit`, and its gas cost shows
// beside the button before the click; on the batch path the relay takes the
// order and whoever submits the batch pays its gas, so nothing shows.
describe("/sign — the gas cost of submitting a fully signed order", () => {
    type Estimated = { address: string; functionName: string; args: readonly unknown[]; account: string };
    let estimated: Estimated[] = [];

    async function openSigned() {
        estimated = priceGas(90_000n);
        m.search = await sealedLink({ ...payload(), sellerSig: SELLER_SIGNATURE });
        render(<SignPage />);
        await flush();
        await flush();
        await flush();
    }

    it("on the direct path, shows the estimate for FigaroCore's commit with both signatures, sent from this wallet", async () => {
        await openSigned();
        expect(screen.getByTestId("btn-broadcast")).toBeTruthy();
        expect((await screen.findByTestId("sign-broadcast-gas-cost-figure")).textContent).toBe("0.00018");
        expect(estimated).toHaveLength(1);
        expect(estimated[0]).toMatchObject({
            address: "0x1111111111111111111111111111111111111111",
            functionName: "commit",
            account: SELLER,
        });
        expect(estimated[0].args.slice(1)).toEqual([OTHER_SIGNATURE, SELLER_SIGNATURE]);
    });

    it("on the batch path, shows no gas cost and reads none", async () => {
        m.path = { status: "present", value: "batch" };
        await openSigned();
        expect(screen.queryByTestId("sign-broadcast-gas-cost")).toBeNull();
        expect(screen.queryByTestId("sign-broadcast-gas-cost-reading")).toBeNull();
        expect(estimated).toHaveLength(0);
    });
});

// A fully signed order read on /sign is sent through the one commit act
// (`useCommitActReads`), as `/orders` sends it: the deadline is held against
// the chain's latest block, and the sender's own bond is approved after the
// flow's confirm (`beforeBroadcast`). The Core refuses a commitment past its
// deadline and one whose bond it cannot pull, so the page offers neither.
describe("/sign — sending a fully signed order checks what /orders checks", () => {
    async function openSigned(order: CommitmentPayload = { ...payload(), sellerSig: SELLER_SIGNATURE }) {
        m.search = await sealedLink(order);
        render(<SignPage />);
        await flush();
        await flush();
    }
    afterEach(() => { m.block = { timestamp: 1_000_000_000n }; m.allowanceCovers = true; });

    it("is not offered past the deadline by the chain's time, and the page says the order can no longer be sent", async () => {
        m.block = { timestamp: payload().commitment.commitDeadline + 1n };
        await openSigned();
        expect(screen.queryByTestId("btn-broadcast")).toBeNull();
        expect(screen.getByTestId("sign-send-expired").textContent).toBe(DEADLINE_PASSED_TEXT);
    });

    it("is not offered while the chain's time cannot be read", async () => {
        m.block = null;
        await openSigned();
        expect(screen.queryByTestId("btn-broadcast")).toBeNull();
        expect(screen.getByTestId("sign-send-time-unread")).toBeTruthy();
    });

    it("hands the flow the sender's own bond approval, which approves a short allowance to the Core before the broadcast", async () => {
        m.allowanceCovers = false;
        m.commits = [];
        m.approved = [];
        await openSigned();
        fireEvent.click(screen.getByTestId("btn-broadcast"));
        await flush();
        expect(m.commits).toHaveLength(1);
        expect(m.commits[0].opts.relay).toBeNull();
        // Nothing is approved by the click: the flow runs the step after its confirm.
        expect(m.approved).toEqual([]);
        void m.commits[0].opts.beforeBroadcast!();
        expect(m.approved).toEqual([{
            amount: calculateBonds(1000n, 1000n).sellerBond,
            owner: SELLER,
            spender: "0x1111111111111111111111111111111111111111",
        }]);
    });

    it("with an allowance that covers the bond, the step approves nothing and resolves", async () => {
        m.commits = [];
        m.approved = [];
        await openSigned();
        fireEvent.click(screen.getByTestId("btn-broadcast"));
        await flush();
        await expect(m.commits[0].opts.beforeBroadcast!()).resolves.toBeUndefined();
        expect(m.approved).toEqual([]);
    });

    // An order still awaiting this wallet's signature approves its bond in a
    // step of its own, before the signature. Past the deadline the Core
    // refuses the commit, so an approval sent then is gas paid for nothing:
    // the step and the counter-signature are held to the same block.
    it.each([
        ["a buyer-signed order", () => payload()],
        ["a draft", () => { const { buyerSig: _b, ...draft } = payload(); return draft as CommitmentPayload; }],
    ])("%s awaiting this wallet's signature, past the deadline: no bond approval and no counter-signature is offered, and the page says why", async (_name, order) => {
        m.block = { timestamp: payload().commitment.commitDeadline + 1n };
        m.approved = [];
        await openSigned(order());
        expect(screen.queryByRole("button", { name: "approve the bond" })).toBeNull();
        expect(screen.getByTestId("sign-counter-sign-expired").textContent).toBe(DEADLINE_PASSED_TEXT);
        expect(screen.queryByTestId("btn-counter-sign")).toBeNull();
        expect(screen.queryByTestId("btn-counter-sign-return")).toBeNull();
        expect(m.approved).toEqual([]);
    });

    it("an order awaiting this wallet's signature, with the chain's time unread: no bond approval is offered until it is read", async () => {
        m.block = null;
        await openSigned(payload());
        expect(screen.queryByRole("button", { name: "approve the bond" })).toBeNull();
        expect(screen.getByTestId("sign-counter-sign-time-unread")).toBeTruthy();
    });

    it("an order awaiting this wallet's signature, before the deadline: the bond approval is offered and no hold line shows", async () => {
        await openSigned(payload());
        expect(screen.getByRole("button", { name: "approve the bond" })).toBeTruthy();
        expect(screen.queryByTestId("sign-counter-sign-expired")).toBeNull();
        expect(screen.queryByTestId("sign-counter-sign-time-unread")).toBeNull();
    });
});

// Counter-sign & submit: the commit exists only once this wallet has signed,
// so the flow holds it (`broadcastCall`) while the wallet asks to send it, and
// the page shows that call's gas cost then, and none before.
describe("/sign — the gas cost of the counter-sign's commit, while the wallet asks", () => {
    const CALL = {
        address: "0x1111111111111111111111111111111111111111", abi: [], functionName: "commit",
        args: ["0xc0", OTHER_SIGNATURE, SELLER_SIGNATURE], account: SELLER,
    };
    let estimated: unknown[] = [];

    async function sending(estimate: () => Promise<bigint>, broadcastCall: unknown) {
        estimated = priceGas(estimate);
        m.flow = { ...m.flow, step: "committing", broadcastCall };
        m.search = await sealedLink(payload());
        render(<SignPage />);
        await flush();
        await flush();
        await flush();
    }

    it("shows the estimate for the call the flow is sending", async () => {
        await sending(async () => 90_000n, CALL);
        expect((await screen.findByTestId("sign-accept-broadcast-gas-cost-figure")).textContent).toBe("0.00018");
        expect(estimated).toEqual([expect.objectContaining({ functionName: "commit", args: CALL.args, account: SELLER })]);
    });

    it("shows nothing when the estimate fails", async () => {
        await sending(async () => { throw new Error("execution reverted"); }, CALL);
        await flush();
        expect(screen.queryByTestId("sign-accept-broadcast-gas-cost")).toBeNull();
        expect(screen.queryByTestId("sign-accept-broadcast-gas-cost-reading")).toBeNull();
    });

    it("shows nothing, and reads nothing, while the flow sends no call", async () => {
        await sending(async () => 90_000n, null);
        expect(screen.queryByTestId("sign-accept-broadcast-gas-cost")).toBeNull();
        expect(estimated).toEqual([]);
    });
});

describe("/sign — an order sealed to this wallet's sealing key", () => {
    const sellerKey = generateOrderKeypair();
    const keepSellerKey = () => keepSealingKey({ address: SELLER, chainId: 31337 }, { publicKeyHex: sellerKey.publicKeyHex, privateKeyHex: sellerKey.privateKeyHex });
    async function sealedText(order: CommitmentPayload, reply?: Awaited<ReturnType<typeof signReplyKey>>): Promise<string> {
        return orderLinkText(await prepareOrder({
            payload: order, recipientAddress: SELLER, orderId: commitmentOrderHash(order.commitment, 31337), chainId: 31337,
            readKey: async () => signedKeyRead(SELLER, sellerKey.publicKeyHex),
            ...(reply ? { reply } : {}),
        }));
    }

    it("a sealed order in the link opens with the key this browser keeps, and its terms check as the unsealed order's", async () => {
        keepSellerKey();
        const text = await sealedText(payload());
        expect(text).not.toContain("item-1");
        m.search = `payload=${encodeURIComponent(text)}`;
        render(<SignPage />);
        await flush();
        await flush();
        expect(screen.getByTestId("sign-agreement-verified")).toBeTruthy();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
    });

    it("with no key kept in this browser, the page says so and shows no terms", async () => {
        const text = await sealedText(payload());
        m.search = `payload=${encodeURIComponent(text)}`;
        render(<SignPage />);
        await flush();
        expect((await screen.findByTestId("parse-error")).textContent).toBe(
            `This browser keeps no sealing key that opens this order for ${SELLER}. Import the keys you exported from your member profile's Agents page, or connect the wallet the order is sealed to.`,
        );
        expect(screen.queryByTestId("sign-payment")).toBeNull();
    });

    it("with no wallet connected, the page says a sealed order opens only for the wallet it is sealed to", async () => {
        keepSellerKey();
        m.address = undefined;
        const text = await sealedText(payload());
        m.search = `payload=${encodeURIComponent(text)}`;
        render(<SignPage />);
        await flush();
        expect((await screen.findByTestId("parse-error")).textContent).toBe(
            "This order is sealed to a member's sealing key. Connect the wallet it is sealed to, in the browser that keeps that key, to open it.",
        );
    });

    it("a sealed order linked before the wallet connects opens when the wallet it is sealed to connects", async () => {
        keepSellerKey();
        m.address = undefined;
        const text = await sealedText(payload());
        m.search = `payload=${encodeURIComponent(text)}`;
        const { rerender } = render(<SignPage />);
        await flush();
        expect((await screen.findByTestId("parse-error")).textContent).toContain("Connect the wallet it is sealed to");
        m.address = SELLER;
        rerender(<SignPage />);
        await flush();
        await flush();
        expect(screen.getByTestId("sign-agreement-verified")).toBeTruthy();
        expect(screen.queryByTestId("parse-error")).toBeNull();
    });
});

describe("/sign — where the answer to a draft goes", () => {
    const BUYER_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[1]);
    const draft = () => { const { buyerSig: _b, ...d } = payload(); return d as CommitmentPayload; };
    async function answering(search: string) {
        m.search = search;
        const view = await openSealed();
        await flush();
        return view;
    }

    it("the buyer publishes no key and signed none: no answer is signed or sent, the page offers no other way, and it goes once the buyer publishes one", async () => {
        await answering(await sealedLink(draft()));
        const notice = await screen.findByTestId("answer-destination");
        expect(notice.getAttribute("data-destination")).toBe("no-key");
        expect(notice.textContent).toContain("must publish its sealing key in its member profile first.");
        expect(screen.getByTestId("btn-counter-sign-return")).toBeDisabled();
        expect(screen.queryByRole("checkbox")).toBeNull();
        expect(m.counterSign).not.toHaveBeenCalled();
        // The buyer publishes its key; a read again finds it, and the answer goes sealed.
        m.buyerProfile = "with-key";
        m.buyerKey = generateOrderKeypair().publicKeyHex;
        fireEvent.click(screen.getByTestId("answer-destination-retry"));
        await vi.waitFor(() => expect(screen.getByTestId("answer-destination").getAttribute("data-destination")).toBe("profile-key"));
        await act(async () => { fireEvent.click(screen.getByTestId("btn-counter-sign-return")); });
        expect(m.counterSign).toHaveBeenCalledTimes(1);
    });

    it("the buyer publishes a key: the answer goes sealed to it", async () => {
        m.buyerProfile = "with-key";
        m.buyerKey = generateOrderKeypair().publicKeyHex;
        await answering(await sealedLink(draft()));
        await vi.waitFor(() => expect(screen.getByTestId("answer-destination").getAttribute("data-destination")).toBe("profile-key"));
        expect(screen.getByTestId("answer-destination").textContent).toContain("published sealing key");
        await act(async () => { fireEvent.click(screen.getByTestId("btn-counter-sign-return")); });
        // No presentation is attached to this answer.
        expect((m.counterSign as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBeNull();
    });

    it("the buyer's profile cannot be read: never no key; nothing is answered, and a retry reads again", async () => {
        m.buyerProfile = "failed";
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await answering(await sealedLink(draft()));
        await vi.waitFor(() => expect(screen.getByTestId("answer-destination").getAttribute("data-destination")).toBe("failed"));
        expect(screen.getByTestId("btn-counter-sign-return")).toBeDisabled();
        m.buyerProfile = "absent";
        fireEvent.click(screen.getByTestId("answer-destination-retry"));
        await vi.waitFor(() => expect(screen.getByTestId("answer-destination").getAttribute("data-destination")).toBe("no-key"));
    });

    it("a sealed draft carrying the buyer's signed reply key: the answer goes to that key, though the buyer publishes none", async () => {
        const sellerKey = generateOrderKeypair();
        keepSealingKey({ address: SELLER, chainId: 31337 }, { publicKeyHex: sellerKey.publicKeyHex, privateKeyHex: sellerKey.privateKeyHex });
        const d = draft();
        // The buyer's side, in its own browser: it signs its reply key.
        const reply = await signReplyKey({
            payload: d, holder: { address: BUYER, chainId: 31337 }, recipientAddress: SELLER,
            signer: { sign: (typedData) => BUYER_ACCOUNT.signTypedData(typedData as Parameters<typeof BUYER_ACCOUNT.signTypedData>[0]) },
        });
        const text = orderLinkText(await prepareOrder({
            payload: d, recipientAddress: SELLER, orderId: commitmentOrderHash(d.commitment, 31337), chainId: 31337,
            readKey: async () => signedKeyRead(SELLER, sellerKey.publicKeyHex), reply,
        }));
        await answering(`payload=${encodeURIComponent(text)}`);
        await vi.waitFor(() => expect(screen.getByTestId("answer-destination").getAttribute("data-destination")).toBe("reply-key"));
        expect(screen.getByTestId("btn-counter-sign-return")).toBeEnabled();
    });
});

describe("/sign — a link carries a sealed order only", () => {
    // Mutation caught: dropping the `sealedMessageFromText` check in the
    // link effect of `app/(app)/sign/page.tsx` reads the unsealed order and
    // shows its terms.
    it("an unsealed order in the link is refused: nothing of it is read, and the paste box stays empty", async () => {
        m.search = `payload=${encodeURIComponent(serializeCommitmentPayload(payload()))}`;
        render(<SignPage />);
        await flush();
        await flush();
        expect(screen.getByTestId("parse-error").textContent).toBe(
            "This link carries an order that is not sealed, so this page does not read it. A link carries only an order sealed to your wallet's published sealing key: ask the sender to send it again sealed.",
        );
        expect(screen.queryByTestId("sign-payment")).toBeNull();
        expect((screen.getByTestId("input-commitment-payload") as HTMLTextAreaElement).value).toBe("");
    });
});

describe("/sign — a race draft in its public form", () => {
    const PRIVATE = dropOffClause("test-sign-drop-off");

    beforeAll(async () => {
        await loadPinnedBesideFiles({ "mem://sign-drop-off": PRIVATE });
    });
    beforeEach(() => {
        m.buyerProfile = "with-key";
        m.buyerKey = generateOrderKeypair().publicKeyHex;
    });

    /** The draft whole (no signature), and the same draft in its public form:
     *  the private clause withheld, the commitment unchanged. */
    function drafts(opts: { quote?: boolean } = {}): { whole: CommitmentPayload; publicDraft: CommitmentPayload } {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, {
            [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: "1000" }] },
            [PRIVATE.clauseKey]: { place: SECRET, blinding: `0x${"5c".repeat(32)}` },
        }, specSource());
        const commitment: Commitment = {
            processId: `0x${"00".repeat(32)}` as Hex, buyer: BUYER, seller: SELLER, token: TOKEN,
            payment: 1000n, runningTotal: 1000n, checkoutHash: computeCheckoutHash(agreement), salt: 1n, commitDeadline: 9_999_999_999n,
        };
        const quoteRequest = opts.quote ? { quoteRequest: { pricedFields: [] } } : {};
        const whole: CommitmentPayload = { commitment, agreement, ...quoteRequest };
        const publicDraft: CommitmentPayload = { ...whole, agreement: publicForm(agreement, specSource()) };
        return { whole, publicDraft };
    }

    async function opened(search: string) {
        m.search = search;
        const view = render(<SignPage />);
        await flush();
        await flush();
        await flush();
        await vi.waitFor(() => expect(screen.getByTestId("answer-destination").getAttribute("data-destination")).toBe("profile-key"));
        return view;
    }

    // Mutation caught: removing the public-form answer block of the page
    // leaves no act for a public form (the approval and the counter-sign
    // are never offered for it).
    it("is answered unsigned: an answer act, no bond approval and no counter-signature", async () => {
        const { publicDraft } = drafts();
        expect(JSON.stringify(publicDraft.agreement)).not.toContain(SECRET);
        await opened(await sealedLink(publicDraft));
        expect(screen.queryByRole("button", { name: "approve the bond" })).toBeNull();
        expect(screen.queryByTestId("btn-counter-sign-return")).toBeNull();
        expect(screen.queryByTestId("quote-price-input")).toBeNull();
        await act(async () => { fireEvent.click(screen.getByTestId("btn-answer-return")); });
        expect(m.answer).toHaveBeenCalledTimes(1);
        const [sent, figure] = (m.answer as ReturnType<typeof vi.fn>).mock.calls[0]!;
        expect((sent as CommitmentPayload).commitment).toEqual(publicDraft.commitment);
        expect(figure).toBeUndefined();
    });

    // Mutation caught: answering a quote request with no figure (passing
    // `undefined` in place of the parsed price) fails the figure assertion.
    it("a quote request in its public form asks for a figure first, and answers with it", async () => {
        const { publicDraft } = drafts({ quote: true });
        await opened(await sealedLink(publicDraft));
        const act_ = screen.getByTestId("btn-answer-return");
        expect(act_).toBeDisabled();
        fireEvent.change(screen.getByTestId("quote-price-input"), { target: { value: "0.0008" } });
        expect(act_).toBeEnabled();
        await act(async () => { fireEvent.click(act_); });
        expect((m.answer as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBe(800n);
    });

    it("a price that is no amount is refused in words, and no answer can be sent", async () => {
        const { publicDraft } = drafts({ quote: true });
        await opened(await sealedLink(publicDraft));
        for (const typed of ["abc", "0", "0.0000001"]) {
            fireEvent.change(screen.getByTestId("quote-price-input"), { target: { value: typed } });
            expect(screen.getByTestId("quote-price-invalid").textContent).toContain("Enter an amount above zero");
            expect(screen.getByTestId("btn-answer-return")).toBeDisabled();
        }
        fireEvent.change(screen.getByTestId("quote-price-input"), { target: { value: "0.0008" } });
        expect(screen.queryByTestId("quote-price-invalid")).toBeNull();
    });

    it("'Start over' forgets the price the seller typed, so the next quote request asks for it again", async () => {
        const { publicDraft } = drafts({ quote: true });
        const orderId = commitmentOrderHash(publicDraft.commitment, 31337);
        m.inbox = { entries: [{ payload: publicDraft, json: serializeCommitmentPayload(publicDraft), orderId, witnessed: false }], status: "listening", error: null, unopenedSealed: [] };
        await opened("");
        fireEvent.change(screen.getByTestId("quote-price-input"), { target: { value: "0.0008" } });
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Start over/ })); });

        // The page listens again and reads the channel's order afresh.
        await flush();
        await flush();
        await vi.waitFor(() => expect((screen.getByTestId("quote-price-input") as HTMLInputElement).value).toBe(""));
        expect(screen.getByTestId("btn-answer-return")).toBeDisabled();
    });

    // Mutations caught: not clearing the answered order (the page stops
    // listening), not skipping the answered public form (it loads again
    // from the inbox), and keying what was answered by the order id alone
    // (the whole draft under the same order id is skipped).
    it("after the answer it listens again, skips the public form it answered, and reads the whole draft that follows under the same order id", async () => {
        const { whole, publicDraft } = drafts();
        const view = await opened(await sealedLink(publicDraft));
        await act(async () => { fireEvent.click(screen.getByTestId("btn-answer-return")); });
        await flush();
        expect(screen.getByTestId("sign-answered").textContent).toContain("This page keeps listening.");
        expect(screen.getByTestId("commitment-channel-status").textContent).toBe("Listening for incoming commitment payloads on your wallet's message channel…");

        // The public form reaches the inbox again: it is skipped.
        const orderId = commitmentOrderHash(publicDraft.commitment, 31337);
        m.inbox = { entries: [{ payload: publicDraft, json: serializeCommitmentPayload(publicDraft), orderId, witnessed: false }], status: "listening", error: null, unopenedSealed: [] };
        view.rerender(<SignPage />);
        await flush();
        expect(screen.queryByTestId("sign-public-form")).toBeNull();
        expect(screen.queryByTestId("sign-payment")).toBeNull();

        // The buyer picked this wallet: the whole draft arrives under the same order id.
        m.inbox = {
            entries: [
                { payload: publicDraft, json: serializeCommitmentPayload(publicDraft), orderId, witnessed: false },
                { payload: whole, json: serializeCommitmentPayload(whole), orderId, witnessed: false },
            ],
            status: "listening", error: null, unopenedSealed: [],
        };
        view.rerender(<SignPage />);
        await flush();
        await flush();
        await flush();
        expect(screen.getByTestId("sign-payment").textContent).toBe("0.001 TKN");
        expect(screen.queryByTestId("sign-public-form")).toBeNull();
        expect(screen.getByRole("button", { name: "approve the bond" })).toBeTruthy();
    });
});
