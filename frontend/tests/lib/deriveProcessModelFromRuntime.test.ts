import { beforeAll, describe, it, expect } from "vitest";
import type { Agreement } from "@figaro-protocol/sdk";
import { PROVENANCE_LEAF_KEY, hashClauseData, provenanceContentRef } from "@figaro-protocol/sdk";
import { pinSpec } from "./primeClauseSpecs";
import { loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { deriveProcessModelFromRuntime } from "@/lib/semantic/deriveProcessModelFromRuntime";
import { OrderState, type Order } from "@/lib/core/store";
import type { ProcessSummary } from "@/lib/core/walletProcessQueries";
import type { RuntimeAttestation } from "@/lib/core/attestationIndexer";
import type { CapabilityModel } from "@/lib/semantic/models";
import { truncateHex } from "@/lib/shared/formatHex";

// One re-assert card per party per order. The clauses are built from the
// derivation's own input types — clause keys no spec source has loaded, so
// nothing here names a clause: a never-seen clause is re-assertable.
const BUYER = "0x1111111111111111111111111111111111111111";
const SELLER = "0x2222222222222222222222222222222222222222";
const PROCESS = `0x${"ab".repeat(32)}`;
const ORDER_HASH = `0x${"cd".repeat(32)}`;
const CHECKOUT_HASH = `0x${"ef".repeat(32)}`;
const K = 3;

const clauseEntries = Array.from({ length: K }, (_v, i) => ({
    clause: `0x${String(i + 1).padStart(2, "0").repeat(32)}` as `0x${string}`,
    data: { note: `committed ${i}` },
}));

const agreement: Agreement = {
    version: "a1",
    buyer: BUYER,
    seller: SELLER,
    clauses: clauseEntries,
};

const order: Order = {
    orderHash: ORDER_HASH,
    processId: PROCESS,
    buyer: BUYER,
    seller: SELLER,
    token: `0x${"33".repeat(20)}`,
    runningTotal: 3n,
    payment: 3n,
    state: OrderState.Active,
    sellerBond: 6n,
    buyerBond: 6n,
    salt: 1n,
    commitDeadline: 0n,
    checkoutHash: CHECKOUT_HASH,
};

const summary: ProcessSummary = {
    processId: PROCESS,
    orderCount: 1,
    hasActive: true,
    createdAt: 0,
    orders: [],
};

// A re-assertion's contentRef is the leaf's data hash (docs/DESIGN_DECISIONS.md § 36).
const reasserted = (clauseIndex: number, attester: string): RuntimeAttestation => ({
    clauseId: clauseEntries[clauseIndex].clause,
    orderHash: ORDER_HASH,
    stage: 0,
    attester,
    contentRef: hashClauseData(clauseEntries[clauseIndex]),
    blockNumber: 1,
    universe: "direct",
});

const reassertCards = (address: string, attestations: RuntimeAttestation[] = []): CapabilityModel[] => {
    const model = deriveProcessModelFromRuntime(
        summary,
        [order],
        new Map([[CHECKOUT_HASH, agreement]]),
        address,
        undefined,
        attestations,
    );
    return model.orders.flatMap((o) => o.capabilities).filter((c) => c.actionKind === "reassert-committed-clauses");
};

const choicesOf = (card: CapabilityModel): CapabilityModel[] => {
    if (card.action.executionType !== "choice") throw new Error("not a choice card");
    return card.action.choices;
};

const choiceClauseIds = (card: CapabilityModel): string[] =>
    choicesOf(card).map((c) => (c.action.executionType === "transaction" && c.action.kind === "submit-clause-attestation" ? c.action.clauseKey : ""));

describe("re-assert committed clauses — one card per party per order", () => {
    for (const [party, address] of [["seller", SELLER], ["buyer", BUYER]] as const) {
        it(`${party}: K committed clauseEntries, none re-asserted → one card, N = K, K choices`, () => {
            const cards = reassertCards(address);
            expect(cards).toHaveLength(1);
            expect(cards[0].label).toBe(`Re-assert committed clauses (${K})`);
            expect(choicesOf(cards[0])).toHaveLength(K);
            expect(choiceClauseIds(cards[0])).toEqual(clauseEntries.map((s) => s.clause));
            for (const choice of choicesOf(cards[0])) {
                // Each choice is exactly the single-clause re-assert action.
                expect(choice.actionKind).toBe("reassert-committed-clause");
                expect(choice.action).toMatchObject({
                    executionType: "transaction",
                    kind: "submit-clause-attestation",
                    orderHash: ORDER_HASH,
                    stage: 0,
                    party,
                    reasserts: true,
                });
            }
        });

        it(`${party}: one clause re-asserted → N = K-1 and that clause absent`, () => {
            const cards = reassertCards(address, [reasserted(1, address)]);
            expect(cards).toHaveLength(1);
            expect(cards[0].label).toBe(`Re-assert committed clauses (${K - 1})`);
            expect(choiceClauseIds(cards[0])).toEqual([clauseEntries[0].clause, clauseEntries[2].clause]);
        });

        it(`${party}: every clause re-asserted → no card`, () => {
            const cards = reassertCards(address, clauseEntries.map((_s, i) => reasserted(i, address)));
            expect(cards).toHaveLength(0);
        });
    }

    it("a stage-0 attestation whose contentRef is not the leaf's data hash is no re-assertion", () => {
        // The coordinator takes any contentRef, and a spec's stages["0"] encodes
        // stage-0 content over a set other than the signed fields.
        const other: RuntimeAttestation = { ...reasserted(1, SELLER), contentRef: `0x${"00".repeat(32)}` };
        const cards = reassertCards(SELLER, [other]);
        expect(cards).toHaveLength(1);
        expect(choiceClauseIds(cards[0])).toEqual(clauseEntries.map((s) => s.clause));
    });

    it("the other party's re-assertion leaves this party's count whole", () => {
        const cards = reassertCards(BUYER, clauseEntries.map((_s, i) => reasserted(i, SELLER)));
        expect(cards).toHaveLength(1);
        expect(choicesOf(cards[0])).toHaveLength(K);
    });

    it("a wallet that is neither party gets no card", () => {
        expect(reassertCards("0x3333333333333333333333333333333333333333")).toHaveLength(0);
    });

    it("a one-order process names its order on the card", () => {
        const [card] = reassertCards(BUYER);
        expect(card.orderLabel).toBe(`Order 1 of 1 · seller ${truncateHex(SELLER)}`);
    });
});

// The agreement format's provenance leaf: the buyer attests it while the
// process is open, beside the committed clauses, from its own choice. It is
// the format's leaf, never a clauseEntry: it is keyed by the reserved key.
describe("re-assert committed clauses — the provenance leaf", () => {
    const COMPOSITION = `0x${"9a".repeat(32)}` as `0x${string}`;
    const AGREEMENT_HASH = `0x${"8b".repeat(32)}` as `0x${string}`;
    const withProvenance: Agreement = { ...agreement, provenance: { agreementHash: AGREEMENT_HASH, processDesignHash: COMPOSITION } };
    const cardsWith = (address: string, attestations: RuntimeAttestation[] = [], state = OrderState.Active) =>
        deriveProcessModelFromRuntime(
            summary,
            [{ ...order, state }],
            new Map([[CHECKOUT_HASH, withProvenance]]),
            address,
            undefined,
            attestations,
        ).orders.flatMap((o) => o.capabilities).filter((c) => c.actionKind === "reassert-committed-clauses");
    const provenanceChoices = (cards: CapabilityModel[]) =>
        cards.flatMap(choicesOf).filter((c) => c.actionKind === "reassert-provenance-leaf");

    it("the buyer's card carries the provenance leaf as one more choice", () => {
        const cards = cardsWith(BUYER);
        expect(cards).toHaveLength(1);
        expect(choicesOf(cards[0])).toHaveLength(K + 1);
        const [choice] = provenanceChoices(cards);
        expect(choice.action).toEqual({
            executionType: "transaction",
            kind: "attest-provenance-leaf",
            orderHash: ORDER_HASH,
            agreementHash: AGREEMENT_HASH,
            processDesignHash: COMPOSITION,
            party: "buyer",
        });
    });

    it("the seller's card never carries it", () => {
        const cards = cardsWith(SELLER);
        expect(choicesOf(cards[0])).toHaveLength(K);
        expect(provenanceChoices(cards)).toHaveLength(0);
    });

    it("the buyer's own attestation of the reserved key removes it", () => {
        const filed: RuntimeAttestation = { clauseId: PROVENANCE_LEAF_KEY, orderHash: ORDER_HASH, stage: 0, attester: BUYER, contentRef: provenanceContentRef(AGREEMENT_HASH, COMPOSITION), blockNumber: 2, universe: "direct" };
        expect(provenanceChoices(cardsWith(BUYER, [filed]))).toHaveLength(0);
    });

    it("an attestation of the reserved key over other bytes leaves it", () => {
        const other: RuntimeAttestation = { clauseId: PROVENANCE_LEAF_KEY, orderHash: ORDER_HASH, stage: 0, attester: BUYER, contentRef: `0x${"00".repeat(32)}`, blockNumber: 2, universe: "direct" };
        expect(provenanceChoices(cardsWith(BUYER, [other]))).toHaveLength(1);
    });

    it("a resolved order offers nothing — the attestation is filed while the process is open", () => {
        expect(cardsWith(BUYER, [], OrderState.Resolved)).toHaveLength(0);
    });

    it("an agreement naming no assembly offers no provenance choice", () => {
        expect(provenanceChoices(reassertCards(BUYER))).toHaveLength(0);
    });
});

// A buyer is a party to every order of its process, so it holds one card per
// order; each card names its order (position on the chain, seller).
describe("re-assert committed clauses — several orders in one process", () => {
    const SELLER_B = "0x5555555555555555555555555555555555555555" as const;
    const ORDER_B = `0x${"0b".repeat(32)}`;
    const AGREEMENT_B = `0x${"0e".repeat(32)}`;
    // Committed second: the Core accepts it at the running cumulative value
    // plus its payment, so its cumulative value is the larger.
    const orderB: Order = {
        ...order,
        orderHash: ORDER_B,
        seller: SELLER_B,
        runningTotal: 5n,
        payment: 2n,
        sellerBond: 10n,
        buyerBond: 4n,
        checkoutHash: AGREEMENT_B,
    };
    const agreements = new Map<string, Agreement>([
        [CHECKOUT_HASH, agreement],
        [AGREEMENT_B, { ...agreement, seller: SELLER_B }],
    ]);
    const cardsFor = (address: string, attestations: RuntimeAttestation[] = []): CapabilityModel[] =>
        // orderB first in the input: the position comes from the chain, not the array.
        deriveProcessModelFromRuntime(summary, [orderB, order], agreements, address, undefined, attestations)
            .orders.flatMap((o) => o.capabilities)
            .filter((c) => c.actionKind === "reassert-committed-clauses");

    it("two orders → two buyer cards whose sub-lines differ and name each order's seller", () => {
        const cards = cardsFor(BUYER);
        expect(cards).toHaveLength(2);
        const byOrder = new Map(cards.map((c) => [c.scopeId, c.orderLabel]));
        expect(byOrder.get(ORDER_HASH)).toBe(`Order 1 of 2 · seller ${truncateHex(SELLER)}`);
        expect(byOrder.get(ORDER_B)).toBe(`Order 2 of 2 · seller ${truncateHex(SELLER_B)}`);
    });

    it("an attestation on order A by another wallet does not stand for order A's seller", () => {
        // The reader keys a filing on its attester: a record on order A whose
        // attester is not A's seller leaves A's seller card open.
        const byOtherWallet = reasserted(1, SELLER_B);
        const [sellerCard] = cardsFor(SELLER, [byOtherWallet]);
        expect(choicesOf(sellerCard)).toHaveLength(K);
    });
});

// A clause declaring a witness stage surfaces one witness card per order to
// the buyer, who is a party to every order of its process: each card names
// its order (position on the chain, seller), as the re-assert card does, and
// carries the committed clause key.
describe("witness-stage cards — several orders in one process", () => {
    const WITNESS_SPEC = {
        clauseId: "test-witness-reading",
        version: 1,
        title: "Witness reading",
        description: "Declares one witness stage.",
        fields: [{ name: "note", type: "string", required: false }],
        stages: { "1": [{ name: "reading", type: "string", required: true }] },
    };
    const SELLER_B = "0x5555555555555555555555555555555555555555" as const;
    const ORDER_B = `0x${"0b".repeat(32)}`;
    const AGREEMENT_B = `0x${"0e".repeat(32)}`;
    const orderB: Order = {
        ...order,
        orderHash: ORDER_B,
        seller: SELLER_B,
        runningTotal: 5n,
        payment: 2n,
        sellerBond: 10n,
        buyerBond: 4n,
        checkoutHash: AGREEMENT_B,
    };
    const pinned = pinSpec(WITNESS_SPEC);
    const witnessClause = { clause: pinned.clauseKey, data: {} };
    const agreements = new Map<string, Agreement>([
        [CHECKOUT_HASH, { ...agreement, clauses: [witnessClause] }],
        [AGREEMENT_B, { ...agreement, seller: SELLER_B, clauses: [witnessClause] }],
    ]);

    beforeAll(async () => {
        setClauseSpecFetcher(async () => pinned.bytes);
        await loadClauseSpec(pinned.clauseKey, "mem://test-witness-reading");
    });

    const witnessCards = (address: string): CapabilityModel[] =>
        deriveProcessModelFromRuntime(summary, [orderB, order], agreements, address, undefined, [])
            .orders.flatMap((o) => o.capabilities)
            .filter((c) => c.actionKind === "submit-clause-attestation");

    it("two orders → two buyer witness cards, one title, sub-lines naming each order", () => {
        const cards = witnessCards(BUYER);
        expect(cards).toHaveLength(2);
        expect(new Set(cards.map((c) => c.label))).toEqual(new Set(["Witness reading"]));
        const byOrder = new Map(cards.map((c) => [c.scopeId, c.orderLabel]));
        expect(byOrder.get(ORDER_HASH)).toBe(`Order 1 of 2 · seller ${truncateHex(SELLER)}`);
        expect(byOrder.get(ORDER_B)).toBe(`Order 2 of 2 · seller ${truncateHex(SELLER_B)}`);
    });

    it("each witness card carries the committed clause's clause key", () => {
        for (const card of witnessCards(BUYER)) {
            expect(card.action.executionType === "transaction" && card.action.kind === "submit-clause-attestation" && card.action.clauseKey).toBe(pinned.clauseKey);
        }
    });

    it("the seller of one order sees its own order's card, named", () => {
        const cards = witnessCards(SELLER_B);
        expect(cards).toHaveLength(1);
        expect(cards[0].orderLabel).toBe(`Order 2 of 2 · seller ${truncateHex(SELLER_B)}`);
    });

    // The card comes from the committed agreement the page read, never from
    // the clause's spec alone: a seller whose browser keeps no address for
    // its order's agreement has no clause to offer a stage of.
    it("an order whose agreement the page did not read offers its seller no witness card", () => {
        const unread = new Map<string, Agreement>([[CHECKOUT_HASH, { ...agreement, clauses: [witnessClause] }]]);
        const cards = deriveProcessModelFromRuntime(summary, [orderB, order], unread, SELLER_B, undefined, [])
            .orders.flatMap((o) => o.capabilities)
            .filter((c) => c.actionKind === "submit-clause-attestation");
        expect(cards).toHaveLength(0);
    });
});

// A process-log ladder (a clause under the `attestations` article) is each
// party's own log: the spec marks its ladder (`block.runtime.ladder`) and
// declares no attester, so every party to the order advances its own —
// never the seller alone.
describe("process-log ladders — every party advances its own log", () => {
    const LADDER_SPEC = {
        clauseId: "test-ladder-log",
        version: 1,
        title: "Ladder log",
        description: "Declares a process-log ladder and no attester.",
        fields: [{ name: "event", type: "enum", values: ["started", "done"], required: true }],
        stages: {},
        block: {
            design: { article: "attestations", scope: "agreement", nestsUnder: null, fills: [], composes: null },
            checkout: { catalogueFills: [], profileFills: [] },
            runtime: { interaction: null, ladder: "event" },
        },
    };
    const pinned = pinSpec(LADDER_SPEC);
    const agreements = new Map<string, Agreement>([
        [CHECKOUT_HASH, { ...agreement, clauses: [{ clause: pinned.clauseKey, data: {} }] }],
    ]);

    beforeAll(async () => {
        setClauseSpecFetcher(async () => pinned.bytes);
        await loadClauseSpec(pinned.clauseKey, "mem://test-ladder-log");
    });

    const ladderCards = (address: string, attestations: RuntimeAttestation[] = []) =>
        deriveProcessModelFromRuntime(summary, [order], agreements, address, undefined, attestations)
            .orders.flatMap((o) => o.capabilities)
            .filter((c) => c.action.executionType === "transaction" && c.action.kind === "submit-clause-attestation"
                && c.action.clauseKey === pinned.clauseKey);
    const stepBy = (attester: string, stage: number): RuntimeAttestation => ({
        clauseId: pinned.clauseKey, orderHash: ORDER_HASH, stage, attester,
        contentRef: `0x${"00".repeat(32)}`, blockNumber: 1, universe: "direct",
    });

    for (const [party, address] of [["seller", SELLER], ["buyer", BUYER]] as const) {
        it(`${party}: offered the ladder's first step`, () => {
            const cards = ladderCards(address);
            expect(cards).toHaveLength(1);
            expect(cards[0].eventCode).toBe("started");
            expect(cards[0].action).toMatchObject({ party, stage: 0 });
        });

        it(`${party}: its own step advances its own ladder`, () => {
            expect(ladderCards(address, [stepBy(address, 0)]).map((c) => c.eventCode)).toEqual(["done"]);
        });
    }

    it("the other party's step does not advance this party's ladder", () => {
        expect(ladderCards(BUYER, [stepBy(SELLER, 0)]).map((c) => c.eventCode)).toEqual(["started"]);
    });

    it("a wallet that is neither party is offered nothing", () => {
        expect(ladderCards("0x9999999999999999999999999999999999999999")).toHaveLength(0);
    });
});

// The ladder is the field the spec marks, never the first enum: a stranger's
// process-log clause with an enum field and no mark offers no ladder step.
describe("a process-log clause that marks no ladder offers no ladder step", () => {
    const UNMARKED_SPEC = {
        clauseId: "test-unmarked-log",
        version: 1,
        title: "Unmarked log",
        description: "An attestations-article clause with an enum field and no ladder mark.",
        fields: [{ name: "grade", type: "enum", values: ["low", "high"], required: true }],
        stages: {},
        block: {
            design: { article: "attestations", scope: "agreement", nestsUnder: null, fills: [], composes: null },
            checkout: { catalogueFills: [], profileFills: [] },
            runtime: { interaction: null },
        },
    };
    const pinned = pinSpec(UNMARKED_SPEC);
    const agreements = new Map<string, Agreement>([
        [CHECKOUT_HASH, { ...agreement, clauses: [{ clause: pinned.clauseKey, data: {} }] }],
    ]);

    beforeAll(async () => {
        setClauseSpecFetcher(async () => pinned.bytes);
        await loadClauseSpec(pinned.clauseKey, "mem://test-unmarked-log");
    });

    it("neither party is offered a step of the enum", () => {
        for (const address of [SELLER, BUYER]) {
            const cards = deriveProcessModelFromRuntime(summary, [order], agreements, address, undefined, [])
                .orders.flatMap((o) => o.capabilities)
                .filter((c) => c.action.executionType === "transaction" && c.action.kind === "submit-clause-attestation"
                    && c.action.clauseKey === pinned.clauseKey);
            expect(cards).toEqual([]);
        }
    });
});

// A private set's blinding field (`blinding: true`) is drawn by tooling when
// the content is prepared, so no card offers it as an input: neither a
// private witness stage's form nor a private ladder's companion fields.
describe("cards offer no input for a blinding field", () => {
    const SEAL = { name: "seal", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };
    const PRIVATE_SPEC = {
        clauseId: "test-private-witness-log",
        version: 1,
        title: "Private witness log",
        description: "A private ladder with a companion field, and a private witness stage.",
        fields: [
            { name: "event", type: "enum", values: ["started", "done"], required: true, disposition: "private" },
            { name: "memo", type: "string", required: false, disposition: "private" },
            SEAL,
        ],
        stages: {},
        block: {
            design: { article: "attestations", scope: "agreement", nestsUnder: null, fills: [], composes: null },
            checkout: { catalogueFills: [], profileFills: [] },
            runtime: { interaction: null, ladder: "event" },
        },
    };
    const WITNESS_SPEC = {
        clauseId: "test-private-witness",
        version: 1,
        title: "Private witness",
        description: "A private committed note and a private witness stage.",
        fields: [{ name: "note", type: "string", required: true, disposition: "private" }, SEAL],
        stages: { "1": [{ name: "reading", type: "string", required: true, disposition: "private" }, SEAL] },
    };
    const ladderPin = pinSpec(PRIVATE_SPEC);
    const witnessPin = pinSpec(WITNESS_SPEC);
    const agreements = new Map<string, Agreement>([
        [CHECKOUT_HASH, { ...agreement, clauses: [{ clause: ladderPin.clauseKey, data: {} }, { clause: witnessPin.clauseKey, data: {} }] }],
    ]);

    beforeAll(async () => {
        setClauseSpecFetcher(async (uri) => (uri === "mem://ladder" ? ladderPin.bytes : witnessPin.bytes));
        await loadClauseSpec(ladderPin.clauseKey, "mem://ladder");
        await loadClauseSpec(witnessPin.clauseKey, "mem://witness");
    });

    const cards = (clauseKey: string) => deriveProcessModelFromRuntime(summary, [order], agreements, BUYER, undefined, [])
        .orders.flatMap((o) => o.capabilities)
        .filter((c) => c.action.executionType === "transaction" && c.action.kind === "submit-clause-attestation"
            && c.action.clauseKey === clauseKey);

    it("the witness card's inputs are the stage's fields without the blinding field", () => {
        const witness = cards(witnessPin.clauseKey).find((c) => c.action.executionType === "transaction" && c.action.kind === "submit-clause-attestation" && c.action.stage === 1);
        expect(witness?.inputFields?.map((f) => f.name)).toEqual(["reading"]);
    });

    it("the ladder card's companion inputs leave out the blinding field", () => {
        const ladder = cards(ladderPin.clauseKey).find((c) => c.eventCode === "started");
        expect(ladder?.inputFields?.map((f) => f.name)).toEqual(["memo"]);
    });
});

// A process-log clause that also declares `stages[k]`: its attestation at
// ordinal k is encoded over that stage set (the SDK's `contentFieldsFor`, the
// proof program alike), so the card at k collects the stage set's fields. A
// declared stage past the ladder's last ordinal is a witness like any other.
describe("a process-log ladder at an ordinal that declares a stage set", () => {
    const HYBRID_SPEC = {
        clauseId: "test-hybrid-ladder-log",
        version: 1,
        title: "Hybrid ladder log",
        description: "A ladder whose ordinal 1 and stage 5 declare their own sets.",
        fields: [
            { name: "event", type: "enum", values: ["started", "weighed", "done"], required: true },
            { name: "memo", type: "string", required: false },
        ],
        stages: {
            "1": [{ name: "grams", type: "integer", required: true }],
            "5": [{ name: "reading", type: "string", required: true }],
        },
        block: {
            design: { article: "attestations", scope: "agreement", nestsUnder: null, fills: [], composes: null },
            checkout: { catalogueFills: [], profileFills: [] },
            runtime: { interaction: null, ladder: "event" },
        },
    };
    const pinned = pinSpec(HYBRID_SPEC);
    const agreements = new Map<string, Agreement>([
        [CHECKOUT_HASH, { ...agreement, clauses: [{ clause: pinned.clauseKey, data: {} }] }],
    ]);

    beforeAll(async () => {
        setClauseSpecFetcher(async () => pinned.bytes);
        await loadClauseSpec(pinned.clauseKey, "mem://test-hybrid-ladder-log");
    });

    const cards = (attestations: RuntimeAttestation[] = []) =>
        deriveProcessModelFromRuntime(summary, [order], agreements, SELLER, undefined, attestations)
            .orders.flatMap((o) => o.capabilities)
            .filter((c) => c.action.executionType === "transaction" && c.action.kind === "submit-clause-attestation"
                && c.action.clauseKey === pinned.clauseKey);
    const stepBy = (stage: number): RuntimeAttestation => ({
        clauseId: pinned.clauseKey, orderHash: ORDER_HASH, stage, attester: SELLER,
        contentRef: `0x${"00".repeat(32)}`, blockNumber: 1, universe: "direct",
    });

    it("at an ordinal with no stage set, the card collects the top-level companions", () => {
        const ladder = cards().find((c) => c.eventCode === "started");
        expect(ladder?.inputFields?.map((f) => f.name)).toEqual(["memo"]);
    });

    it("at the ordinal whose stage set is declared, the card collects that set's fields", () => {
        const ladder = cards([stepBy(0)]).find((c) => c.eventCode === "weighed");
        expect(ladder?.action).toMatchObject({ stage: 1 });
        expect(ladder?.inputFields?.map((f) => f.name)).toEqual(["grams"]);
    });

    it("a stage set past the ladder's last ordinal is offered as a witness, and no ladder ordinal is offered twice", () => {
        const stages = cards().map((c) => (c.action.executionType === "transaction" && c.action.kind === "submit-clause-attestation" ? c.action.stage : -1));
        expect(stages.sort()).toEqual([0, 5]);
        const witness = cards().find((c) => c.eventCode === "stage-5");
        expect(witness?.inputFields?.map((f) => f.name)).toEqual(["reading"]);
    });
});
