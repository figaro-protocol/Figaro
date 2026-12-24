import { afterEach, describe, expect, it } from "vitest";
import { projectDocuments as projectHeld, type DocumentLayout } from "@/lib/data/audit/documentProjection";
import { DOCUMENT_LAYOUTS } from "@/lib/data/audit/documentLayouts";
import { OrderState, type Order } from "@/lib/core/store";
import { computeCheckoutHash, type Agreement } from "@figaro-protocol/sdk";
import { _resetClauseSpecCache_TESTING_ONLY, loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { keyOf, pinSpec, primeClauseSpecs } from "./primeClauseSpecs";

afterEach(() => {
    _resetClauseSpecCache_TESTING_ONLY();
});

const ALL = [
    "figaro-commerce", "figaro-courier-process",
    "figaro-geolocation", "figaro-cargo", "figaro-freight-class", "figaro-handoff",
];

const mkOrder = (o: Partial<Order> & Pick<Order, "orderHash" | "seller">): Order => ({
    processId: "0xPROC", buyer: "0xBUYER", token: "0xToKeN",
    runningTotal: 0n, payment: 0n, state: OrderState.Active,
    sellerBond: 0n, buyerBond: 0n, salt: 0n, commitDeadline: 0n, ...o,
});

/** A followed order's hash, for a topology leaf. */
const PARENT = `0x${"0a".repeat(32)}`;

/** `projectDocuments` over orders committed as the chain commits them: each
 *  order's `checkoutHash` is the merkle root of the agreement held for it
 *  (the test names the pair by any key), so each agreement is its order's. */
const projectDocuments: typeof projectHeld = (layouts, orders, agreements, taxNumberOf) => {
    const held = new Map<string, Agreement>();
    const committed = orders.map((order) => {
        const agreement = order.checkoutHash ? agreements.get(order.checkoutHash) : undefined;
        if (!agreement) return order;
        const checkoutHash = computeCheckoutHash(agreement);
        held.set(checkoutHash, agreement);
        return { ...order, checkoutHash };
    });
    return projectHeld(layouts, committed, held, taxNumberOf);
};

/** An agreement over the named clauses; `follows`, when given, is its
 *  topology leaf — the orders it follows. */
const agreement = (clauseEntries: { clause: string; data: Record<string, unknown> }[], follows?: string[]): Agreement =>
    ({ clauses: clauseEntries.map((s) => ({ ...s, clause: keyOf(s.clause) })), ...(follows === undefined ? {} : { follows }) } as unknown as Agreement);

const commerce = (lineItems: { name: string; quantity: number }[]) =>
    ({ clause: "figaro-commerce", data: { lineItems } });

const doc = (docs: ReturnType<typeof projectDocuments>, genre: string) => docs.filter((d) => d.genre === genre);

describe("projectDocuments — generic engine over declared assemblies", () => {
    it("commercial-invoice: one per SELLER, applies where a commerce leaf exists", async () => {
        await primeClauseSpecs(ALL);
        const orders = [
            mkOrder({ orderHash: "0xA", seller: "0xMERCHANT", payment: 100n, checkoutHash: "0xhA" }),
            mkOrder({ orderHash: "0xB", seller: "0xCOURIER", payment: 40n, checkoutHash: "0xhB" }),
        ];
        const agreements = new Map<string, Agreement>([
            ["0xhA", agreement([commerce([{ name: "Margherita", quantity: 1 }])])],
            ["0xhB", agreement([commerce([{ name: "Delivery", quantity: 1 }])])],
        ]);
        const docs = projectDocuments(DOCUMENT_LAYOUTS, orders, agreements);
        const invoices = doc(docs, "commercial-invoice");
        expect(invoices).toHaveLength(2); // one per seller — not one per process

        const merchant = invoices.find((d) => d.header.some((h) => h.value === "0xMERCHANT"))!;
        expect(merchant.header.map((h) => h.label)).toContain("Seller (BG-4)");
        expect(merchant.lines!.rows).toEqual([["0xA", "Margherita", "100"]]);
        expect(merchant.lines!.total).toMatchObject({ value: "100" });
    });

    it("commercial-invoice: names a party's tax number, and has no row for a party that stated none", async () => {
        await primeClauseSpecs(ALL);
        const orders = [mkOrder({ orderHash: "0xA", seller: "0xS", payment: 5n, checkoutHash: "0xh" })];
        const agreements = new Map([["0xh", agreement([commerce([{ name: "Part", quantity: 1 }])])]]);
        const labels = (taxNumberOf?: Parameters<typeof projectDocuments>[3]) =>
            doc(projectDocuments(DOCUMENT_LAYOUTS, orders, agreements, taxNumberOf), "commercial-invoice")[0].header;

        const named = labels((_o, party) => (party === "seller" ? "IT01234567890" : undefined));
        expect(named.find((h) => h.label === "Seller tax identifier")?.value).toBe("IT01234567890");
        expect(named.some((h) => h.label === "Buyer tax identifier")).toBe(false);
        // The seller's row follows the seller's.
        expect(named.map((h) => h.label).indexOf("Seller tax identifier")).toBe(named.map((h) => h.label).indexOf("Seller (BG-4)") + 1);
        // No reader given: no document names one.
        expect(labels().some((h) => h.label.endsWith("tax identifier"))).toBe(false);
    });

    it("commercial-invoice: the currency is the commitment's token, never a clause's copy", async () => {
        await primeClauseSpecs(ALL);
        const currencyOf = (agreements: Map<string, Agreement>) => doc(
            projectDocuments(DOCUMENT_LAYOUTS, [mkOrder({ orderHash: "0xA", seller: "0xS", payment: 5n, checkoutHash: "0xh" })], agreements),
            "commercial-invoice",
        )[0].header.find((h) => h.label === "Currency (BT-5)")!.value;
        // No clause names a token: the commitment's stands.
        expect(currencyOf(new Map([["0xh", agreement([commerce([{ name: "Part", quantity: 1 }])])]]))).toBe("0xToKeN");
        // A clause that names another token is not read.
        const disagreeing = agreement([commerce([{ name: "Part", quantity: 1 }])]);
        disagreeing.clauses[0].data = { ...disagreeing.clauses[0].data, currency: "0xOTHER" };
        expect(currencyOf(new Map([["0xh", disagreeing]]))).toBe("0xToKeN");
    });

    it("bill-of-lading: one per CARRIAGE LEG, with generic cargo/freight leaf parts", async () => {
        await primeClauseSpecs(ALL);
        const carriage = agreement([
            { clause: "figaro-courier-process", data: {} },
            { clause: "figaro-geolocation", data: { origin: "9q8yy", destination: "9q8yyk8yu" } },
            { clause: "figaro-cargo", data: { massGrams: 500, volumeMl: 1000 } },
            { clause: "figaro-freight-class", data: { nmfcClass: "100" } },
            { clause: "figaro-handoff", data: { handoff: "face-to-face" } },
            commerce([{ name: "Delivery", quantity: 1 }]),
        ], [PARENT]);
        const docs = projectDocuments(
            DOCUMENT_LAYOUTS,
            [mkOrder({ orderHash: "0xC", seller: "0xCOURIER", payment: 40n, checkoutHash: "0xh" })],
            new Map([["0xh", carriage]]),
        );
        const bols = doc(docs, "bill-of-lading");
        expect(bols).toHaveLength(1);
        const bol = bols[0];
        expect(bol.header.find((h) => h.label === "Carrier")!.value).toBe("0xCOURIER");
        expect(bol.header.find((h) => h.label === "Origin")!.value).toBe("9q8yy");
        expect(bol.header.find((h) => h.label === "Destination")!.value).toBe("9q8yyk8yu");
        const cargoClause = bol.leafParts!.find((s) => s.label === "Cargo")!;
        expect(cargoClause.entries).toEqual(expect.arrayContaining([
            { key: "massGrams", value: "500" },
            { key: "volumeMl", value: "1000" },
        ]));
        expect(bol.leafParts!.map((s) => s.label)).toContain("Freight class");
        // The carriage order also has a commerce leaf → the courier's invoice emits too.
        expect(doc(docs, "commercial-invoice")).toHaveLength(1);
    });

    it("bill-of-lading parties come from the topology: shipper = the followed order's seller, consignee = the buyer", async () => {
        await primeClauseSpecs(ALL);
        const leg = agreement([
            { clause: "figaro-courier-process", data: {} },
            { clause: "figaro-geolocation", data: { origin: "9q8yy", destination: "9q8yyk8yu" } },
            { clause: "figaro-handoff", data: { handoff: "face-to-face" } },
        ], [PARENT]);
        const root = agreement([commerce([{ name: "Pizza", quantity: 1 }])], []);
        const docs = projectDocuments(
            DOCUMENT_LAYOUTS,
            [
                mkOrder({ orderHash: PARENT, seller: "0xMERCHANT", checkoutHash: "0xhRoot" }),
                mkOrder({ orderHash: "0xLEG", seller: "0xCOURIER", checkoutHash: "0xhLeg" }),
            ],
            new Map([["0xhRoot", root], ["0xhLeg", leg]]),
        );
        const bols = doc(docs, "bill-of-lading");
        expect(bols).toHaveLength(1);
        const value = (label: string) => bols[0].header.find((h) => h.label === label)!.value;
        expect(value("Carrier")).toBe("0xCOURIER");
        expect(value("Shipper / consignor")).toBe("0xMERCHANT");
        expect(value("Consignee")).toBe("0xBUYER");
        expect(value("Shipper / consignor")).not.toBe(value("Consignee"));
    });

    it("emits NO bill-of-lading for a sub-order whose clauses do not make it a shipment", async () => {
        await primeClauseSpecs([...ALL, "figaro-merchant-process", "figaro-content-handoff"]);
        const subOrder = (clauses: { clause: string; data: Record<string, unknown> }[]) => agreement(clauses, [PARENT]);
        for (const shape of [
            // a merchant's process log (an inspection, a customs filing): no route, no hand-off of goods
            [{ clause: "figaro-merchant-process", data: {} }],
            // a forwarder's leg: a route and a log, but nobody carries the goods
            [{ clause: "figaro-merchant-process", data: {} }, { clause: "figaro-geolocation", data: { origin: "a", destination: "b" } }],
            // a digital deliverable: a hand-off of content, not of goods
            [{ clause: "figaro-content-handoff", data: { contentHandoff: "ipfs" } }, { clause: "figaro-geolocation", data: { origin: "a", destination: "b" } }],
        ]) {
            const docs = projectDocuments(
                DOCUMENT_LAYOUTS,
                [mkOrder({ orderHash: "0xS", seller: "0xS", checkoutHash: "0xh" })],
                new Map([["0xh", subOrder(shape)]]),
            );
            expect(doc(docs, "bill-of-lading")).toHaveLength(0);
        }
    });

    it("emits NO bill-of-lading for a non-carriage order", async () => {
        await primeClauseSpecs(ALL);
        const docs = projectDocuments(
            DOCUMENT_LAYOUTS,
            [mkOrder({ orderHash: "0xA", seller: "0xS", payment: 10n, checkoutHash: "0xh" })],
            new Map([["0xh", agreement([commerce([{ name: "Item", quantity: 1 }])])]]),
        );
        expect(doc(docs, "bill-of-lading")).toHaveLength(0);
        expect(doc(docs, "commercial-invoice")).toHaveLength(1);
    });

    it("a NEW genre is a data entry — the engine renders an unseen assembly with zero code", async () => {
        await primeClauseSpecs(["figaro-commerce"]);
        const packingList: DocumentLayout = {
            genre: "packing-list", title: "Packing list", scope: "order",
            appliesWhen: { hasPricedLines: true },
            header: [{ label: "For order", ref: { orderHash: true } }],
            lines: { fields: [{ label: "Item", ref: { lineItemNames: true } }] },
        };
        const docs = projectDocuments(
            [packingList],
            [mkOrder({ orderHash: "0xA", seller: "0xS", checkoutHash: "0xh" })],
            new Map([["0xh", agreement([commerce([{ name: "Widget", quantity: 2 }])])]]),
        );
        expect(docs).toHaveLength(1);
        expect(docs[0].title).toBe("Packing list");
        expect(docs[0].lines!.rows).toEqual([["Widget ×2"]]);
    });
});

// ── A document reads the marks a spec declares, never a field's name ──────────

/** Serve one spec of the test's own to the spec cache, as the registry read does. */
async function serveSpec(spec: Record<string, unknown>): Promise<string> {
    const pinned = pinSpec(spec);
    setClauseSpecFetcher(async () => pinned.bytes);
    await loadClauseSpec(pinned.clauseKey, `mem://${String(spec.clauseId)}`);
    return pinned.clauseKey;
}

const strangerSpec = (clauseId: string, fields: { name: string; type: string; values?: string[] }[], block: Record<string, unknown>) => ({
    clauseId, version: 1, title: clauseId, description: "A clause no reference spec matches.",
    fields: fields.map((f) => ({ required: true, ...f })),
    stages: {},
    block: { design: { article: "logistics" }, ...block },
});

const byKey = (clauses: { clause: string; data: Record<string, unknown> }[], follows?: string[]): Agreement =>
    ({ clauses, ...(follows === undefined ? {} : { follows }) } as unknown as Agreement);

const bolOf = (agreementUnderTest: Agreement) => doc(projectDocuments(
    DOCUMENT_LAYOUTS,
    [mkOrder({ orderHash: "0xC", seller: "0xCARRIER", checkoutHash: "0xh" })],
    new Map([["0xh", agreementUnderTest]]),
), "bill-of-lading");

describe("document layouts read the marks a clause's spec declares", () => {
    it("a stranger's route, carriage and cargo clauses, under their own field names, make a bill of lading", async () => {
        const route = await serveSpec(strangerSpec("stranger-lane",
            [{ name: "pickupCell", type: "string" }, { name: "dropoffCell", type: "string" }],
            { checkout: { endpoints: { from: "pickupCell", to: "dropoffCell" } } }));
        const carriage = await serveSpec(strangerSpec("stranger-tender",
            [{ name: "tenderedHow", type: "string" }],
            { runtime: { documentPart: "carriage" } }));
        const cargo = await serveSpec(strangerSpec("stranger-load",
            [{ name: "loadKg", type: "integer" }],
            { runtime: { documentPart: "cargo" } }));
        const bols = bolOf(byKey([
            { clause: route, data: { pickupCell: "u4pru", dropoffCell: "u4prv" } },
            { clause: carriage, data: { tenderedHow: "dock" } },
            { clause: cargo, data: { loadKg: 12 } },
        ], [PARENT]));
        expect(bols).toHaveLength(1);
        const value = (label: string) => bols[0].header.find((h) => h.label === label)!.value;
        expect(value("Origin")).toBe("u4pru");
        expect(value("Destination")).toBe("u4prv");
        expect(bols[0].leafParts).toEqual([
            { label: "Cargo", entries: [{ key: "loadKg", value: "12" }] },
            { label: "Mode of carriage", entries: [{ key: "tenderedHow", value: "dock" }] },
        ]);
    });

    it("a stranger's delivery-terms clause fills the invoice's delivery terms", async () => {
        await primeClauseSpecs(["figaro-commerce"]);
        const terms = await serveSpec(strangerSpec("stranger-terms",
            [{ name: "termCode", type: "string" }],
            { runtime: { documentPart: "delivery-terms" } }));
        const agreementUnderTest = agreement([commerce([{ name: "Part", quantity: 1 }])]);
        agreementUnderTest.clauses.push({ clause: terms, data: { termCode: "DAP" } } as Agreement["clauses"][number]);
        const invoice = doc(projectDocuments(
            DOCUMENT_LAYOUTS,
            [mkOrder({ orderHash: "0xA", seller: "0xS", payment: 5n, checkoutHash: "0xh" })],
            new Map([["0xh", agreementUnderTest]]),
        ), "commercial-invoice")[0];
        expect(invoice.leafParts).toEqual([{ label: "Delivery terms", entries: [{ key: "termCode", value: "DAP" }] }]);
    });

    it("the reference clauses, with their marks, fill the bill of lading's sections", async () => {
        await primeClauseSpecs([...ALL, "figaro-incoterms"]);
        const bols = doc(projectDocuments(
            DOCUMENT_LAYOUTS,
            [mkOrder({ orderHash: "0xC", seller: "0xCOURIER", checkoutHash: "0xh" })],
            new Map([["0xh", agreement([
                { clause: "figaro-geolocation", data: { origin: "9q8yy", destination: "9q8yyk8yu" } },
                { clause: "figaro-cargo", data: { massGrams: 500 } },
                { clause: "figaro-freight-class", data: { nmfcClass: "100" } },
                { clause: "figaro-incoterms", data: { incotermsRule: "FOB" } },
                { clause: "figaro-handoff", data: { handoff: "face-to-face" } },
            ], [PARENT])]]),
        ), "bill-of-lading");
        expect(bols).toHaveLength(1);
        expect(bols[0].leafParts!.map((s) => s.label)).toEqual(["Cargo", "Freight class", "Delivery terms", "Mode of carriage"]);
    });

    it("clauses with fields of the reference's names and no marks make no bill of lading and fill no section", async () => {
        const route = await serveSpec(strangerSpec("unmarked-route",
            [{ name: "origin", type: "string" }, { name: "destination", type: "string" }], {}));
        const handoff = await serveSpec(strangerSpec("unmarked-handoff", [{ name: "handoff", type: "string" }], {}));
        const cargo = await serveSpec(strangerSpec("unmarked-cargo", [{ name: "massGrams", type: "integer" }], {}));
        const terms = await serveSpec(strangerSpec("unmarked-terms", [{ name: "incotermsRule", type: "string" }], {}));
        const clauses = [
            { clause: route, data: { origin: "a", destination: "b" } },
            { clause: handoff, data: { handoff: "face-to-face" } },
            { clause: cargo, data: { massGrams: 1 } },
            { clause: terms, data: { incotermsRule: "FOB" } },
        ];
        expect(bolOf(byKey(clauses, [PARENT]))).toHaveLength(0);
        const always: DocumentLayout = {
            genre: "probe", title: "Probe", scope: "order", appliesWhen: { always: true },
            header: [{ label: "Origin", ref: { routeEnd: "from" } }],
            leafParts: [{ label: "Cargo", part: "cargo" }, { label: "Delivery terms", part: "delivery-terms" }],
        };
        const [probe] = projectDocuments([always], [mkOrder({ orderHash: "0xC", seller: "0xS", checkoutHash: "0xh" })], new Map([["0xh", byKey(clauses)]]));
        expect(probe.header).toEqual([{ label: "Origin", value: "" }]);
        expect(probe.leafParts).toEqual([]);
    });

    it("a route mark the spec's own fields contradict marks nothing", async () => {
        const route = await serveSpec(strangerSpec("contradicted-lane",
            [{ name: "pickupCell", type: "string" }],
            { checkout: { endpoints: { from: "pickupCell", to: "dropoffCell" } } }));
        const carriage = await serveSpec(strangerSpec("stranger-tender-2",
            [{ name: "tenderedHow", type: "string" }],
            { runtime: { documentPart: "carriage" } }));
        expect(bolOf(byKey([
            { clause: route, data: { pickupCell: "u4pru", dropoffCell: "u4prv" } },
            { clause: carriage, data: { tenderedHow: "dock" } },
        ], [PARENT]))).toHaveLength(0);
    });
});

// ── Financial statements as documents ──────────────────────────────────────────

import { statementsDocument } from "@/lib/data/audit/documentProjection";
import {
    FINANCIAL_STATEMENT_LEGEND,
    projectAllFinancialStatements as sdkAllStatements,
    projectFinancialStatements as sdkStatements,
} from "@figaro-protocol/sdk/derive";
import { calculateBonds } from "@figaro-protocol/sdk";

/** The SDK's statements of one process or one seller, as the document the
 *  audit page and the evidence file draw. */
const projectFinancialStatements = (orders: readonly Order[], scope: "process" | "seller", id: string) =>
    statementsDocument(sdkStatements(orders, scope === "process" ? { kind: "process", processId: id } : { kind: "seller", seller: id }));
const projectAllFinancialStatements = (orders: readonly Order[], processId: string) =>
    sdkAllStatements(orders, processId).map(statementsDocument);

const withBonds = (o: Partial<Order> & Pick<Order, "orderHash" | "seller">): Order => {
    const base = mkOrder({ payment: 100n, runningTotal: 100n, ...o });
    const { buyerBond, sellerBond } = calculateBonds(base.runningTotal, base.payment);
    return { ...base, buyerBond, sellerBond };
};

/** The Core's arithmetic at commit: the buyer bonds twice the payment, the
 *  seller twice the running total (`FigaroCore.commit`). */
const coreBonds = (payment: bigint, runningTotal: bigint) => ({ buyer: 2n * payment, seller: 2n * runningTotal });

/** The two orders of one process: the root order's running total is its
 *  payment; the second order's running total is the sum of both payments. */
const twoOrders = (state: OrderState): Order[] => [
    withBonds({ orderHash: "0xA", seller: "0xS1", payment: 100n, runningTotal: 100n, state }),
    withBonds({ orderHash: "0xB", seller: "0xS2", payment: 40n, runningTotal: 140n, state }),
];
const ROOT = coreBonds(100n, 100n);
const SECOND = coreBonds(40n, 140n);

/** The part of a statement whose label starts with `prefix`. */
const part = (doc: ReturnType<typeof projectFinancialStatements>, prefix: string) =>
    doc.leafParts!.find((s) => s.label.startsWith(prefix));
const entry = (entries: { key: string; value: string }[], key: string) => {
    const e = entries.find((x) => x.key === key);
    expect(e, key).toBeDefined();
    return BigInt(e!.value);
};
const NO_RESULT_ROW = /equity|earnings|income|sales|cost|profit/i;

describe("projectFinancialStatements — the consolidated statement is the process's ledger", () => {
    it("open process: the balance held equals the buyer's and the sellers' claims, with no equity and no income row", () => {
        const doc = projectFinancialStatements(twoOrders(OrderState.Active), "process", "0xPROC");
        expect(doc.leafParts!.map((s) => s.label)).toEqual(["Balance sheet · 0xtoken"]);
        for (const s of doc.leafParts!) for (const e of s.entries) expect(e.key).not.toMatch(NO_RESULT_ROW);
        const bs = part(doc, "Balance sheet")!.entries;
        expect(entry(bs, "Balance held (Σ2P + Σ2G)")).toBe(ROOT.buyer + ROOT.seller + SECOND.buyer + SECOND.seller);
        expect(entry(bs, "Buyer's claim (Σ2P)")).toBe(ROOT.buyer + SECOND.buyer);
        expect(entry(bs, "Sellers' claims (Σ2G)")).toBe(ROOT.seller + SECOND.seller);
        expect(entry(bs, "Payment payable to sellers")).toBe(0n);
        expect(entry(bs, "Balance held (Σ2P + Σ2G)")).toBe(
            entry(bs, "Buyer's claim (Σ2P)") + entry(bs, "Sellers' claims (Σ2G)") + entry(bs, "Payment payable to sellers"),
        );
        // Two commit legs per open order, no resolve leg.
        expect(doc.lines!.rows).toHaveLength(4);
        expect(doc.lines!.columns).toEqual(["kind", "order", "party", "amount"]);
        expect((doc as unknown as { lineItems?: unknown }).lineItems).toBeUndefined();
    });

    it("resolved process: every balance stands at zero", () => {
        const doc = projectFinancialStatements(twoOrders(OrderState.Resolved), "process", "0xPROC");
        const bs = part(doc, "Balance sheet")!.entries;
        expect(bs.length).toBeGreaterThan(0);
        for (const e of bs) expect(e.value, e.key).toBe("0");
        for (const s of doc.leafParts!) for (const e of s.entries) expect(e.key).not.toMatch(NO_RESULT_ROW);
        // What resolution paid: 2G + P to each seller, 2P − P to the buyer.
        const paid = doc.lines!.rows.filter((r) => r[0] === "resolve-seller-payout").map((r) => BigInt(r[3]));
        expect(paid).toEqual([ROOT.seller + 100n, SECOND.seller + 40n]);
        const refunded = doc.lines!.rows.filter((r) => r[0] === "resolve-buyer-refund").map((r) => BigInt(r[3]));
        expect(refunded).toEqual([ROOT.buyer - 100n, SECOND.buyer - 40n]);
    });

    it("projectAllFinancialStatements: one per seller + one consolidated", () => {
        const docs = projectAllFinancialStatements(twoOrders(OrderState.Active), "0xPROC");
        expect(docs.filter((d) => d.genre === "financial-statements-seller")).toHaveLength(2);
        expect(docs.filter((d) => d.genre === "financial-statements-process")).toHaveLength(1);
    });
});

describe("projectFinancialStatements — a seller's statement holds only that seller's position", () => {
    const sellerOf = (state: OrderState) =>
        projectAllFinancialStatements(twoOrders(state), "0xPROC")
            .find((d) => d.genre === "financial-statements-seller" && d.header.some((h) => h.value === "0xS2"))!;

    it("open order: its own bond held by the Core, no buyer's bond, no payment yet", () => {
        const doc = sellerOf(OrderState.Active);
        const keys = doc.leafParts!.flatMap((s) => s.entries.map((e) => e.key));
        expect(keys.some((k) => /buyer/i.test(k))).toBe(false);
        expect(entry(part(doc, "Balance sheet")!.entries, "Own bonds held by the Core (Σ2G)")).toBe(SECOND.seller);
        expect(entry(part(doc, "Income statement")!.entries, "Payments received (ΣP resolved)")).toBe(0n);
        // Only the seller's own leg moves in its cash flow.
        expect(doc.lines!.rows.map((r) => [r[0], r[2]])).toEqual([["commit-seller-deposit", "0xS2"]]);
        expect(BigInt(doc.lines!.rows[0][3])).toBe(SECOND.seller);
    });

    it("resolved order: the bond refunded, the payment received", () => {
        const doc = sellerOf(OrderState.Resolved);
        expect(entry(part(doc, "Balance sheet")!.entries, "Own bonds held by the Core (Σ2G)")).toBe(0n);
        expect(entry(part(doc, "Income statement")!.entries, "Payments received (ΣP resolved)")).toBe(40n);
        expect(doc.lines!.rows.map((r) => [r[0], r[2], BigInt(r[3])])).toEqual([
            ["commit-seller-deposit", "0xS2", SECOND.seller],
            ["resolve-seller-payout", "0xS2", SECOND.seller + 40n],
        ]);
    });
});

// ── The legend: every label the statements emit is explained ───────────────────

describe("financial statements legend — derived from the projection's own labels", () => {
    // One open order and one resolved order, so every row key AND every
    // cash-flow kind (commit and resolve) is emitted; the wallet scope adds
    // the buyer's rows of a wallet, and the order fee its first seller paid
    // with the commit it sent adds the fee's row and leg.
    const orders = [
        { ...withBonds({ orderHash: "0xA", seller: "0xS1", payment: 100n, runningTotal: 100n }), orderFee: { payer: "0xS1", amount: 5n } },
        withBonds({ orderHash: "0xB", seller: "0xS2", payment: 40n, runningTotal: 140n, state: OrderState.Resolved }),
    ];
    const docs = [
        ...projectAllFinancialStatements(orders, "0xPROC"),
        statementsDocument(sdkStatements(orders, { kind: "wallet", wallet: "0xS1" })),
    ];

    it("every emitted row key and cash-flow kind has a legend entry, on every statement", () => {
        for (const d of docs) {
            const emitted = [
                ...d.leafParts!.flatMap((s) => s.entries.map((e) => e.key)),
                ...d.lines!.rows.map((r) => r[0]),
            ];
            const legendKeys = d.legend!.map((l) => l.key);
            for (const key of emitted) {
                expect(Object.keys(FINANCIAL_STATEMENT_LEGEND), key).toContain(key);
                expect(legendKeys, key).toContain(key);
            }
            // …and the legend explains nothing the statement does not show.
            for (const key of legendKeys) expect(emitted, key).toContain(key);
        }
    });

    it("the statements together explain every label in the map, and nothing else", () => {
        const explained = new Set(docs.flatMap((d) => d.legend!.map((l) => l.key)));
        expect([...explained].sort()).toEqual(Object.keys(FINANCIAL_STATEMENT_LEGEND).sort());
        expect(docs.every((d) => d.legend!.every((l) => l.description.length > 0))).toBe(true);
    });

    it("Σ2P and Σ2G are the bonds: the buyer's twice the payment, the sellers' twice the running total", () => {
        expect(FINANCIAL_STATEMENT_LEGEND["Buyer's claim (Σ2P)"]).toMatch(/buyer's bonds.*twice each payment/);
        expect(FINANCIAL_STATEMENT_LEGEND["Sellers' claims (Σ2G)"]).toMatch(/sellers' bonds.*twice each order's running total/);
    });

    it("no orders: no rows, no legend", () => {
        expect(projectFinancialStatements([], "process", "0xPROC").legend).toBeUndefined();
    });
});
