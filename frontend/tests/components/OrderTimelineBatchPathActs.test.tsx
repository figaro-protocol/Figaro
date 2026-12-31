/**
 * The order page (`/orders/view`) on the batch path: each party is offered
 * its acts once a relay that passes the check against the chain is known, and
 * each act is signed under the batch verifier's EIP-712 domain and sent to
 * that relay. Nothing is written to the chain. With no relay that passes, the
 * page states that it sends nothing, names each relay that failed and why,
 * and offers no act.
 *
 * The logs are the bytes a node returns, read through the real indexer, the
 * real order hooks, the real process model (`deriveProcessModelFromRuntime`),
 * the real executors (`createCapabilityExecutors`), the real attestation
 * submitter (`useAttestationCoordinatorActions`), the real relay transport
 * (`useCheckedRelay`, `checkRelay`, `useRelayActions`, `SequencerClient`) and
 * the real page. The path is derived from the emitter of the order events,
 * never stored. Stood in for: the event cache's network call, the relay's
 * HTTP answers (`fetch`), the wallet's signature and writes, the verifier's
 * `programVKey` read, the token's metadata, the agreement read, the profile
 * read, the witness pin and the direct path's resolve.
 *
 * Proves, on the batch path: the buyer of an open process is offered its
 * resolve and its attestation, signs each under the verifier's domain, sends
 * each to the relay and writes nothing to the chain; the seller signs its
 * attestation the same way; a relay whose verifier or key differs from the
 * chain's is not offered, its reason is stated, and the stated line shows; a
 * visitor reads no act and no line. On the direct path, and on a deployment
 * with no batch verifier: each party sees its acts, and no relay is read;
 * the buyer's resolve hands the Core each order's commitment, and its
 * attestation is written to the coordinator with the order, the leaf and
 * the proof.
 * While the order read is in flight, the page offers no act and no line.
 *
 * The page hands each panel a clause declares (`AddressDetailPanel`,
 * `ContentDeliveryPanel`) the path it derived: on a batched order each panel
 * shows the line that says it offers no send, on a direct order neither does.
 * Mutation caught: dropping `path={order.path}` where the page mounts the
 * panels, or `path={path}` in `OrderInteractionSurfaces`.
 *
 * Does not prove: that a panel told its order is on the batch path offers no
 * send once the counterparty's key is known, which is
 * `CeremonyPanelsRoundTrip.test.tsx`'s; the browser run against a real relay
 * is `relay-transport.devnet.spec.ts`.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/orderPageReads";
import "../support/orderPageNothingFiled";
import { BUYER, COORDINATOR, CORE, ORDER, PROCESS, RETIRED_VERIFIER, SELLER, SELLER_2, VERIFIER } from "../support/parties";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { emitsFrom } from "../support/historyViewMock";
import { statusBody, stubRelayFetch } from "../support/batchPaymentMock";
import { decodeEventLog } from "viem";
import { EV_ORDER_COMMITTED, PROVENANCE_LEAF_KEY, buildProvenanceInclusionProof, provenanceContentRef, type Agreement } from "@figaro-protocol/sdk";
import { orderCommittedLog, orderResolvedLog, processResolvedLog, word, type FixtureLog } from "../lib/__fixtures__/coreLogs";

const { cachedGetLogsMock, account, contracts, held, agreements, VKEY, CLIENT, signTypedDataMock, writeContractMock, resolveDirectMock } = vi.hoisted(() => ({
    cachedGetLogsMock: vi.fn(),
    account: { address: "0x00000000000000000000000000000000000000b1" as `0x${string}` | undefined },
    contracts: { core: "0x1111111111111111111111111111111111111111", batchVerifier: "0x2222222222222222222222222222222222222222" },
    // The verifier the order's hash names as its holder; null reads as the
    // live one. The hashes here are labels, so the test names the holder.
    held: { by: null as `0x${string}` | null },
    agreements: new Map<string, unknown>(),
    VKEY: `0x${"5a".repeat(32)}` as `0x${string}`,
    CLIENT: {
        chain: { id: 31337 },
        readContract: vi.fn(async () => `0x${"5a".repeat(32)}`),
        // A direct-path write is simulated, sent, then read back as mined.
        simulateContract: vi.fn(async () => ({})),
        waitForTransactionReceipt: vi.fn(async () => ({ status: "success" })),
    },
    signTypedDataMock: vi.fn(async () => `0x${"ab".repeat(32)}${"cd".repeat(32)}1b`),
    writeContractMock: vi.fn(),
    resolveDirectMock: vi.fn(),
}));

vi.mock("wagmi", async () => (await import("../support/orderPageChain")).orderPageWagmiMock(() => account.address, () => CLIENT, {
    useWriteContract: () => ({ writeContractAsync: writeContractMock, data: undefined, isPending: false }),
    useSignTypedData: () => ({ signTypedDataAsync: signTypedDataMock }),
}));
// No new head arrives: the order watcher scans once, at mount.
vi.mock("@/lib/core/eventCache", async () => (await import("../support/historyViewMock")).scanOnceCacheMock((...args: unknown[]) => cachedGetLogsMock(...args)));
// The order hashes here are labels, not the hashes of the rows' fields; the
// check that a row hashes to its order hash is `committedRowCommitment.test.ts`'s.
vi.mock("@/lib/core/signedCommitment", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/signedCommitment")>();
    return {
        ...actual,
        committedRowCommitment: (
            { orderHash: _orderHash, ...c }: Parameters<typeof actual.committedRowCommitment>[0],
            chainId: number,
            path: Parameters<typeof actual.committedRowCommitment>[2],
        ) => actual.restoreSignedProcessId(c, chainId, path),
        rowContract: (_row: unknown, _chainId: number, path: Parameters<typeof actual.rowContract>[2]) =>
            (path === "batch" ? held.by ?? actual.pathContract("batch") : actual.pathContract(path)),
    };
});
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: contracts, batchVerifier: () => (contracts.batchVerifier || null), coordinator: () => COORDINATOR }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));

// The order's agreement, as its party holds it: one committed clause no spec
// source has loaded, and the provenance leaf naming its process design.
vi.mock("@/hooks/useProcessAgreements", () => ({ useProcessAgreements: () => agreements }));
vi.mock("@/lib/core/agreementFetch", () => ({
    fetchAgreement: async (hash: string) => (agreements.has(hash) ? { status: "present", value: agreements.get(hash) } : { status: "absent" }),
}));
vi.mock("@/lib/core/witnessContent", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/witnessContent")>()),
    publishWitnessContent: async () => undefined,
}));
// A party's profile names a relay only where a test lists one; else the
// wallet's own setting does.
const profileRelays = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@/lib/registries/profileFetcher", () => ({
    profileReaderForChain: () => async (party: string) => {
        const i = ([BUYER, SELLER] as string[]).indexOf(party.toLowerCase());
        const url = profileRelays.urls[i];
        return url ? { name: "Party", services: { relay: url } } : null;
    },
}));
vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));

// The direct path's writes: never reached on the batch path.
vi.mock("@/lib/core/useFigaroActions", () => ({ useFigaroActions: () => ({ resolveProcess: resolveDirectMock, hash: undefined, isPending: false }) }));

// The panels' channel: opened by a party's panel, never sent on here.
vi.mock("@/lib/data/handoff/channel", async () => {
    const { createMockChannel } = await import("@/lib/data/handoff/mockChannel");
    return { getHandoffChannel: async (address: string) => createMockChannel(address) };
});

import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";

const CHECKOUT = word(0xc4ec);
const RELAY = "http://relay.test";
const AGREEMENT: Agreement = {
    version: "a1",
    buyer: BUYER,
    seller: SELLER,
    clauses: [{ clause: `0x${"01".repeat(32)}`, data: { note: "committed" } }],
    provenance: { agreementHash: `0x${"0a".repeat(32)}`, processDesignHash: `0x${"0d".repeat(32)}` },
};

/** The relay's HTTP answers: its status names `identity`, each submission is
 *  admitted under the next operation id. Every request is kept. */
let relaySent: Array<{ url: string; body: unknown }> = [];
function relayAnswers(identity: { batch_verifier: string; program_vkey: string; browser_submit_origins?: string[] }) {
    let next = 41;
    stubRelayFetch({
        status: () => statusBody({ ...identity, state_root: word(1) }),
        other: () => new Response(JSON.stringify({ id: next++ }), { status: 200 }),
        sent: (url, init) => { relaySent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined }); },
    });
}

/** A log as a node's decoded answer carries it: its raw bytes and its args. */
function decoded(log: FixtureLog): FixtureLog & { args: Record<string, unknown> } {
    const { args } = decodeEventLog({ abi: [EV_ORDER_COMMITTED], topics: log.topics as [`0x${string}`], data: log.data as `0x${string}` });
    return { ...log, args: args as Record<string, unknown> };
}

function committedAt(emitter: string) {
    return decoded(orderCommittedLog({ address: emitter, blockNumber: 4n, orderHash: ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, payment: 300n, checkoutHash: CHECKOUT }));
}

/** A second order of the process, after the first: a payment of 200, so a
 *  running total of 500, which differs from its payment. */
const ORDER_2 = word(0x0bd2);
function secondCommittedAt(emitter: string) {
    return decoded(orderCommittedLog({ address: emitter, blockNumber: 5n, orderHash: ORDER_2, processId: PROCESS, buyer: BUYER, seller: SELLER_2, payment: 200n, runningTotal: 500n, checkoutHash: CHECKOUT }));
}

/** Renders the page for `wallet` over an open order `emitter` emitted, and waits for the read. */
async function openOrderAs(wallet: `0x${string}`, emitter: string, withSecondOrder = false) {
    account.address = wallet;
    emitsFrom(cachedGetLogsMock, emitter, { OrderCommitted: withSecondOrder ? [committedAt(emitter), secondCommittedAt(emitter)] : [committedAt(emitter)] });
    render(<OrderTimelineView processId={PROCESS} />);
    const pills = await screen.findAllByTestId("order-status-pill", {}, { timeout: 5000 });
    expect(pills.map((p) => p.textContent)).toEqual(["Active"]);
}

/** The kinds of operation the relay was sent, in order. */
const submittedKinds = () => relaySent
    .filter((r) => r.url === `${RELAY}/submit`)
    .map((r) => Object.keys((r.body as { operation: Record<string, unknown> }).operation)[0]);

/** Every typed-data signature's verifying contract and primary type. */
const signedFor = () => signTypedDataMock.mock.calls.map((call) => {
    const arg = (call as unknown[])[0] as { domain: { verifyingContract: string }; primaryType: string };
    return { verifyingContract: arg.domain.verifyingContract.toLowerCase(), primaryType: arg.primaryType };
});

beforeEach(() => {
    cachedGetLogsMock.mockReset();
    signTypedDataMock.mockClear();
    writeContractMock.mockClear();
    resolveDirectMock.mockClear();
    relaySent = [];
    profileRelays.urls = [];
    contracts.core = CORE;
    contracts.batchVerifier = VERIFIER;
    held.by = null;
    agreements.clear();
    agreements.set(CHECKOUT, AGREEMENT);
    window.localStorage.setItem("figaro-relay-url", RELAY);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    relayAnswers({ batch_verifier: VERIFIER, program_vkey: VKEY });
});

afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("/orders/view on the batch path (useRelayActions), with a relay that passes the check", () => {
    it("the buyer resolves: signed for the verifier, sent to the relay, nothing written to the chain", async () => {
        await openOrderAs(BUYER, VERIFIER, true);
        await screen.findByTestId("order-relay-in-use");
        fireEvent.click(await screen.findByTestId("capability-execute-resolve-process"));
        await waitFor(() => expect(submittedKinds()).toEqual(["Resolve"]));
        expect(signedFor()).toEqual([{ verifyingContract: VERIFIER, primaryType: "ResolveProcess" }]);
        // The buyer authorizes the resolve of this process at its running
        // total, the last order's (300 + 200), and nothing else.
        const signedMessage = ((signTypedDataMock.mock.calls[0] as unknown[])[0] as { message: Record<string, unknown> }).message;
        expect(signedMessage).toEqual({ processId: PROCESS, runningTotal: 500n });
        expect(resolveDirectMock).not.toHaveBeenCalled();
        expect(writeContractMock).not.toHaveBeenCalled();
        const receipt = await screen.findByTestId("order-relay-receipt");
        expect(receipt.textContent).toContain(`The relay ${RELAY} answered this resolve with operation 41`);
        expect(receipt.textContent).toContain("It is not on the chain yet");
        expect(receipt.textContent).toContain("sign the act again here and send it through another relay");
        expect(screen.queryByTestId("order-relay-none")).toBeNull();
    });

    it("a process the live verifier holds carries no notice of a replaced verifier", async () => {
        await openOrderAs(BUYER, VERIFIER);
        expect(screen.queryByTestId("order-replaced-verifier-notice")).toBeNull();
    });

    it("the buyer attests the provenance leaf: signed for the verifier, sent to the relay, nothing written to the chain", async () => {
        await openOrderAs(BUYER, VERIFIER);
        fireEvent.click(await screen.findByTestId("capability-execute-reassert-committed-clauses"));
        fireEvent.click(await screen.findByTestId("capability-execute-reassert-provenance-leaf"));
        await waitFor(() => expect(submittedKinds()).toEqual(["AttestAsBuyer"]));
        expect(signedFor()).toEqual([{ verifyingContract: VERIFIER, primaryType: "AttestBuyer" }]);
        expect(writeContractMock).not.toHaveBeenCalled();
        await screen.findByTestId("order-relay-receipt");
    });

    it("the seller is offered its attestation and no resolve, through the same relay", async () => {
        await openOrderAs(SELLER, VERIFIER);
        await screen.findByTestId("order-relay-in-use");
        await screen.findByTestId("capability-reassert-committed-clauses");
        expect(screen.queryByTestId("capability-resolve-process")).toBeNull();
        expect(screen.queryByTestId("order-relay-none")).toBeNull();
    });

    it("the seller of a resolved batched order is still offered the payout split, and no relay is shown", async () => {
        account.address = SELLER;
        emitsFrom(cachedGetLogsMock, VERIFIER, {
            OrderCommitted: [committedAt(VERIFIER)],
            OrderResolved: [orderResolvedLog({ address: VERIFIER, blockNumber: 9n, orderHash: ORDER, processId: PROCESS, sellerPayout: 30n, buyerPayout: 10n })],
            ProcessResolved: [processResolvedLog({ address: VERIFIER, blockNumber: 9n, processId: PROCESS, buyer: BUYER })],
        });
        render(<OrderTimelineView processId={PROCESS} />);
        const pill = await screen.findByTestId("order-status-pill", {}, { timeout: 5000 });
        await waitFor(() => expect(pill.textContent).toBe("Completed"));
        await screen.findByTestId("payout-routing");
        expect(screen.queryByTestId("order-relay-panel")).toBeNull();
    });

    it("a visitor with no wallet reads the batched order, no act and no relay", async () => {
        account.address = undefined;
        emitsFrom(cachedGetLogsMock, VERIFIER, { OrderCommitted: [committedAt(VERIFIER)] });
        render(<OrderTimelineView processId={PROCESS} />);
        await screen.findByTestId("order-status-pill", {}, { timeout: 5000 });
        expect(screen.queryByTestId("order-relay-panel")).toBeNull();
        expect(screen.queryByTestId("capability-rail")).toBeNull();
    });
});

describe("/orders/view for a process a verifier the deployment replaced holds", () => {
    beforeEach(() => {
        vi.stubEnv("NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS", RETIRED_VERIFIER);
        held.by = RETIRED_VERIFIER;
    });

    /** The contracts the program key was read at. */
    const keyReadAt = () => CLIENT.readContract.mock.calls
        .map((call) => (call as unknown[])[0] as { address: string; functionName: string })
        .filter((read) => read.functionName === "programVKey")
        .map((read) => read.address.toLowerCase());

    it("the buyer resolves: signed for the replaced verifier, through a relay checked against it", async () => {
        relayAnswers({ batch_verifier: RETIRED_VERIFIER, program_vkey: VKEY });
        CLIENT.readContract.mockClear();
        await openOrderAs(BUYER, RETIRED_VERIFIER, true);
        await screen.findByTestId("order-relay-in-use");
        expect(new Set(keyReadAt())).toEqual(new Set([RETIRED_VERIFIER]));
        fireEvent.click(await screen.findByTestId("capability-execute-resolve-process"));
        await waitFor(() => expect(submittedKinds()).toEqual(["Resolve"]));
        expect(signedFor()).toEqual([{ verifyingContract: RETIRED_VERIFIER, primaryType: "ResolveProcess" }]);
        expect(screen.getByTestId("order-replaced-verifier-notice").textContent).toBe(`This process is held by the batch verifier ${RETIRED_VERIFIER}, which this deployment has replaced. It stays there until the buyer resolves it: its orders, attestations and resolution are signed and sent for that verifier, as before. This site's checkout begins a new process on the verifier that replaced it, ${VERIFIER}.`);
        expect(writeContractMock).not.toHaveBeenCalled();
    });

    it("the buyer attests: signed for the replaced verifier", async () => {
        relayAnswers({ batch_verifier: RETIRED_VERIFIER, program_vkey: VKEY });
        await openOrderAs(BUYER, RETIRED_VERIFIER);
        fireEvent.click(await screen.findByTestId("capability-execute-reassert-committed-clauses"));
        fireEvent.click(await screen.findByTestId("capability-execute-reassert-provenance-leaf"));
        await waitFor(() => expect(submittedKinds()).toEqual(["AttestAsBuyer"]));
        expect(signedFor()).toEqual([{ verifyingContract: RETIRED_VERIFIER, primaryType: "AttestBuyer" }]);
    });

    it("a relay for the live verifier is not offered for it, and nothing is sent", async () => {
        relayAnswers({ batch_verifier: VERIFIER, program_vkey: VKEY });
        await openOrderAs(BUYER, RETIRED_VERIFIER);
        await screen.findByTestId("order-relay-none");
        expect(screen.getByTestId("order-relay-failed-checks").textContent).toMatch(/lands its batches at the verifier 0x2222222222222222222222222222222222222222/);
        expect(screen.queryByTestId("capability-resolve-process")).toBeNull();
        expect(submittedKinds()).toEqual([]);
    });
});

describe.each([
    ["another verifier", { batch_verifier: "0x4444444444444444444444444444444444444444", program_vkey: VKEY }, /lands its batches at the verifier 0x4444/],
    ["another key", { batch_verifier: VERIFIER, program_vkey: `0x${"77".repeat(32)}` }, /proves under the key 0x7777/],
])("/orders/view on the batch path, with a relay for %s", (_name, identity, reason) => {
    beforeEach(() => relayAnswers(identity));

    it("offers no act, states the line and names the relay's failed check", async () => {
        await openOrderAs(BUYER, VERIFIER);
        const line = await screen.findByTestId("order-relay-none");
        expect(line.textContent).toMatch(/No relay whose report matches this deployment's batch verifier is known, so this page sends nothing on the batch path/);
        expect(screen.getByTestId("order-relay-failed-checks").textContent).toMatch(reason);
        expect(screen.queryByTestId("capability-resolve-process")).toBeNull();
        expect(screen.queryByTestId("capability-reassert-committed-clauses")).toBeNull();
        expect(submittedKinds()).toEqual([]);
    });
});

describe("/orders/view on the batch path, with a relay that does not let this page submit from a browser", () => {
    beforeEach(() => relayAnswers({ batch_verifier: VERIFIER, program_vkey: VKEY, browser_submit_origins: ["http://elsewhere.test"] }));

    it("offers no act and names the origin it refuses", async () => {
        await openOrderAs(BUYER, VERIFIER);
        await screen.findByTestId("order-relay-none");
        expect(screen.getByTestId("order-relay-failed-checks").textContent).toMatch(/does not let a page at .* submit from a browser/);
        expect(screen.queryByTestId("capability-resolve-process")).toBeNull();
    });
});

describe("/orders/view on the batch path, with two relays that pass and none set", () => {
    it("offers no act until the holder chooses a relay, then sends through the one chosen", async () => {
        window.localStorage.clear();
        profileRelays.urls = ["http://relay-one.test", "http://relay-two.test"];
        await openOrderAs(BUYER, VERIFIER);
        const choices = await screen.findAllByTestId("order-relay-choose");
        expect(choices.map((c) => c.textContent).sort()).toEqual(["http://relay-one.test", "http://relay-two.test"]);
        expect(screen.queryByTestId("capability-resolve-process")).toBeNull();
        fireEvent.click(choices.find((c) => c.textContent === "http://relay-two.test")!);
        fireEvent.click(await screen.findByTestId("capability-execute-resolve-process"));
        await waitFor(() => expect(relaySent.some((r) => r.url === "http://relay-two.test/submit")).toBe(true));
        expect(relaySent.some((r) => r.url === "http://relay-one.test/submit")).toBe(false);
    });
});

describe("/orders/view on the batch path, for a wallet that is neither party", () => {
    it("offers no resolve and no attestation", async () => {
        await openOrderAs("0x00000000000000000000000000000000000000e7", VERIFIER);
        // The buyer's resolve shows once the relay check lands, well within
        // this wait (the first case of this file); a stranger's never does.
        await act(async () => { await new Promise((r) => setTimeout(r, 1500)); });
        expect(document.querySelector('[data-testid^="capability-"]')).toBeNull();
    });
});

describe("/orders/view on the batch path, with no relay named anywhere", () => {
    it("offers no act and states the line", async () => {
        window.localStorage.clear();
        await openOrderAs(BUYER, VERIFIER);
        await screen.findByTestId("order-relay-none");
        expect(screen.queryByTestId("order-relay-failed-checks")).toBeNull();
        expect(screen.queryByTestId("capability-resolve-process")).toBeNull();
    });
});

describe.each([
    ["the direct path", () => undefined],
    ["a deployment with no batch verifier", () => { contracts.batchVerifier = ""; }],
])("/orders/view on %s offers each party its acts, as before", (_name, configure) => {
    beforeEach(() => configure());

    it("the buyer sees its resolve and its attestation card, and no relay is read", async () => {
        await openOrderAs(BUYER, CORE);
        await screen.findByTestId("capability-resolve-process");
        expect(screen.getByTestId("capability-reassert-committed-clauses")).toBeTruthy();
        expect(screen.queryByTestId("order-relay-panel")).toBeNull();
        expect(relaySent).toEqual([]);
    });

    it("the buyer's resolve hands the Core each order's commitment, field by field", async () => {
        await openOrderAs(BUYER, CORE, true);
        fireEvent.click(await screen.findByTestId("capability-execute-resolve-process"));
        await waitFor(() => expect(resolveDirectMock).toHaveBeenCalledTimes(1));
        const [processId, commitments] = resolveDirectMock.mock.calls[0] as [string, Array<Record<string, unknown>>];
        expect(processId).toBe(PROCESS);
        const lowered = commitments.map((c) => ({ ...c, buyer: String(c.buyer).toLowerCase(), seller: String(c.seller).toLowerCase(), token: String(c.token).toLowerCase() }));
        // The process id as the event carries it (the fixture's id is no
        // root's digest, so nothing is restored); every other field is the one
        // the order was committed with, as its `OrderCommitted` event carries it.
        expect(lowered).toEqual([{
            processId: PROCESS,
            buyer: BUYER.toLowerCase(),
            seller: SELLER,
            token: "0x00000000000000000000000000000000000000c1",
            payment: 300n,
            runningTotal: 300n,
            checkoutHash: CHECKOUT,
            salt: 1n,
            commitDeadline: 2_000_000_000n,
        }, {
            processId: PROCESS,
            buyer: BUYER.toLowerCase(),
            seller: SELLER_2,
            token: "0x00000000000000000000000000000000000000c1",
            payment: 200n,
            runningTotal: 500n,
            checkoutHash: CHECKOUT,
            salt: 1n,
            commitDeadline: 2_000_000_000n,
        }]);
        expect(signTypedDataMock).not.toHaveBeenCalled();
    });

    it("the buyer's attestation of the provenance leaf is written to the coordinator, for this order, and signs nothing", async () => {
        writeContractMock.mockResolvedValue(`0x${"7e".repeat(32)}`);
        await openOrderAs(BUYER, CORE);
        fireEvent.click(await screen.findByTestId("capability-execute-reassert-committed-clauses"));
        fireEvent.click(await screen.findByTestId("capability-execute-reassert-provenance-leaf"));
        await waitFor(() => expect(writeContractMock).toHaveBeenCalledTimes(1));
        const write = writeContractMock.mock.calls[0][0] as { address: string; functionName: string; args: unknown[] };
        expect(write.address).toBe("0x3333333333333333333333333333333333333333");
        expect(write.functionName).toBe("attestAsBuyer");
        const [target, clauseId, stage, clauseDataHash, proof, contentRef] = write.args as [Record<string, unknown>, string, number, string, string[], string];
        // The order as its `OrderCommitted` event carries it, never another order's.
        expect({ ...target, buyer: String(target.buyer).toLowerCase(), seller: String(target.seller).toLowerCase() }).toMatchObject({
            processId: PROCESS, buyer: BUYER, seller: SELLER, payment: 300n, runningTotal: 300n, checkoutHash: CHECKOUT,
        });
        // The reserved key, and the fingerprint of the agreement and the
        // process design this order's agreement names, as leaf and as content.
        const leaf = provenanceContentRef(AGREEMENT.provenance!.agreementHash, AGREEMENT.provenance!.processDesignHash);
        expect(clauseId).toBe(PROVENANCE_LEAF_KEY);
        expect(stage).toBe(0);
        expect(clauseDataHash).toBe(leaf);
        expect(contentRef).toBe(leaf);
        expect(proof).toEqual(buildProvenanceInclusionProof(AGREEMENT).proof);
        expect(proof.length).toBeGreaterThan(0);
        expect(signTypedDataMock).not.toHaveBeenCalled();
        expect(relaySent).toEqual([]);
    });

    it("a connected wallet that is neither party is offered no resolve and no attestation", async () => {
        await openOrderAs("0x00000000000000000000000000000000000000e7", CORE);
        // The seller's card shows within this wait (the case below); a
        // stranger's never does.
        await act(async () => { await new Promise((r) => setTimeout(r, 1500)); });
        expect(document.querySelector('[data-testid^="capability-"]')).toBeNull();
    });

    it("the seller sees its attestation card, and no relay is read", async () => {
        await openOrderAs(SELLER, CORE);
        await screen.findByTestId("capability-reassert-committed-clauses");
        expect(screen.queryByTestId("capability-resolve-process")).toBeNull();
        expect(screen.queryByTestId("order-relay-panel")).toBeNull();
        expect(relaySent).toEqual([]);
    });
});

describe("/orders/view — what the page says of gas on each path", () => {
    it("on the batch path, says the acts above are signatures and the wallet that submits the batch pays its gas", async () => {
        await openOrderAs(BUYER, VERIFIER);
        await screen.findByTestId("order-relay-in-use");
        expect((await screen.findByTestId("batch-path-gas-note")).textContent)
            .toBe("On the batch path your wallet signs each act above and sends no transaction for it: the relay takes the signature, and the wallet that submits the batch pays its gas.");
    });

    it("on the direct path, says nothing of the batch path", async () => {
        await openOrderAs(BUYER, CORE);
        await screen.findByTestId("capability-resolve-process");
        expect(screen.queryByTestId("batch-path-gas-note")).toBeNull();
    });
});

describe("/orders/view hands the address and content panels the path the order was committed on", () => {
    beforeAll(async () => { await primeClauseSpecs(["figaro-content-handoff", "figaro-geolocation"]); });
    beforeEach(() => {
        agreements.set(CHECKOUT, {
            ...AGREEMENT,
            clauses: [...AGREEMENT.clauses, { clause: keyOf("figaro-geolocation"), data: {} }, { clause: keyOf("figaro-content-handoff"), data: {} }],
        });
    });

    it.each([
        ["the buyer", BUYER],
        ["the seller", SELLER],
    ] as const)("on a batched order, %s's two panels say they offer no send, and show none", async (_party, wallet) => {
        await openOrderAs(wallet, VERIFIER);
        expect((await screen.findByTestId("interaction-address-batch-path")).textContent).toMatch(/batch path.*no send is offered/i);
        expect((await screen.findByTestId("interaction-content-batch-path")).textContent).toMatch(/batch path.*no send is offered/i);
        expect(screen.queryByTestId("interaction-address-send")).toBeNull();
        expect(screen.queryByTestId("interaction-content-file")).toBeNull();
        expect(writeContractMock).not.toHaveBeenCalled();
    });

    it("on a direct order, both panels mount and neither shows the batch path's line", async () => {
        await openOrderAs(BUYER, CORE);
        await screen.findByTestId("interaction-address-panel");
        await screen.findByTestId("interaction-content-panel");
        expect(screen.queryByTestId("interaction-address-batch-path")).toBeNull();
        expect(screen.queryByTestId("interaction-content-batch-path")).toBeNull();
    });

    it("a visitor that is no party to the batched order is shown neither panel", async () => {
        await openOrderAs("0x00000000000000000000000000000000000000e9", VERIFIER);
        // A party's panels mount after the status pill (the cases above wait for them), so the
        // absence is read after the same wait, not at the pill.
        await expect(screen.findByTestId("interaction-address-panel", {}, { timeout: 1500 })).rejects.toThrow();
        expect(screen.queryByTestId("interaction-content-panel")).toBeNull();
    });
});

describe("/orders/view while the order read is in flight", () => {
    it("offers no act and no line", async () => {
        account.address = BUYER;
        cachedGetLogsMock.mockImplementation(() => new Promise(() => undefined));
        render(<OrderTimelineView processId={PROCESS} />);
        await screen.findByText("Loading…");
        expect(screen.queryByTestId("order-relay-panel")).toBeNull();
        expect(screen.queryByTestId("capability-resolve-process")).toBeNull();
        expect(screen.queryByTestId("capability-reassert-committed-clauses")).toBeNull();
    });
});
