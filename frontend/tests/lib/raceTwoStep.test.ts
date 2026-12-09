/**
 * The dispatch race asks several candidates, and only one becomes the
 * counterparty. A draft whose raced order holds a private clause goes to each
 * candidate in its public form over the relay channel; each answers unsigned,
 * and the winner alone receives the draft whole, passes the full sign gate
 * and counter-signs it. These tests run the checkout's own drafts through the
 * relay adapter and the SDK's race engine, and read what each candidate
 * could read of what it was sent. Every message goes sealed to the
 * candidate's published key, the public form included: the bytes on the
 * wire carry neither the private value nor a public term.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { signedKeyRead } from "../support/signedSealingKey";
import {
    COMMITMENT_TYPES, agreementHashOf, assertAgreementSignable, buildDomain, hashCommitmentStruct,
    type Hex, type HydratedProcessDesign,
} from "@figaro-protocol/sdk";
import {
    availabilityAnswer, deserializeCommitmentPayload, serializeCommitmentPayload, startRace, withholdsContent,
    type CommitmentPayload,
} from "@figaro-protocol/sdk/agent";
import { loadClauseSpec, setClauseSpecFetcher, specSource } from "@/lib/shared/clauseSpecSource";
import { withCheckoutBlinding } from "@/lib/checkout/checkoutBlinding";
import { draftRaceCandidates } from "@/lib/checkout/dispatchRace";
import { deriveSignState } from "@/lib/checkout/signState";
import { generateOrderKeypair, openSealedOrder, type SealedCommitmentPayloadMessage } from "@figaro-protocol/sdk/handoff";
import { createRelayCoordinationChannel } from "@/lib/data/handoff/relayChannel";
import { SEALED_SENDER_IDENTITY } from "@/lib/data/handoff/handoffMessagingService";
import type { SealingKeyReader } from "@/lib/data/handoff/sealedOrders";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import type { BoundAssembly } from "@/lib/registries/useMemberBoundAssemblies";
import { canonicalFileBytes, keyOf, pinSpec, primeClauseSpecs } from "./primeClauseSpecs";

const CORE = "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" as const;
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" }));

const CHAIN_ID = 31337;
const BUYER = "0x1111111111111111111111111111111111111111" as const;
const LEAD = "0x2222222222222222222222222222222222222222" as const;
const TOKEN = "0x3333333333333333333333333333333333333333" as const;
const A = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const B = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const C = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const ACCOUNTS = [A, B, C];

/** The private value: a string no other byte of a payload carries. */
const SECRET = "Back door of 41 Quay Street";
const BLINDING = { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };
const PRIVATE = pinSpec({
    clauseId: "test-race-drop-off",
    version: 1,
    title: "Drop-off place",
    description: "Where the goods are left, known to the counterparty alone.",
    fields: [{ name: "place", type: "string", required: true, disposition: "private" }, BLINDING],
});
const PUBLIC = pinSpec({
    clauseId: "test-race-note",
    version: 1,
    title: "Note",
    description: "A public note on the order.",
    fields: [{ name: "note", type: "string", required: true }],
});

/** A design whose sub-order (the raced node) composes `clauseKey`. */
function designWith(clauseKey: Hex): HydratedProcessDesign {
    const root = { [keyOf("figaro-commerce")]: {} };
    const sub = { [clauseKey]: {} };
    const rootHash = agreementHashOf({ clauses: root });
    const subHash = agreementHashOf({ clauses: sub });
    return {
        assembly: {
            agreements: [
                { id: "agreement-0", agreementHash: rootHash, clauses: {}, follows: [] },
                { id: "agreement-1", agreementHash: subHash, clauses: {}, follows: ["agreement-0"] },
            ],
        },
        agreements: {
            [rootHash.toLowerCase() as Hex]: { clauses: root },
            [subHash.toLowerCase() as Hex]: { clauses: sub },
        },
    };
}

beforeAll(async () => {
    await primeClauseSpecs(["figaro-commerce"]);
    setClauseSpecFetcher(async (uri) =>
        uri === "mem://drop-off" ? PRIVATE.bytes : uri === "mem://note" ? PUBLIC.bytes : canonicalFileBytes(uri));
    await loadClauseSpec(PRIVATE.clauseKey, "mem://drop-off");
    await loadClauseSpec(PUBLIC.clauseKey, "mem://note");
});

const pricing = (price: bigint) => ({
    item: { id: "svc", name: "Service", description: "", price: price.toString(), available: true },
    payment: price,
    unitPrice: price,
    billedQuantity: 1,
}) as never;

/** The three candidates' drafts of the raced node, as the checkout drafts them. */
async function draftsFor(design: HydratedProcessDesign, fills: Record<string, Record<string, unknown>>) {
    const clauseFills = withCheckoutBlinding(design, { "agreement-1": fills }, specSource(), {});
    const drafts = await draftRaceCandidates({
        checkout: {
            buyer: BUYER as Hex,
            leadSellerAddress: LEAD as Hex,
            currency: TOKEN as Hex,
            payment: 1_000_000n,
            lineItems: [{ itemId: "i1", name: "Coffee", quantity: 1, unitPrice: "1000000" }],
            assembly: { slug: "asm-race", name: "Race", hydratedAssembly: design, coSellerBindings: [] } as BoundAssembly,
            sellerCatalogs: [],
            tokenDecimals: 6,
            clauseFills,
        },
        racedNodeId: "agreement-1",
        candidates: [
            { address: A.address, endpoint: undefined, pricing: pricing(3000n) },
            { address: B.address, endpoint: undefined, pricing: pricing(1000n) },
            { address: C.address, endpoint: undefined, pricing: pricing(2000n) },
        ],
        salt: () => 7n,
        deadline: 4_000_000_000n,
        chainId: CHAIN_ID,
    });
    return drafts.map((d) => d.draft);
}

const blindingOf = (draft: CommitmentPayload): string =>
    draft.agreement.clauses.find((c) => c.clause.toLowerCase() === PRIVATE.clauseKey.toLowerCase())?.data?.blinding as string;

type Behavior = "answer-and-sign" | "answer-then-silent";

/** Each candidate's sealing key, which its profile publishes. */
const SEALING = new Map(ACCOUNTS.map((a) => [a.address.toLowerCase(), generateOrderKeypair()]));
const readKey: SealingKeyReader = async (member) => {
    const key = SEALING.get(member.toLowerCase());
    return key ? signedKeyRead(member, key.publicKeyHex) : { status: "absent" };
};

/**
 * The relay double: every message sent is recorded twice, as the bytes that
 * cross the wire and as what the candidate reads once it opens them with its
 * own sealing key. The candidate answers a public form unsigned, and
 * counter-signs a whole draft only after the sign gate passes on it, unless
 * it stays silent on the whole draft. An answer reaches the buyer's
 * subscription under the draft's order hash as a sealed answer the service
 * opened (`SEALED_SENDER_IDENTITY`).
 */
function relayDouble(design: HydratedProcessDesign, behavior: Record<string, Behavior>) {
    const wire = new Map<string, string[]>();
    const read = new Map<string, string[]>();
    const subscribers = new Map<string, Array<(payload: string) => void>>();
    const deliver = (orderId: string, payload: string) => {
        for (const cb of subscribers.get(orderId) ?? []) cb(payload);
    };
    const record = (into: Map<string, string[]>, key: string, value: string) => into.set(key, [...(into.get(key) ?? []), value]);
    const candidateReceives = async (to: string, message: SealedCommitmentPayloadMessage) => {
        const account = ACCOUNTS.find((a) => a.address.toLowerCase() === to.toLowerCase())!;
        const opened = await openSealedOrder({
            message, recipientAddress: account.address, recipientPrivateKeyHex: SEALING.get(account.address.toLowerCase())!.privateKeyHex,
            deployment: { chainId: CHAIN_ID, contract: CORE },
        });
        record(read, account.address.toLowerCase(), opened.payload);
        const p = deserializeCommitmentPayload(opened.payload);
        const orderId = commitmentOrderHash(p.commitment, CHAIN_ID);
        if (withholdsContent(p.agreement)) {
            deliver(orderId, serializeCommitmentPayload(availabilityAnswer(p)));
            return;
        }
        if (behavior[account.address.toLowerCase()] === "answer-then-silent") return;
        assertAgreementSignable(p.agreement, p.commitment.checkoutHash, specSource(), p.commitment, design);
        const sellerSig = await account.signTypedData({
            domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment", message: p.commitment,
        });
        deliver(orderId, serializeCommitmentPayload({ ...p, sellerSig }));
    };
    const relay = createRelayCoordinationChannel({
        handoffMessaging: {
            sendSealedOrder: async ({ recipientAddress, message }) => {
                record(wire, recipientAddress.toLowerCase(), JSON.stringify(message));
                void candidateReceives(recipientAddress, message);
            },
            subscribeCommitmentPayload: async ({ orderId, callback }) => {
                subscribers.set(orderId, [...(subscribers.get(orderId) ?? []), (p) => callback(p, SEALED_SENDER_IDENTITY)]);
                return () => {};
            },
        },
        senderAddress: BUYER,
        chainId: CHAIN_ID,
        readKey,
    });
    return { relay, wire, read };
}

describe("a race whose raced order holds a private clause", () => {
    const design = () => designWith(PRIVATE.clauseKey);

    it("no message to a losing candidate carries the private value or a blinding value; the winner receives the order whole and its countersignature verifies", async () => {
        const drafts = await draftsFor(design(), { [PRIVATE.clauseKey]: { place: SECRET } });
        const blindings = drafts.map(blindingOf);
        const { relay, wire, read: sent } = relayDouble(design(), {});

        const outcome = await startRace(() => relay, drafts, { chainId: CHAIN_ID, core: CORE, specs: specSource() }).done;
        relay.close();

        expect(outcome.replies).toHaveLength(3);
        expect(outcome.replies.every((r) => r.reply.available === true && !r.reply.sellerSig)).toBe(true);
        expect(outcome.winner?.draft.commitment.seller.toLowerCase()).toBe(B.address.toLowerCase());
        expect(hashCommitmentStruct(outcome.winner!.reply.commitment)).toBe(hashCommitmentStruct(drafts[1].commitment));
        expect(outcome.winner!.reply.sellerSig).toMatch(/^0x/);
        expect(commitmentOrderHash(outcome.winner!.reply.commitment, CHAIN_ID)).toBe(commitmentOrderHash(drafts[1].commitment, CHAIN_ID));

        for (const account of [A, C]) {
            const messages = sent.get(account.address.toLowerCase())!;
            expect(messages).toHaveLength(1);
            expect(messages[0]).not.toContain(SECRET);
            for (const b of blindings) expect(messages[0]).not.toContain(b);
        }
        const toWinner = sent.get(B.address.toLowerCase())!;
        expect(toWinner).toHaveLength(2);
        expect(toWinner[0]).not.toContain(SECRET);
        expect(toWinner[1]).toContain(SECRET);
        expect(toWinner[1]).toContain(blindings[1]);
        for (const account of ACCOUNTS) {
            for (const bytes of wire.get(account.address.toLowerCase())!) {
                expect(bytes).not.toContain(SECRET);
                expect(bytes.toLowerCase()).not.toContain(account.address.slice(2).toLowerCase());
            }
        }
    });

    it("a winner that stays silent on the order whole gives way to the next answer when the surface skips it", async () => {
        const drafts = await draftsFor(design(), { [PRIVATE.clauseKey]: { place: SECRET } });
        const { relay, read: sent } = relayDouble(design(), { [B.address.toLowerCase()]: "answer-then-silent" });
        const confirming: string[] = [];
        const run = startRace(() => relay, drafts, { chainId: CHAIN_ID, core: CORE, specs: specSource() }, {
            onConfirming: (seller) => {
                confirming.push(seller.toLowerCase());
                if (seller.toLowerCase() === B.address.toLowerCase()) setTimeout(() => run.skip(), 0);
            },
        });
        const outcome = await run.done;
        relay.close();

        expect(confirming).toEqual([B.address.toLowerCase(), C.address.toLowerCase()]);
        expect(outcome.winner?.draft.commitment.seller.toLowerCase()).toBe(C.address.toLowerCase());
        expect(outcome.winner?.reply.sellerSig).toMatch(/^0x/);
        const toA = sent.get(A.address.toLowerCase())!;
        expect(toA).toHaveLength(1);
        expect(toA[0]).not.toContain(SECRET);
    });
});

describe("a race whose raced order holds no private clause", () => {
    it("each candidate receives the draft whole, once, and the cheapest countersignature wins, as before", async () => {
        const design = designWith(PUBLIC.clauseKey);
        const drafts = await draftsFor(design, { [PUBLIC.clauseKey]: { note: "Leave at the front desk" } });
        const { relay, wire, read } = relayDouble(design, {});

        const outcome = await startRace(() => relay, drafts, { chainId: CHAIN_ID, core: CORE, specs: specSource() }).done;
        relay.close();

        expect(outcome.replies.every((r) => !!r.reply.sellerSig)).toBe(true);
        expect(outcome.winner?.draft.commitment.seller.toLowerCase()).toBe(B.address.toLowerCase());
        for (const [i, account] of ACCOUNTS.entries()) {
            expect(read.get(account.address.toLowerCase())).toEqual([serializeCommitmentPayload(drafts[i])]);
            expect(wire.get(account.address.toLowerCase())![0]).not.toContain("Leave at the front desk");
        }
    });
});

describe("what the sign surface derives from a race payload", () => {
    it("a public-form draft is answered, never signed; a whole draft is countersigned; an answer asks nothing", async () => {
        const drafts = await draftsFor(designWith(PRIVATE.clauseKey), { [PRIVATE.clauseKey]: { place: SECRET } });
        const whole = drafts[0];
        const publicDraft = { ...whole, agreement: { ...whole.agreement, clauses: whole.agreement.clauses.map((c) => (c.data && c.clause.toLowerCase() === PRIVATE.clauseKey.toLowerCase() ? { clause: c.clause, dataHash: `0x${"ab".repeat(32)}` as Hex } : c)) } };

        const asCandidate = deriveSignState(publicDraft, A.address);
        expect(asCandidate.isDraft).toBe(true);
        expect(asCandidate.isPublicForm).toBe(true);

        expect(deriveSignState(whole, A.address).isPublicForm).toBe(false);

        const answer = deriveSignState(availabilityAnswer(publicDraft), BUYER);
        expect(answer.isAnswer).toBe(true);
        expect(answer.isDraft).toBe(false);
        expect(answer.needsMySignature).toBe(false);
    });
});
