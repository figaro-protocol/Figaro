/**
 * Agreement projection — the off-chain validation sign gate (`assertAgreementSignable`,
 * the ONE thrower every signature routes through) and the golden-vector
 * byte-exactness of `buildOrderAgreement` + `buildProcessDesign`.
 *
 * The SpecSource is built from the canonical off-chain specs (`clauses/*.json`)
 * via `parseClauseSpec` + `parseProjectionHints` — the same construction any
 * consumer performs on registry-fetched spec JSON. (The frontend's cache
 * adapter does exactly this against the list of keys under the clause kind → IPFS.)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    agreementHashOf,
    processDesignHashOf,
    assertAgreementSignable,
    assertPublicFormAnswerable,
    buildProcessDesign,
    composeOrderAgreement,
    deriveProcessDesignSlug,
    withholdClauseContent,
    buildOrderAgreement,
    canonicalize,
    computeCheckoutHash,
    publicForm,
    hashClauseData,
    parseProjectionHints,
    pinnedAgreement,
    readBlockHints,
    serializeProcessDesign,
    specHasPrivateField,
    specIsProcessLog,
    validateCommitmentAgreement,
    validatePublicFormAgreement,
    warnProcessLogFillsTrap,
    withClauseBlinding,
    type Agreement,
    type HydratedProcessDesign,
    type ProjectionSpecView,
    type SpecSource,
    type Commitment,
} from "../src/index.js";
import * as sdk from "../src/index.js";
import { namedPrivateFieldIssues, parseFieldNameMark, readProjectionHints, specCheckoutDerivations, withPrivateFieldTree, withSpecDefaults } from "../src/projection.js";
import { DESIGNER_DOCUMENTS, DESIGNER_EVENTS, keyOf, rawSpecOf, specSourceFromFixtures, specSourceOf, specSourceWithRegistrations, viewOf, BLINDING_FIELD, OPEN_FIELD, SECRET_FIELD, clauseNames } from "./specFixtures.js";
import { hydrateAuthored } from "./hydrate.js";
import { madeUpCommitment, entryOf, rootOrZero } from "./madeUpCommitment.js";
import { BUYER, SELLER2 as SELLER, TOKEN } from "./parties.js";
import { word, upperHex } from "./hex.js";

/** `SELLER` is the golden vectors' seller: the frozen agreements carry its address. */
const OTHER_TOKEN = "0x0000000000000000000000000000000000000002" as const;
/** The commitment being signed: the gate reads its token, and the clauses
 *  carry no copy of its token or its payment. */
const COMMITMENT = madeUpCommitment({ seller: SELLER });
const OTHER_COMMITMENT: Commitment = { ...COMMITMENT, token: OTHER_TOKEN };
/** A commitment joining an open process: its `processId` names the process. */
const JOINING_COMMITMENT: Commitment = { ...COMMITMENT, processId: `0x${"9a".repeat(32)}` };

const SPECS = specSourceFromFixtures([
    "figaro-commerce",
    "figaro-applicable-law",
    "figaro-geolocation",
    "figaro-merchant-process",
    "figaro-utility-token",
]);

/** The commerce clause as a designer composes it on an order: selected,
 *  with no design fill. */
const COMMERCE = { [keyOf("figaro-commerce")]: {} };

function commerceData() {
    return {
        lineItems: [{ itemId: "item-1", name: "Test item", quantity: 1, unitPrice: "1" }],
    };
}

/** The root and the child that follows it: the orders most designs below are built from. */
const ORDERS = [
    { orderHash: "synthetic-root", follows: [] },
    { orderHash: "synthetic-child", follows: ["synthetic-root"] },
];

/** Where each issue stands, as `clause:path`. */
const placesOf = (issues: readonly { clause: string; path: string }[]) => issues.map((i) => `${i.clause}:${i.path}`);

/** The provenance an order under the design's `index`-th entry signs. */
const provenanceOf = ({ processDesign }: Pick<HydratedProcessDesign, "processDesign">, index = 0) => ({
    agreementHash: processDesign.agreements[index].agreementHash, processDesignHash: processDesignHashOf(processDesign),
});

/** A view of a spec no file holds: its identity is its id and `clauseKey`. */
const bareView = (clauseId: string, clauseKey: `0x${string}`, rest: Partial<ProjectionSpecView> & Pick<ProjectionSpecView, "fields">): ProjectionSpecView =>
    ({ clauseId, clauseKey, version: 1, title: clauseId, description: clauseId, ...rest });

/** root → child → grandchild, the grandchild following both. The root and the
 *  grandchild bind one registered agreement, commerce alone; the child binds
 *  commerce with a process log. */
function threeOrderDesign() {
    const built = buildProcessDesign({
        orders: [
            { orderHash: "root", follows: [] },
            { orderHash: "child", follows: ["root"] },
            { orderHash: "grandchild", follows: ["root", "child"] },
        ],
        clausesByOrderId: { root: COMMERCE, child: { ...COMMERCE, [keyOf("figaro-merchant-process")]: {} }, grandchild: COMMERCE },
        specs: SPECS,
    });
    const design: HydratedProcessDesign = { processDesign: built.processDesign, agreements: built.agreements };
    const [rootEntry, childEntry, grandchildEntry] = built.processDesign.agreements;
    return { design, rootEntry, childEntry, grandchildEntry, processDesignHash: processDesignHashOf(built.processDesign) };
}

/** The two agreements the golden vectors freeze: the spec defaults, and the
 *  process log's empty anchor. */
const goldenDefaults = () => buildOrderAgreement(BUYER, SELLER, {
    [keyOf("figaro-commerce")]: commerceData(),
    [keyOf("figaro-applicable-law")]: { applicableLaw: "US-NY", forum: "us-federal-court" },
}, SPECS);
const goldenLog = () => buildOrderAgreement(BUYER, SELLER, {
    [keyOf("figaro-commerce")]: commerceData(),
    [keyOf("figaro-merchant-process")]: {},
}, SPECS);

/** A built design of one agreement, as a buyer who picked it holds it. */
function pickedOf(built: ReturnType<typeof buildProcessDesign>): HydratedProcessDesign {
    const [entry] = built.processDesign.agreements;
    return {
        processDesign: built.processDesign,
        agreements: { [entry.agreementHash.toLowerCase() as `0x${string}`]: built.agreements[entry.agreementHash] },
    };
}

describe("assertAgreementSignable — the shared sign gate", () => {
    it("passes a conforming agreement whose hash matches its merkle root", () => {
        const { agreement, checkoutHash } = goldenDefaults();
        expect(() => assertAgreementSignable(agreement, checkoutHash, SPECS, COMMITMENT, null)).not.toThrow();
    });

    it("signs the provenance leaf under the root and refuses a provenance that is not two 32-byte keys", () => {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, { [keyOf("figaro-commerce")]: commerceData() }, SPECS);
        const design = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: COMMERCE }] });
        const named = { ...agreement, follows: [], provenance: provenanceOf(design) };
        expect(() => assertAgreementSignable(named, computeCheckoutHash(named), SPECS, COMMITMENT, design)).not.toThrow();
        // The root without the provenance leaf is not this agreement's.
        expect(() => assertAgreementSignable(named, computeCheckoutHash(agreement), SPECS, COMMITMENT, design)).toThrow(/merkle/);
        // An agreement naming a design no one read is refused.
        expect(() => assertAgreementSignable(named, computeCheckoutHash(named), SPECS, COMMITMENT, null)).toThrow(/was not read/);
        const malformed = { ...agreement, follows: [], provenance: { agreementHash: `0x${"6f".repeat(32)}`, processDesignHash: "0x5e" } as const };
        expect(() => assertAgreementSignable(malformed, computeCheckoutHash(agreement), SPECS, COMMITMENT, null))
            .toThrow(/32-byte/);
    });

    it("refuses a hand-built design with a clause key at two levels, in all four validators", () => {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, { [keyOf("figaro-commerce")]: commerceData() }, SPECS);
        const twice = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: COMMERCE }], processDesignClauses: COMMERCE });
        const named = { ...agreement, follows: [], provenance: provenanceOf(twice) };
        const args = [named, computeCheckoutHash(named), SPECS, COMMITMENT, twice] as const;
        const refused = /a clause key stands at one level only/;
        for (const check of [validateCommitmentAgreement(...args), validatePublicFormAgreement(...args)]) {
            expect(check.ok).toBe(false);
            expect(check.issues.map((i) => i.message)).toEqual([expect.stringMatching(refused)]);
        }
        expect(() => assertAgreementSignable(...args)).toThrow(refused);
        expect(() => assertPublicFormAnswerable(...args)).toThrow(refused);
    });

    it("each thrower names what is refused, and whether it was to be signed or answered", () => {
        const unread = { ...goldenDefaults().agreement, provenance: null } as unknown as Agreement;
        const args = [unread, word(0), SPECS, COMMITMENT, null, "This quote"] as const;
        expect(() => assertAgreementSignable(...args)).toThrow(/^This quote isn't valid to sign yet: /);
        expect(() => assertPublicFormAnswerable(...args)).toThrow(/^This quote isn't valid to answer yet: /);
    });

    it("gives a refused content as the one reason, whatever hash was handed over", () => {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, { [keyOf("figaro-commerce")]: { lineItems: 5 } }, SPECS);
        expect(placesOf(validateCommitmentAgreement(agreement, word(0), SPECS, COMMITMENT, null).issues)).toEqual([`${keyOf("figaro-commerce")}:$.lineItems`]);
    });

    it("throws on a clause violating its clause spec, naming clause + path", () => {
        // Prose fails applicable-law's jurisdiction-token pattern — the exact
        // shape a counter-signer must refuse even when the hash matches.
        const { agreement, checkoutHash } = buildOrderAgreement(BUYER, SELLER, {
            [keyOf("figaro-commerce")]: commerceData(),
            [keyOf("figaro-applicable-law")]: { applicableLaw: "State of New York, USA" },
        }, SPECS);
        expect(() => assertAgreementSignable(agreement, checkoutHash, SPECS, COMMITMENT, null))
            .toThrow(/figaro-applicable-law \$\.applicableLaw/);
    });

    it("throws when the hash being signed is not the agreement's merkle root", () => {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, {
            [keyOf("figaro-commerce")]: commerceData(),
        }, SPECS);
        const wrongHash = `0x${"ab".repeat(32)}` as `0x${string}`;
        expect(() => assertAgreementSignable(agreement, wrongHash, SPECS, COMMITMENT, null))
            .toThrow(/\(merkle\) checkoutHash/);
    });

    it("returns its reasons, and does not throw, for a received agreement that holds null", () => {
        const { agreement, checkoutHash } = buildOrderAgreement(BUYER, SELLER, { [keyOf("figaro-commerce")]: commerceData() }, SPECS);
        const noProvenance = { ...agreement, provenance: null } as unknown as typeof agreement;
        const noData = { ...agreement, clauses: agreement.clauses.map((c, i) => (i === 0 ? { ...c, data: null } : c)) } as unknown as typeof agreement;
        for (const validate of [validateCommitmentAgreement, validatePublicFormAgreement]) {
            expect(validate(noProvenance, checkoutHash, SPECS, COMMITMENT, null).issues)
                .toEqual([expect.objectContaining({ path: "provenance", message: expect.stringMatching(/not a record/) })]);
            expect(validate(noData, checkoutHash, SPECS, COMMITMENT, null).issues)
                .toEqual([expect.objectContaining({ clause: agreement.clauses[0].clause, path: "data", message: expect.stringMatching(/not a record/) })]);
        }
    });

    it("fills the default of a field named after an inherited property", () => {
        const specs = { get: () => ({ fields: [{ name: "constructor", type: "string", required: false, default: "x" }] }) } as unknown as typeof SPECS;
        expect(withSpecDefaults(specs, keyOf("figaro-commerce"), {})).toEqual({ constructor: "x" });
        expect(withSpecDefaults(specs, keyOf("figaro-commerce"), { constructor: "kept" })).toEqual({ constructor: "kept" });
    });

    it("fills every default left out, keeps a null given, and leaves the object handed in as it was", () => {
        const TWO = bareView("test-two-defaults", word(1), {
            fields: ["one", "two"].map((name) => ({ name, type: "string" as const, required: false, default: `the ${name}` })),
        });
        const given = {};
        expect(withSpecDefaults(specSourceOf([TWO]), TWO.clauseKey, given)).toEqual({ one: "the one", two: "the two" });
        expect(given).toEqual({});
        expect(withSpecDefaults(specSourceOf([TWO]), TWO.clauseKey, { one: null, two: "x" })).toEqual({ one: null, two: "x" });
    });

    it("reports every issue through validateCommitmentAgreement, not just the first", () => {
        const { agreement, checkoutHash } = buildOrderAgreement(BUYER, SELLER, {
            [keyOf("figaro-commerce")]: commerceData(),
            [keyOf("figaro-applicable-law")]: {
                applicableLaw: "State of New York, USA",
                language: "not-a-language-code!",
            },
        }, SPECS);
        const check = validateCommitmentAgreement(agreement, checkoutHash, SPECS, COMMITMENT, null);
        expect(check.ok).toBe(false);
        const paths = check.issues.map((i) => `${i.clause} ${i.path}`);
        expect(paths.some((p) => p.includes("applicableLaw"))).toBe(true);
        expect(paths.some((p) => p.includes("language"))).toBe(true);
    });

    it("refuses a clause carrying BOTH data and dataHash — the what-you-see-is-what-you-sign invariant", () => {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, {
            [keyOf("figaro-commerce")]: commerceData(),
            [keyOf("figaro-applicable-law")]: { applicableLaw: "US-NY", forum: "us-federal-court" },
        }, SPECS);
        // The attack: keep the benign `data` a review renders, and ALSO attach a
        // `dataHash` fingerprint of hidden content, which the merkle leaf would
        // sign verbatim — sign one thing, show another.
        const clauseEntries = agreement.clauses.map((s) =>
            s.clause === keyOf("figaro-applicable-law")
                ? { ...s, dataHash: `0x${"ee".repeat(32)}` as `0x${string}` }
                : s,
        );
        const evil = { ...agreement, clauses: clauseEntries };
        const dual = clauseEntries.find((s) => s.clause === keyOf("figaro-applicable-law"));
        // Refused at the hashing locus …
        expect(() => hashClauseData(dual!)).toThrow(/both plaintext data and a dataHash/);
        // … and at the sign gate, structurally, regardless of the hash presented.
        const anyHash = word(0);
        const check = validateCommitmentAgreement(evil, anyHash, SPECS, COMMITMENT, null);
        expect(check.ok).toBe(false);
        expect(check.issues.some((i) => i.path === "dataHash" && /both/.test(i.message))).toBe(true);
        expect(() => assertAgreementSignable(evil, anyHash, SPECS, COMMITMENT, null))
            .toThrow(/both plaintext data and a dataHash/);
    });
});

describe("the sign gate reads the token and the payment from the commitment, never from a clause", () => {
    // The commitment carries the token and the payment; no clause restates
    // them (`clauses/figaro-commerce.json` declares only `lineItems`).
    const build = (clauses: Record<string, Record<string, unknown>>) =>
        buildOrderAgreement(BUYER, SELLER, clauses, SPECS);

    it("refuses a commerce clause that restates the payment — the spec declares no such field", () => {
        const { agreement, checkoutHash } = build({ [keyOf("figaro-commerce")]: { ...commerceData(), payment: "1" } });
        expect(() => assertAgreementSignable(agreement, checkoutHash, SPECS, COMMITMENT, null))
            .toThrow(/figaro-commerce \$\.payment: unknown field "payment"/);
    });

    it("refuses a commerce clause that restates the token — the spec declares no such field", () => {
        const { agreement, checkoutHash } = build({ [keyOf("figaro-commerce")]: { ...commerceData(), token: TOKEN } });
        expect(() => assertAgreementSignable(agreement, checkoutHash, SPECS, COMMITMENT, null))
            .toThrow(/figaro-commerce \$\.token: unknown field "token"/);
    });

    it("signs the same line items under any token and any payment the commitment names", () => {
        const { agreement, checkoutHash } = build({ [keyOf("figaro-commerce")]: commerceData() });
        expect(() => assertAgreementSignable(agreement, checkoutHash, SPECS, COMMITMENT, null)).not.toThrow();
        expect(() => assertAgreementSignable(agreement, checkoutHash, SPECS, { ...OTHER_COMMITMENT, payment: 1000n }, null))
            .not.toThrow();
    });

    it("refuses a public geohash finer than the grain cap at the sign gate, and signs one at the cap", () => {
        const geo = (origin: string) => build({
            [keyOf("figaro-geolocation")]: { geocodeStandard: "geohash", origin, destination: "9q8yyk" },
        });
        const fine = geo("u4pruydqq");
        expect(() => assertAgreementSignable(fine.agreement, fine.checkoutHash, SPECS, COMMITMENT, null))
            .toThrow(/figaro-geolocation \$\.origin: .*geohash/);
        const coarse = geo("u4pruy");
        expect(() => assertAgreementSignable(coarse.agreement, coarse.checkoutHash, SPECS, COMMITMENT, null)).not.toThrow();
    });

    it("signs an agreement that composes no line items: the commitment alone carries the payment", () => {
        const { agreement, checkoutHash } = build({ [keyOf("figaro-merchant-process")]: {} });
        expect(validateCommitmentAgreement(agreement, checkoutHash, SPECS, COMMITMENT, null).issues).toEqual([]);
    });

    it("passes a pinned process design whose pin equals the commitment's token", () => {
        const { agreement, checkoutHash } = build({
            [keyOf("figaro-commerce")]: commerceData(),
            [keyOf("figaro-utility-token")]: { token: TOKEN },
        });
        expect(() => assertAgreementSignable(agreement, checkoutHash, SPECS, COMMITMENT, null)).not.toThrow();
    });

    it("compares the pin case-insensitively — an address is not a string", () => {
        const { agreement, checkoutHash } = build({
            [keyOf("figaro-utility-token")]: { token: "0x000000000000000000000000000000000000000A" },
        });
        expect(() => assertAgreementSignable(
            agreement, checkoutHash, SPECS, { ...COMMITMENT, token: "0x000000000000000000000000000000000000000a" }, null,
        )).not.toThrow();
    });

    it("throws when the pin contradicts the commitment's token", () => {
        const { agreement, checkoutHash } = build({
            [keyOf("figaro-commerce")]: commerceData(),
            [keyOf("figaro-utility-token")]: { token: OTHER_TOKEN },
        });
        expect(() => assertAgreementSignable(agreement, checkoutHash, SPECS, COMMITMENT, null))
            .toThrow(/figaro-utility-token token: this process design is denominated by design .* the commitment token .* contradicts the pinned term/);
    });
});

describe("projection — golden-vector byte-exactness", () => {
    const FIXTURE = path.resolve(__dirname, "fixtures/promotion-golden-vectors.json");
    /** The frozen design: a root and a child that follows it, each composing
     *  the commerce clause, with the applicable-law clause on the process. */
    const goldenVectorChain = () => buildProcessDesign({
        name: "Golden Vector Chain",
        orders: ORDERS,
        clausesByOrderId: { "synthetic-root": COMMERCE, "synthetic-child": COMMERCE },
        processDesignClauses: { [keyOf("figaro-applicable-law")]: {} },
        specs: SPECS,
    });
    // The fixture has one producer, `frontend/tests/lib/promotionGoldenVectors.test.ts`
    // (`HARVEST_GOLDEN_VECTORS=1`), from these same parties and inputs; this
    // suite only holds the SDK's source to it.
    const vectors = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
        agreementProjection: {
            defaults: { canonicalAgreement: string; checkoutHash: string };
            processLog: { canonicalAgreement: string; checkoutHash: string };
        };
        processDesign: { canonicalJson: string; processDesignHash: string; agreements: Record<string, string> };
    };

    it("spec-default injection reproduces the frozen agreement + hash", () => {
        const { agreement, checkoutHash } = goldenDefaults();
        expect(canonicalize(agreement)).toBe(vectors.agreementProjection.defaults.canonicalAgreement);
        expect(checkoutHash).toBe(vectors.agreementProjection.defaults.checkoutHash);
    });

    it("the process-log empty anchor reproduces the frozen agreement + hash", () => {
        const { agreement, checkoutHash } = goldenLog();
        expect(canonicalize(agreement)).toBe(
            vectors.agreementProjection.processLog.canonicalAgreement,
        );
        expect(checkoutHash).toBe(vectors.agreementProjection.processLog.checkoutHash);
    });

    it("the composed clauses + relabeling + process design clauses reproduce the frozen process design + processDesignHash", () => {
        // figaro-applicable-law is PROCESS-DESIGN-SCOPED (design.scope: "process-design")
        // with no design fill: the designer composes it with no values and the
        // buyer fills it at checkout, so the process design carries the clause under
        // its key with an empty value, and that is what the frozen output holds.
        const built = goldenVectorChain();
        const processDesign = serializeProcessDesign(built.processDesign);
        expect(processDesign.json).toBe(vectors.processDesign.canonicalJson);
        expect(processDesign.processDesignHash).toBe(vectors.processDesign.processDesignHash);
        expect(Object.fromEntries(Object.entries(built.agreements).map(([k, v]) => [k, canonicalize(v)])))
            .toEqual(vectors.processDesign.agreements);
    });

    it("refuses wrong-level composition (scope verification)", () => {
        // A process-design-scoped clause on an order is a BUILD error, never a
        // silent no-op…
        expect(() => buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": { [keyOf("figaro-applicable-law")]: {} } },
            specs: SPECS,
        })).toThrow(`figaro-applicable-law (${keyOf("figaro-applicable-law")}) declares design.scope "process-design"`);
        // …also under an order the design does not list…
        expect(() => buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": COMMERCE, unlisted: { [keyOf("figaro-applicable-law")]: {} } },
            specs: SPECS,
        })).toThrow(/declares design\.scope "process-design"/);
        // …and an agreement-scoped clause composed for the whole process design likewise.
        expect(() => buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": COMMERCE },
            processDesignClauses: { [keyOf("figaro-geolocation")]: {} },
            specs: SPECS,
        })).toThrow(`figaro-geolocation (${keyOf("figaro-geolocation")}) does not declare design.scope "process-design"`);
    });

    it("keeps the designer's value of a clause of the whole process design, and writes no empty map for a design with none", () => {
        const build = (processDesignClauses?: Record<`0x${string}`, Record<string, unknown>>) => buildProcessDesign({
            orders: [ORDERS[0]], clausesByOrderId: { "synthetic-root": COMMERCE }, processDesignClauses, specs: SPECS,
        }).processDesign;
        const pinned = { [keyOf("figaro-utility-token")]: { token: TOKEN } };
        expect(build(pinned).processDesignClauses).toEqual(pinned);
        expect(build()).not.toHaveProperty("processDesignClauses");
    });

    it("refuses a clause whose design.scope is neither \"agreement\" nor \"process\", at either level", () => {
        const raw = rawSpecOf("figaro-applicable-law") as Record<string, any>;
        // A spec that declares such a scope is refused where its block is read,
        // so the view that carries one is built by hand.
        expect(() => viewOf({ ...raw, block: { ...raw.block, design: { ...raw.block.design, scope: "order" } } }))
            .toThrow("$.block.design.scope");
        const law = viewOf(raw);
        const stale: ProjectionSpecView = { ...law, hints: { ...law.hints, scope: "order" } };
        const specs = specSourceOf([viewOf(rawSpecOf("figaro-commerce")), stale]);
        const refused = `figaro-applicable-law (${stale.clauseKey}) declares design.scope "order" — a scope is "agreement" or "process-design"`;
        expect(() => buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": { ...COMMERCE, [stale.clauseKey]: {} } },
            specs,
        })).toThrow(refused);
        expect(() => buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": COMMERCE },
            processDesignClauses: { [stale.clauseKey]: {} },
            specs,
        })).toThrow(refused);
        expect(() => composeOrderAgreement({ clauses: { [stale.clauseKey]: {} }, specs })).toThrow(refused);
    });
});

describe("publicForm — the public/private disposition seam", () => {
    // A minimal SpecSource: one all-public clause, one clause with a private field.
    const KEYS: Record<string, `0x${string}`> = {
        "pub-clause": `0x${"a1".repeat(32)}`,
        "priv-clause": `0x${"a2".repeat(32)}`,
        "unknown-clause": `0x${"a3".repeat(32)}`,
        x: `0x${"a4".repeat(32)}`,
    };
    const specView = (clauseId: string, dispositions: (string | undefined)[]) => bareView(clauseId, KEYS[clauseId], {
        fields: dispositions.map((d, i) => ({
            name: `f${i}`,
            required: false,
            type: "string" as const,
            ...(d !== undefined && { disposition: d as "public" | "private" }),
        })),
    });
    const specs: SpecSource = specSourceOf([
        specView("pub-clause", ["public", undefined]),
        specView("priv-clause", ["private"]),
    ]);
    const agreement = {
        version: "a1" as const,
        buyer: BUYER,
        seller: SELLER,
        clauses: [
            { clause: KEYS["pub-clause"], data: { f0: "open", f1: "map" } },
            { clause: KEYS["priv-clause"], data: { f0: "secret-coordinate" } },
        ],
    };

    it("withholds a private clauseEntry, keeps a public one plaintext", () => {
        const withheld = publicForm(agreement, specs);
        const pub = entryOf(withheld, KEYS["pub-clause"]);
        const priv = entryOf(withheld, KEYS["priv-clause"]);
        expect(pub.data).toBeDefined(); // public coordination commons stays open
        expect(priv.data).toBeUndefined(); // paid-edge plaintext removed
        expect(priv.dataHash).toBe(hashClauseData({ clause: KEYS["priv-clause"], data: { f0: "secret-coordinate" } }));
    });

    it("leaves the checkoutHash unchanged — the withheld leaf is identical", () => {
        expect(computeCheckoutHash(publicForm(agreement, specs))).toBe(computeCheckoutHash(agreement));
    });

    it("withholds a clause whose clause spec is not loaded (fail-closed)", () => {
        const unknown = {
            ...agreement,
            clauses: [{ clause: KEYS["unknown-clause"], data: { f0: "could-be-private" } }],
        };
        // Unknown spec → WITHHELD: a permissionlessly-registered clause could be a
        // PRIVATE one, and keeping it plaintext would leak on any cold-cache pin
        // (notably the receiver re-pin, which never loaded the clause). The pin
        // caller warms the specs first (`warmAgreementSpecs`), so a known public
        // clause is not over-redacted; an unknown one fails closed here.
        const projected = publicForm(unknown, specs).clauses[0];
        expect(projected.data).toBeUndefined();
        expect(projected.dataHash).toBe(
            hashClauseData({ clause: KEYS["unknown-clause"], data: { f0: "could-be-private" } }),
        );
    });

    it("passes on an entry already withheld as it is, whatever it carries, and withholds one whose content is null", () => {
        const PRIV = KEYS["priv-clause"];
        const held = [{ clause: PRIV, dataHash: "0x12" }, { clause: PRIV, dataHash: word(1), dataHashFormat: 2 }] as const;
        expect(publicForm({ ...agreement, clauses: [...held] }, specs).clauses).toEqual(held);
        const nullData = { clause: PRIV, data: null as never };
        expect(publicForm({ ...agreement, clauses: [nullData] }, specs).clauses).toEqual([withholdClauseContent(nullData)]);
    });

    it("specHasPrivateField flags a private clause only", () => {
        expect(specHasPrivateField(specView("x", ["public", undefined]))).toBe(false);
        expect(specHasPrivateField(specView("x", ["public", "private"]))).toBe(true);
    });

    it("withholds a clause whose private field is nested in an object or an array", () => {
        const secret = { name: "s", required: true, type: "string" as const, disposition: "private" as const };
        const nestedKey = `0x${"a5".repeat(32)}` as const;
        const itemKey = `0x${"a6".repeat(32)}` as const;
        const nested = bareView("nested", nestedKey, {
            fields: [{ name: "o", required: true, type: "object", fields: [{ name: "p", required: true, type: "object", fields: [secret] }] }],
        });
        const item = bareView("item", itemKey, {
            fields: [{ name: "a", required: true, type: "array", items: { ...secret, name: "item" } }],
        });
        expect(specHasPrivateField(nested)).toBe(true);
        expect(specHasPrivateField(item)).toBe(true);
        const nestedAgreement = {
            ...agreement,
            clauses: [
                { clause: nestedKey, data: { o: { p: { s: "nested-secret" } } } },
                { clause: itemKey, data: { a: ["item-secret"] } },
            ],
        };
        const pinned = publicForm(nestedAgreement, specSourceOf([nested, item]));
        expect(pinned.clauses.every((c) => c.data === undefined)).toBe(true);
        expect(JSON.stringify(pinned)).not.toMatch(/nested-secret|item-secret/);
        expect(computeCheckoutHash(pinned)).toBe(computeCheckoutHash(nestedAgreement));
    });
});

describe("warnProcessLogFillsTrap — a clause that signs the empty anchor and declares fills", () => {
    // One string field, with the `emptyAnchor` and the collection `hints` under test.
    const specView = (clauseId: string, emptyAnchor: boolean, hints: ProjectionSpecView["hints"]) => bareView(clauseId, `0x${"b1".repeat(32)}`, {
        fields: [{ name: "eventType", required: true, type: "string" as const }],
        ...(emptyAnchor && { emptyAnchor: true as const }),
        ...(hints !== undefined && { hints }),
    });

    it("warns nothing for a clause that signs the empty anchor with no fills — the shipped shape", () => {
        // figaro-merchant-process / figaro-courier-process: emptyAnchor,
        // design.fills / checkout.*Fills all empty.
        const spec = specView("figaro-merchant-process", true, { article: "attestations" });
        expect(warnProcessLogFillsTrap(spec)).toEqual([]);
    });

    it("warns nothing for a clause that signs content and declares design.fills — the normal pattern", () => {
        // figaro-utility-token: article "denomination", design.fills: ["token"].
        const spec = specView("figaro-utility-token", false, { article: "denomination", designFills: ["token"] });
        expect(warnProcessLogFillsTrap(spec)).toEqual([]);
    });

    it("warns nothing for the attestations article with fills when the spec signs content: the article is presentation", () => {
        const spec = specView("signed-ladder", false, { article: "attestations", designFills: ["eventType"] });
        expect(warnProcessLogFillsTrap(spec)).toEqual([]);
    });

    it("warns when the spec signs the empty anchor AND design.fills is declared, whatever its article", () => {
        const spec = specView("trap-clause", true, { article: "harbor-log", designFills: ["eventType"] });
        const warnings = warnProcessLogFillsTrap(spec);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("trap-clause");
        expect(warnings[0]).toContain("emptyAnchor");
        expect(warnings[0]).toContain("design.fills");
        expect(warnings[0]).toContain("empty anchor");
        expect(warnings[0]).toMatch(/If this clause's content should be signed, drop emptyAnchor; otherwise drop the fill list\.$/);
    });

    it("warns when the spec signs the empty anchor AND checkout.derives alone is declared, and derives nothing from an undeclared field", () => {
        const derives = { eventType: { rule: "r", inputs: { from: { field: "eventType" } } } };
        const warnings = warnProcessLogFillsTrap(specView("trap-clause-6", true, { derives }));
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatch(/If this clause's content should be signed, drop emptyAnchor; otherwise drop the checkout fills\.$/);
        const undeclared = { eventType: { rule: "r", inputs: { from: { field: "elsewhere" } } } };
        expect(specCheckoutDerivations(specView("derives-undeclared", false, { derives: undeclared }))).toEqual({});
    });

    it("warns when the spec signs the empty anchor AND checkout.catalogueFills is declared", () => {
        const spec = specView("trap-clause-2", true, { catalogueFills: ["eventType"] });
        const warnings = warnProcessLogFillsTrap(spec);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("catalogueFills");
    });

    it("warns when the spec signs the empty anchor AND checkout.profileFills is declared", () => {
        const spec = specView("trap-clause-3", true, { profileFills: ["eventType"] });
        expect(warnProcessLogFillsTrap(spec)).toHaveLength(1);
    });

    it("warns when the spec signs the empty anchor AND checkout.catalogueMeasures is declared", () => {
        const spec = specView("trap-clause-5", true, {
            catalogueMeasures: { eventType: { from: "massGrams", combine: "sum" } },
        });
        const warnings = warnProcessLogFillsTrap(spec);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("catalogueMeasures");
    });

    it("returns both warnings when design.fills AND checkout fills are both declared", () => {
        const spec = specView("trap-clause-4", true, {
            designFills: ["eventType"],
            catalogueFills: ["eventType"],
        });
        expect(warnProcessLogFillsTrap(spec)).toHaveLength(2);
    });

    it("matches the real shipped process-log fixtures exactly (via parseProjectionHints)", () => {
        const merchant = specSourceFromFixtures(["figaro-merchant-process"]).get(keyOf("figaro-merchant-process"))!;
        expect(merchant.emptyAnchor).toBe(true);
        expect(warnProcessLogFillsTrap(merchant)).toEqual([]);
    });
});

describe("parseProjectionHints — block.checkout.catalogueMeasures", () => {
    const hintsOf = (catalogueMeasures: unknown) =>
        parseProjectionHints({ block: { design: { article: "logistics" }, checkout: { catalogueMeasures } } }).catalogueMeasures;

    it("lifts each well-formed entry: the clause field, its catalog-item field and its combinator", () => {
        expect(hintsOf({
            weight: { from: "massGrams", combine: "sum" },
            length: { from: "lengthMm", combine: "single-unit" },
        })).toEqual({
            weight: { from: "massGrams", combine: "sum" },
            length: { from: "lengthMm", combine: "single-unit" },
        });
    });

    it("leaves out an entry with an unknown combinator or an empty key, as an absent attribute", () => {
        expect(hintsOf({
            weight: { from: "massGrams", combine: "average" },
            volume: { from: "volumeMl", combine: "x" },
            "": { from: "massGrams", combine: "sum" },
            kept: { from: "volumeMl", combine: "sum" },
        })).toEqual({ kept: { from: "volumeMl", combine: "sum" } });
        expect(hintsOf({})).toBeUndefined();
    });

    it("refuses the block for an entry with no source field, and for a map that is a list", () => {
        expect(() => hintsOf({ other: { combine: "sum" }, kept: { from: "volumeMl", combine: "sum" } }))
            .toThrow("$.block.checkout.catalogueMeasures.other");
        expect(() => hintsOf(["massGrams"])).toThrow("$.block.checkout.catalogueMeasures");
    });
});

describe("readBlockHints — the hints, or the errors and no hints", () => {
    const FULL = {
        design: { article: "terms", scope: "process-design", fills: ["a"] },
        checkout: {
            catalogueFills: ["b"],
            profileFills: ["c"],
            catalogueMeasures: { m: { from: "weight", combine: "sum" } },
            pricedLines: { field: "lines", quantity: "qty", unitPrice: "price" },
            derives: { d: { rule: "r", inputs: { x: { field: "c" }, y: { from: "weight", combine: "sum" } } } },
            timeWindow: { start: "s", end: "e" },
            endpoints: { from: "o", to: "t" },
            dataSources: "processes",
        },
    };
    const errorPaths = (block: unknown) => {
        const read = readBlockHints(block);
        return read.ok ? "read" : read.errors.map((e) => e.path);
    };

    it("reads every hint of a well-formed block", () => {
        expect(readBlockHints(FULL)).toEqual({
            ok: true,
            hints: {
                article: "terms", scope: "process-design", designFills: ["a"],
                catalogueFills: ["b"], profileFills: ["c"],
                catalogueMeasures: FULL.checkout.catalogueMeasures,
                pricedLines: FULL.checkout.pricedLines,
                derives: FULL.checkout.derives,
                timeWindow: FULL.checkout.timeWindow,
                endpoints: FULL.checkout.endpoints,
                dataSources: "processes",
            },
        });
    });

    it("keeps a derivation, an input and a measure named __proto__", () => {
        const block = JSON.parse(`{"design":{"article":"terms"},"checkout":{
            "catalogueMeasures":{"__proto__":{"from":"weight","combine":"sum"}},
            "derives":{"__proto__":{"rule":"r","inputs":{"__proto__":{"field":"c"}}}}}}`);
        const read = readBlockHints(block);
        const hints = read.ok ? read.hints : undefined;
        expect(Object.keys(hints?.catalogueMeasures ?? {})).toEqual(["__proto__"]);
        expect(Object.keys(hints?.derives ?? {})).toEqual(["__proto__"]);
        const derivation = Object.getOwnPropertyDescriptor(hints?.derives, "__proto__")?.value as { inputs: object };
        expect(Object.keys(derivation.inputs)).toEqual(["__proto__"]);
    });

    it("reads an absent, empty or null attribute as none", () => {
        expect(readBlockHints({
            design: { article: "terms", fills: [] },
            checkout: { catalogueFills: [], profileFills: [], catalogueMeasures: {}, pricedLines: null, derives: {}, timeWindow: null, endpoints: null, dataSources: null },
        })).toEqual({ ok: true, hints: { article: "terms" } });
        expect(readBlockHints({ design: { article: "terms" } })).toEqual({ ok: true, hints: { article: "terms" } });
    });

    it("names the errors under the path it is given", () => {
        const read = readBlockHints({ design: {} }, "block");
        expect(read.ok ? [] : read.errors.map((e) => e.path)).toEqual(["block.design.article"]);
    });

    it.each([
        ["a block that is no object", "terms", "$.block"],
        ["a block with no design", { checkout: FULL.checkout }, "$.block.design"],
        ["an empty article", { ...FULL, design: { article: "" } }, "$.block.design.article"],
        ["a null article", { ...FULL, design: { article: null } }, "$.block.design.article"],
        ["a null scope", { ...FULL, design: { article: "terms", scope: null } }, "$.block.design.scope"],
        ["null design fills", { ...FULL, design: { article: "terms", fills: null } }, "$.block.design.fills"],
        ["a null checkout", { ...FULL, checkout: null }, "$.block.checkout"],
        ["a scope outside its two values", { ...FULL, design: { article: "terms", scope: "order" } }, "$.block.design.scope"],
        ["design fills holding an empty name", { ...FULL, design: { article: "terms", fills: ["a", ""] } }, "$.block.design.fills"],
        ["design fills that are no list", { ...FULL, design: { article: "terms", fills: "a" } }, "$.block.design.fills"],
        ["a checkout that is no object", { ...FULL, checkout: [] }, "$.block.checkout"],
        ["catalogue fills holding an empty name", { ...FULL, checkout: { catalogueFills: ["b", ""] } }, "$.block.checkout.catalogueFills"],
        ["profile fills holding a number", { ...FULL, checkout: { profileFills: [1] } }, "$.block.checkout.profileFills"],
        ["a measure naming no from", { ...FULL, checkout: { catalogueMeasures: { m: { combine: "sum" } } } }, "$.block.checkout.catalogueMeasures.m"],
        ["a measure with an empty combine", { ...FULL, checkout: { catalogueMeasures: { m: { from: "w", combine: "" } } } }, "$.block.checkout.catalogueMeasures.m.combine"],
        ...[null, [], 5].map((measures): [string, unknown, string] =>
            [`catalogue measures given as ${JSON.stringify(measures)}`, { ...FULL, checkout: { catalogueMeasures: measures } }, "$.block.checkout.catalogueMeasures"]),
        ...["field", "quantity"].map((role): [string, unknown, string] =>
            [`priced lines naming no ${role}`, { ...FULL, checkout: { pricedLines: { ...FULL.checkout.pricedLines, [role]: undefined } } }, "$.block.checkout.pricedLines"]),
        ...["item", "name"].flatMap((role) => [null, "", 5].map((given): [string, unknown, string] =>
            [`priced lines whose ${role} is ${JSON.stringify(given)}`, { ...FULL, checkout: { pricedLines: { ...FULL.checkout.pricedLines, [role]: given } } }, "$.block.checkout.pricedLines"])),
        // The schema types each mark `["object", "null"]` and `derives` "object" alone.
        ["a null derives, which the spec schema forbids", { ...FULL, checkout: { derives: null } }, "$.block.checkout.derives"],
        ["priced lines naming no unit price", { ...FULL, checkout: { pricedLines: { field: "lines", quantity: "qty" } } }, "$.block.checkout.pricedLines"],
        ["a derivation naming no rule", { ...FULL, checkout: { derives: { d: { inputs: {} } } } }, "$.block.checkout.derives"],
        ["a derivation under an empty key", { ...FULL, checkout: { derives: { "": { rule: "r", inputs: {} } } } }, "$.block.checkout.derives"],
        ["a time window naming no end", { ...FULL, checkout: { timeWindow: { start: "s" } } }, "$.block.checkout.timeWindow"],
        ["endpoints with an empty destination", { ...FULL, checkout: { endpoints: { from: "o", to: "" } } }, "$.block.checkout.endpoints"],
        ["empty data sources", { ...FULL, checkout: { dataSources: "" } }, "$.block.checkout.dataSources"],
    ])("refuses %s, with no hints", (_name, block, path) => {
        expect(errorPaths(block)).toEqual([path]);
    });

    it.each<[string, unknown]>([
        ["no record", null],
        ["no inputs", { rule: "r" }],
        ["null inputs", { rule: "r", inputs: null }],
        ["a list of inputs", { rule: "r", inputs: [] }],
        ["an input under an empty name", { rule: "r", inputs: { "": { field: "a" } } }],
        ...[
            null, { field: null }, { from: "w" }, { from: 5 }, { from: "w", combine: "" },
            { field: null, from: "w", combine: "sum" }, { field: "c", from: "w" }, { field: "c", from: null }, { field: "c", combine: null },
        ].map((input): [string, unknown] => [`the input ${JSON.stringify(input)}`, { rule: "r", inputs: { x: input } }]),
    ])("refuses a derivation with %s, and never leaves it out as one of a later version", (_what, derivation) => {
        expect(errorPaths({ ...FULL, checkout: { derives: { d: derivation } } })).toEqual(["$.block.checkout.derives"]);
    });

    it("readProjectionHints reads a document with no block as one with no hints, and refuses a null block", () => {
        expect(readProjectionHints({})).toEqual({ ok: true, hints: {} });
        expect(readProjectionHints({ block: null })).toEqual({ ok: false, errors: [expect.objectContaining({ path: "$.block" })] });
    });

    it.each<[unknown, Record<string, string> | null]>([
        [{ law: "a" }, { law: "a" }],
        [{ law: "a", language: "en" }, { law: "a", language: "en" }],
        [{ law: "a", forum: null }, null],
        [{ forum: "b" }, null],
        [null, null],
    ])("parseFieldNameMark reads %j, one role required and two optional, as %j", (raw, read) => {
        expect(parseFieldNameMark(raw, ["law"], ["forum", "language"])).toEqual(read);
    });

    it("leaves out a measure or a derivation that combines in a way this version does not know, and reads the rest", () => {
        const read = readBlockHints({
            design: { article: "logistics" },
            checkout: {
                catalogueMeasures: { massGrams: { from: "massGrams", combine: "sum" }, density: { from: "density", combine: "average" } },
                derives: {
                    billed: { rule: "r", inputs: { mass: { from: "g", combine: "sum" } } },
                    later: { rule: "r", inputs: { mass: { from: "g", combine: "average" } } },
                },
            },
        });
        expect(read).toEqual({
            ok: true,
            hints: {
                article: "logistics",
                catalogueMeasures: { massGrams: { from: "massGrams", combine: "sum" } },
                derives: { billed: { rule: "r", inputs: { mass: { from: "g", combine: "sum" } } } },
            },
        });
    });
});

describe("buildProcessDesign — an agreement carries exactly the clauses its designer composed", () => {
    // No clause is written in: commerce is a clause like any other, and an
    // article word confers no standing. The commitment carries the payment
    // and the token, and the format carries the topology (each entry's
    // `follows`, each order's topology leaf).
    const base = specSourceFromFixtures(["figaro-commerce", "figaro-geolocation", "figaro-applicable-law"]);
    /** A stranger's registration: the named spec's bytes with a changed title
     *  (and any further edits) — same clauseId and version, a different key. */
    const lookalike = (name: string, edit: (raw: Record<string, unknown>) => Record<string, unknown> = (r) => r): ProjectionSpecView =>
        viewOf(edit({ ...rawSpecOf(name), title: `${name} (a stranger's registration)` }));

    it("composes an agreement without the commerce clause, and nothing writes it in", () => {
        const { processDesign, agreements } = buildProcessDesign({
            orders: ORDERS,
            clausesByOrderId: { "synthetic-root": { [keyOf("figaro-geolocation")]: {} }, "synthetic-child": { [keyOf("figaro-geolocation")]: { origin: "u4pru" } } },
            specs: base,
        });
        for (const entry of processDesign.agreements) {
            expect(agreements[entry.agreementHash].clauses).toEqual({ [keyOf("figaro-geolocation")]: {} });
        }
    });

    it("composes the commerce clause as it composes any clause", () => {
        const { processDesign, agreements } = buildProcessDesign({
            orders: ORDERS,
            clausesByOrderId: { "synthetic-root": COMMERCE, "synthetic-child": { ...COMMERCE, [keyOf("figaro-geolocation")]: { origin: "u4pru" } } },
            specs: base,
        });
        const [root, child] = processDesign.agreements;
        expect(agreements[root.agreementHash].clauses).toEqual(COMMERCE);
        expect(agreements[child.agreementHash].clauses).toEqual({ ...COMMERCE, [keyOf("figaro-geolocation")]: {} });
    });

    it("composes a stranger's clause whose article is `mandatory` only where the designer composes it", () => {
        const theirs = lookalike("figaro-commerce", (r) => ({
            ...r,
            clauseId: "stranger-line-items",
            block: { ...(r.block as Record<string, unknown>), design: { ...((r.block as { design?: object }).design ?? {}), article: "mandatory" } },
        }));
        const specs = specSourceWithRegistrations(base, [theirs]);
        const without = buildProcessDesign({ orders: [ORDERS[0]], clausesByOrderId: { "synthetic-root": { [keyOf("figaro-geolocation")]: {} } }, specs });
        expect(without.agreements[without.processDesign.agreements[0].agreementHash].clauses).toEqual({ [keyOf("figaro-geolocation")]: {} });
        const withIt = buildProcessDesign({ orders: [ORDERS[0]], clausesByOrderId: { "synthetic-root": { [theirs.clauseKey]: {} } }, specs });
        expect(withIt.agreements[withIt.processDesign.agreements[0].agreementHash].clauses).toEqual({ [theirs.clauseKey]: {} });
    });

    it("refuses an agreement composing no clause, naming the agreement", () => {
        expect(() => buildProcessDesign({ orders: ORDERS, clausesByOrderId: {}, specs: base }))
            .toThrow(/the agreement: composes no clause/);
    });

    it("composes the key the design names, whatever else shares its name", () => {
        const fake = lookalike("figaro-geolocation");
        const specs = specSourceWithRegistrations(base, [fake]);
        const { processDesign, agreements } = buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": { [keyOf("figaro-geolocation")]: {} } },
            specs,
        });
        const composed = agreements[processDesign.agreements[0].agreementHash].clauses;
        expect(composed).toHaveProperty(keyOf("figaro-geolocation"));
        expect(composed).not.toHaveProperty(fake.clauseKey);
    });

    it("a composed key whose spec is not loaded is a build error", () => {
        const unloaded = `0x${"77".repeat(32)}` as const;
        expect(() => buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": { [unloaded]: {} } },
            specs: base,
        })).toThrow(new RegExp(`clause ${unloaded} is composed on an order but its spec is not loaded`));
        expect(() => buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": COMMERCE },
            processDesignClauses: { [unloaded]: {} },
            specs: base,
        })).toThrow(new RegExp(`clause ${unloaded} is composed for the whole process design but its spec is not loaded`));
    });

    it("puts the topology's parents on each entry, and no topology in the registered agreement", () => {
        const { processDesign, agreements } = buildProcessDesign({ orders: ORDERS, clausesByOrderId: { "synthetic-root": COMMERCE, "synthetic-child": COMMERCE }, specs: base });
        // Both agreements compose the same clauses, so they bind one agreement.
        expect(Object.keys(agreements)).toHaveLength(1);
        const [root, child] = processDesign.agreements;
        expect(root.agreementHash).toBe(child.agreementHash);
        expect(agreements[root.agreementHash].clauses).toEqual(COMMERCE);
        expect(root).toMatchObject({ clauses: {}, follows: [] });
        expect(child).toMatchObject({ clauses: {}, follows: ["agreement-0"] });
        expect(agreementHashOf(agreements[root.agreementHash])).toBe(root.agreementHash);
        expect(root.agreementHash).toBe(agreementHashOf({ clauses: COMMERCE }));
    });

    it("binds a registered agreement as is, whatever it composes", () => {
        const registered = { name: "Registered", clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-geolocation")]: {} } };
        const { processDesign, agreements } = buildProcessDesign({
            orders: ORDERS,
            clausesByOrderId: { "synthetic-root": COMMERCE },
            registeredByOrderId: { "synthetic-child": registered },
            specs: base,
        });
        expect(processDesign.agreements[1].agreementHash).toBe(agreementHashOf(registered));
        expect(processDesign.agreements[1]).toMatchObject({ clauses: {}, follows: ["agreement-0"] });
        // Only the newly composed agreement is returned to register.
        expect(Object.keys(agreements)).toEqual([processDesign.agreements[0].agreementHash]);
        // One order binding a registered agreement and composing clauses too is refused.
        expect(() => buildProcessDesign({
            orders: ORDERS,
            clausesByOrderId: { "synthetic-root": COMMERCE, "synthetic-child": { [keyOf("figaro-geolocation")]: {} } },
            registeredByOrderId: { "synthetic-child": registered },
            specs: base,
        })).toThrow(/choose one/);
    });

    it("refuses a registered agreement that composes a clause the design composes for the whole process design", () => {
        const LAW = keyOf("figaro-applicable-law");
        const build = (registered: { clauses: Record<string, Record<string, unknown>> }) => () => buildProcessDesign({
            orders: ORDERS,
            clausesByOrderId: { "synthetic-root": COMMERCE },
            registeredByOrderId: { "synthetic-child": registered },
            processDesignClauses: { [LAW]: {} },
            specs: base,
        });
        const registered = { clauses: { ...COMMERCE, [LAW]: {} } };
        expect(build(registered)).toThrow(new RegExp(`clause ${LAW}.*agreement-1.*${agreementHashOf(registered)}`, "i"));
        // The same key in another letter case is the same clause.
        const shouted = { clauses: { ...COMMERCE, [upperHex(LAW)]: {} } };
        expect(build(shouted)).toThrow(new RegExp(`clause ${LAW}.*agreement-1.*${agreementHashOf(shouted)}`, "i"));
        expect(build({ clauses: { ...COMMERCE } })).not.toThrow();
    });
});

describe("pinnedAgreement — the document an agreement is pinned as", () => {
    const [first, second] = [`0x${"a1".repeat(32)}`, `0x${"B2".repeat(32)}`] as const;
    const entry = (i: number, agreementHash: `0x${string}`) => ({ id: `agreement-${i}`, agreementHash, clauses: {}, follows: [] });
    const design = { name: "Courier run", agreements: [entry(0, first), entry(1, second), entry(2, second)] };

    it("names an unnamed agreement after the design and the first order that binds it, and keeps its other words", () => {
        expect(pinnedAgreement(design, first, { clauses: {} })).toEqual({ name: "Courier run · order 1", clauses: {} });
        expect(pinnedAgreement(design, second.toLowerCase() as typeof second, { summary: "By hand", clauses: {} }))
            .toEqual({ name: "Courier run · order 2", summary: "By hand", clauses: {} });
    });

    it("leaves an agreement that has a name as it is, and gives none where the design has none", () => {
        const named = { name: "Counter sale", clauses: {} };
        expect(pinnedAgreement(design, first, named)).toBe(named);
        expect(pinnedAgreement({ agreements: design.agreements }, first, { clauses: {} })).toEqual({ clauses: {} });
    });
});

describe("buildOrderAgreement — every clause reads the spec its key names", () => {
    // A lookalike shares a name and version with the real clause and declares
    // another default; the real key's clause never takes it.
    const fake = viewOf({
        ...rawSpecOf("figaro-applicable-law"),
        title: "a stranger's registration",
        fields: (rawSpecOf("figaro-applicable-law").fields as { name: string }[]).map((f) =>
            (f.name === "language" ? { ...f, default: "xx" } : f)),
    });
    const real = specSourceFromFixtures(["figaro-applicable-law"]);
    const specs = specSourceWithRegistrations(real, [fake]);

    it("the real key signs the real spec's defaults, whatever else is loaded", () => {
        const clauses = { [keyOf("figaro-applicable-law")]: { applicableLaw: "US-NY" } };
        const { agreement, checkoutHash } = buildOrderAgreement(BUYER, SELLER, clauses, specs);
        const clauseEntry = entryOf(agreement, keyOf("figaro-applicable-law"));
        expect(clauseEntry.data?.language).not.toBe("xx");
        expect(checkoutHash).toBe(buildOrderAgreement(BUYER, SELLER, clauses, real).checkoutHash);
    });

    it("lays the clauses out in the order of their keys, whatever order they come in", () => {
        for (const order of [[3, 2, 1], [2, 3, 1], [1, 2, 3]]) {
            const { agreement } = buildOrderAgreement(BUYER, SELLER, Object.fromEntries(order.map((n) => [word(n), {}])), real);
            expect(agreement.clauses.map((c) => c.clause)).toEqual([word(1), word(2), word(3)]);
        }
    });

    it("the lookalike's key signs the lookalike's defaults", () => {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, { [fake.clauseKey]: { applicableLaw: "US-NY" } }, specs);
        expect(agreement.clauses[0].clause).toBe(fake.clauseKey);
        expect(agreement.clauses[0].data?.language).toBe("xx");
    });
});

describe("composeOrderAgreement — one agreement's registered agreement, on its own", () => {
    it("keys exactly what buildProcessDesign keys for the same composed clauses", () => {
        const clauses = { ...COMMERCE, [keyOf("figaro-geolocation")]: { ignored: "transaction particular" } };
        const alone = composeOrderAgreement({ clauses, specs: SPECS });
        const built = buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": clauses },
            specs: SPECS,
        });
        expect(built.processDesign.agreements[0].agreementHash).toBe(alone.agreementHash);
        expect(built.agreements[alone.agreementHash]).toEqual(alone.composed);
    });

    it("keeps the composition value-free", () => {
        const { composed } = composeOrderAgreement({ clauses: { ...COMMERCE, [keyOf("figaro-geolocation")]: { origin: "u4pru" } }, specs: SPECS });
        expect(Object.keys(composed.clauses).sort()).toEqual([keyOf("figaro-commerce"), keyOf("figaro-geolocation")].sort());
        expect(composed.clauses[keyOf("figaro-geolocation")]).toEqual({});
    });

    it("refuses a composition of no clause, and composes one without commerce", () => {
        const bare = { [keyOf("figaro-geolocation")]: {} };
        expect(composeOrderAgreement({ clauses: bare, specs: SPECS }).composed.clauses).toEqual(bare);
        expect(composeOrderAgreement({ clauses: COMMERCE, specs: SPECS }).agreementHash).toBe(agreementHashOf({ clauses: COMMERCE }));
        // An empty composition's key is bytes32(0), which the registry refuses.
        expect(agreementHashOf({ clauses: {} })).toBe(word(0));
        expect(() => composeOrderAgreement({ clauses: {}, specs: SPECS })).toThrow(/composes no clause/);
    });

    it("refuses a process-design-scoped clause and a clause whose spec is not loaded", () => {
        expect(() => composeOrderAgreement({ clauses: { [keyOf("figaro-applicable-law")]: {} }, specs: SPECS }))
            .toThrow(/design\.scope "process-design"/);
        expect(() => composeOrderAgreement({ clauses: { [`0x${"ab".repeat(32)}`]: {} }, specs: SPECS }))
            .toThrow(/spec is not loaded/);
    });
});

describe("a private field's value never reaches a public document", () => {
    /** A clause no one has seen whose spec names its private field among the
     *  design fills (which the sign gate refuses on its own). */
    const PRIVATE_FILL = viewOf({
        clauseId: "test-private-design-fill",
        version: 1,
        title: "Private design fill",
        description: "A private field the design fills list names.",
        fields: [{ name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" }, BLINDING_FIELD],
        block: { design: { article: "terms", fills: ["grade"] } },
    });
    /** A clause whose field carries no disposition: public. */
    const PUBLIC_FILL = viewOf({
        clauseId: "test-public-design-fill",
        version: 1,
        title: "Public design fill",
        description: "A field with no disposition the design fills list names.",
        fields: [{ name: "grade", type: "enum", values: ["a", "b", "c"], required: true }],
        block: { design: { article: "terms", fills: ["grade"] } },
    });
    const specs = specSourceWithRegistrations(SPECS, [PRIVATE_FILL, PUBLIC_FILL]);

    it("composeOrderAgreement drops the value of a private field a design fill names", () => {
        const { composed } = composeOrderAgreement({ clauses: { [PRIVATE_FILL.clauseKey]: { grade: "a" } }, specs });
        expect(composed.clauses[PRIVATE_FILL.clauseKey]).toEqual({});
    });

    it("composeOrderAgreement keeps the value of a field with no disposition", () => {
        const { composed } = composeOrderAgreement({ clauses: { [PUBLIC_FILL.clauseKey]: { grade: "a" } }, specs });
        expect(composed.clauses[PUBLIC_FILL.clauseKey]).toEqual({ grade: "a" });
    });

    it("assertPublicClauseValues refuses a private value, a blinding value and a value of an unread spec, and passes a public one", () => {
        expect(() => sdk.assertPublicClauseValues({ [PRIVATE_FILL.clauseKey]: { grade: "a" } }, specs, "the catalog"))
            .toThrow(/the catalog is pinned in public.*private field grade/);
        expect(() => sdk.assertPublicClauseValues({ [PRIVATE_FILL.clauseKey]: { blinding: `0x${"11".repeat(32)}` } }, specs, "the catalog"))
            .toThrow(/blinding field blinding/);
        expect(() => sdk.assertPublicClauseValues({ [`0x${"ab".repeat(32)}`]: { grade: "a" } }, specs, "the catalog"))
            .toThrow(/spec could not be read/);
        expect(() => sdk.assertPublicClauseValues({ [PUBLIC_FILL.clauseKey]: { grade: "a" } }, specs, "the catalog")).not.toThrow();
        // A name the spec does not declare: private when its clause is, and refused after a clause that carries no value.
        expect(() => sdk.assertPublicClauseValues({ [PUBLIC_FILL.clauseKey]: {}, [PRIVATE_FILL.clauseKey]: { grad: "a" } }, specs, "the catalog"))
            .toThrow(/test-private-design-fill is private and carries a value under grad/);
        // Every reason is named, and a name a public clause does not declare is not private.
        expect(() => sdk.assertPublicClauseValues({ [`0x${"ab".repeat(32)}`]: { grade: "a" }, [PRIVATE_FILL.clauseKey]: { zz: "a", grade: "a" } }, specs, "the catalog"))
            .toThrow(/spec could not be read.*is private and carries a value under zz.*private field grade/);
        expect(() => sdk.assertPublicClauseValues({ [PUBLIC_FILL.clauseKey]: { zz: "a" } }, specs, "the catalog")).not.toThrow();
        // A clause that carries no value passes, its spec read or not.
        expect(() => sdk.assertPublicClauseValues({ [PRIVATE_FILL.clauseKey]: {}, [`0x${"ab".repeat(32)}`]: {} }, specs, "the catalog")).not.toThrow();
    });
});

describe("the sign gate's design check — the designer's values against the design the agreement names", () => {
    const DESIGN_SPECS = specSourceFromFixtures(["figaro-commerce", "figaro-consent", "figaro-property-transfer"]);
    // DESIGNER_EVENTS is the designer's value of a PROCESS-DESIGN-SCOPED clause with a design fill.
    const design = hydrateAuthored({
        processDesignClauses: { [keyOf("figaro-property-transfer")]: { anticipatedEvents: DESIGNER_EVENTS } },
        agreements: [{ id: "agreement-0", clauses: { ...COMMERCE, [keyOf("figaro-consent")]: { documents: DESIGNER_DOCUMENTS } } }],
    });
    const { agreementHash, processDesignHash } = provenanceOf(design);
    const instantiate = (consent: Record<string, unknown>, transfer: Record<string, unknown>, provenance = { agreementHash, processDesignHash }) => {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, {
            [keyOf("figaro-commerce")]: commerceData(),
            [keyOf("figaro-consent")]: consent,
            [keyOf("figaro-property-transfer")]: transfer,
        }, DESIGN_SPECS);
        const named = { ...agreement, provenance, follows: [] };
        return { agreement: named, checkoutHash: computeCheckoutHash(named) };
    };

    it("passes an agreement carrying the design's values", () => {
        const { agreement, checkoutHash } = instantiate({ documents: DESIGNER_DOCUMENTS }, { anticipatedEvents: DESIGNER_EVENTS });
        expect(validateCommitmentAgreement(agreement, checkoutHash, DESIGN_SPECS, COMMITMENT, design).ok).toBe(true);
    });

    it("refuses a designer value a party changed, agreement-scoped and process-design-scoped alike", () => {
        const forged = [{ ...DESIGNER_DOCUMENTS[0], documentHash: `0x${"ee".repeat(32)}` }];
        const a = instantiate({ documents: forged }, { anticipatedEvents: DESIGNER_EVENTS });
        expect(() => assertAgreementSignable(a.agreement, a.checkoutHash, DESIGN_SPECS, COMMITMENT, design))
            .toThrow(/figaro-consent documents: .*designer/);
        const b = instantiate({ documents: DESIGNER_DOCUMENTS }, { anticipatedEvents: ["Another event"] });
        expect(() => assertAgreementSignable(b.agreement, b.checkoutHash, DESIGN_SPECS, COMMITMENT, design))
            .toThrow(/figaro-property-transfer anticipatedEvents: .*designer/);
    });

    /** A clause with two fields the designer may fill. */
    const TWO_FILLS = viewOf({
        clauseId: "test-two-design-fills", version: 1, title: "Two fills", description: "Two fields the design fills list names.",
        fields: ["first", "second"].map((name) => ({ name, type: "string", required: false })),
        block: { design: { article: "terms", fills: ["first", "second"] } },
    });
    /** What the gate finds in `clauses` under a design that sets `designed` for
     *  the two fills, and composes beside it whatever else the order carries. */
    const underTwoFills = (designed: Record<string, unknown>, clauses: Agreement["clauses"]) => {
        const composed = Object.fromEntries(clauses.map(({ clause }) => [clause, clause === TWO_FILLS.clauseKey ? designed : {}]));
        const twoFills = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: composed }] });
        const named: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses, provenance: provenanceOf(twoFills), follows: [] };
        return validateCommitmentAgreement(named, computeCheckoutHash(named), specSourceOf([TWO_FILLS]), COMMITMENT, twoFills).issues;
    };
    it.each<[string, Record<string, unknown>, Record<string, unknown>, string[]]>([
        ["passes a value the party gave a fill the design leaves unset", { second: "x" }, { first: "mine", second: "x" }, []],
        ["refuses a changed fill that stands after one the design leaves unset", { second: "x" }, { second: "y" }, ["second"]],
        ["passes an empty text the design sets and the agreement carries", { second: "" }, { second: "" }, []],
        ["refuses a text where the design sets null", { second: null }, { second: "" }, ["second"]],
    ])("%s", (_what, designed, signed, paths) => {
        expect(placesOf(underTwoFills(designed, [{ clause: TWO_FILLS.clauseKey, data: signed }]))).toEqual(paths.map((path) => `${TWO_FILLS.clauseKey}:${path}`));
    });

    it("compares a clause with the design after one whose spec is not loaded, and says what each side carries", () => {
        const issues = underTwoFills({ second: "x" }, [{ clause: word(1), data: {} }, { clause: TWO_FILLS.clauseKey, data: { second: "" } }]);
        expect(placesOf(issues)).toEqual([`${word(1)}:clause`, `${TWO_FILLS.clauseKey}:second`]);
        expect(issues[1].message).toContain('the agreement carries ""; the designer\'s value is "x"');
    });

    it("names each designer value a withheld clause cannot show", () => {
        const issues = underTwoFills({ first: "a", second: "b" }, [{ clause: TWO_FILLS.clauseKey, dataHash: word(2) }]);
        expect(placesOf(issues)).toEqual(["dataHash", "first", "second"].map((path) => `${TWO_FILLS.clauseKey}:${path}`));
    });

    it("gives a design that does not hash as the reason", () => {
        const { agreement, checkoutHash } = instantiate({ documents: DESIGNER_DOCUMENTS }, { anticipatedEvents: DESIGNER_EVENTS });
        const [entry] = design.processDesign.agreements;
        const unhashable = { ...design, processDesign: { ...design.processDesign, agreements: [{ ...entry, follows: "" as never }] } };
        const { issues } = validateCommitmentAgreement(agreement, checkoutHash, DESIGN_SPECS, COMMITMENT, unhashable);
        expect(placesOf(issues)).toEqual(["(provenance):processDesignHash"]);
        expect(issues[0].message).toMatch(/^the design does not hash: .*follows is not a list/);
    });

    it("refuses an order missing a clause of the registered agreement it names, agreement-scoped and process-design-scoped alike, by slug and full hash", () => {
        const { agreement: full } = instantiate({ documents: DESIGNER_DOCUMENTS }, { anticipatedEvents: DESIGNER_EVENTS });
        for (const dropped of ["figaro-consent", "figaro-property-transfer"]) {
            const short = { ...full, clauses: full.clauses.filter((s) => s.clause !== keyOf(dropped)) };
            const check = validateCommitmentAgreement(short, computeCheckoutHash(short), DESIGN_SPECS, COMMITMENT, design);
            expect(check.ok).toBe(false);
            expect(check.issues).toHaveLength(1);
            expect(() => assertAgreementSignable(short, computeCheckoutHash(short), DESIGN_SPECS, COMMITMENT, design))
                .toThrow(new RegExp(`${dropped} clause: the order does not carry this clause, which process design ${deriveProcessDesignSlug(processDesignHash)} \\(${processDesignHash}\\) composes`));
        }
    });

    it("passes a process-log clause carried as an empty anchor, and refuses the order that drops it", () => {
        const LOG_SPECS = specSourceFromFixtures(["figaro-commerce", "figaro-merchant-process"]);
        const logDesign = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: { ...COMMERCE, [keyOf("figaro-merchant-process")]: {} } }] });
        const anchored = { ...goldenLog().agreement, provenance: provenanceOf(logDesign), follows: [] };
        expect(validateCommitmentAgreement(anchored, computeCheckoutHash(anchored), LOG_SPECS, COMMITMENT, logDesign).issues).toEqual([]);
        // Carried is a check on keys: a withheld clause and a clause whose
        // spec is not loaded each count as carried for the DESIGN check — and
        // each is refused by the content check, since the sign gate refuses
        // what it cannot read (the ruling): the design issue list stays empty
        // and the one issue names the clause's own fault.
        const withheld = { ...anchored, clauses: anchored.clauses.map((s) => s.clause === keyOf("figaro-merchant-process") ? withholdClauseContent(s) : s) };
        const withheldCheck = validateCommitmentAgreement(withheld, computeCheckoutHash(withheld), LOG_SPECS, COMMITMENT, logDesign);
        expect(placesOf(withheldCheck.issues)).toEqual([`${keyOf("figaro-merchant-process")}:dataHash`]);
        expect(() => assertAgreementSignable(withheld, computeCheckoutHash(withheld), LOG_SPECS, COMMITMENT, logDesign)).toThrow(/content is withheld/);
        const commerceOnly = specSourceFromFixtures(["figaro-commerce"]);
        const unloadedCheck = validateCommitmentAgreement(anchored, computeCheckoutHash(anchored), commerceOnly, COMMITMENT, logDesign);
        expect(placesOf(unloadedCheck.issues)).toEqual([`${keyOf("figaro-merchant-process")}:clause`]);
        expect(() => assertAgreementSignable(anchored, computeCheckoutHash(anchored), commerceOnly, COMMITMENT, logDesign)).toThrow(/spec is not loaded/);
        const dropped = { ...anchored, clauses: anchored.clauses.filter((s) => s.clause !== keyOf("figaro-merchant-process")) };
        expect(() => assertAgreementSignable(dropped, computeCheckoutHash(dropped), LOG_SPECS, COMMITMENT, logDesign))
            .toThrow(/figaro-merchant-process clause: the order does not carry this clause/);
    });

    it("refuses an order missing the commerce clause its agreement composes, as for any composed clause", () => {
        const built = buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": { ...COMMERCE, [keyOf("figaro-merchant-process")]: {} } },
            specs: SPECS,
        });
        const picked = pickedOf(built);
        const full = { ...goldenLog().agreement, provenance: provenanceOf(built), follows: [] };
        expect(validateCommitmentAgreement(full, computeCheckoutHash(full), SPECS, COMMITMENT, picked).issues).toEqual([]);
        const dropped = { ...full, clauses: full.clauses.filter((s) => s.clause !== keyOf("figaro-commerce")) };
        expect(() => assertAgreementSignable(dropped, computeCheckoutHash(dropped), SPECS, COMMITMENT, picked))
            .toThrow(/figaro-commerce clause: the order does not carry this clause/);
    });

    it("refuses, at each party's signature, a design-built agreement whose topology leaf is absent or not well formed", () => {
        const built = buildProcessDesign({
            orders: [ORDERS[0]],
            clausesByOrderId: { "synthetic-root": COMMERCE },
            specs: SPECS,
        });
        const picked = pickedOf(built);
        const provenance = provenanceOf(built);
        const { agreement } = buildOrderAgreement(BUYER, SELLER, { [keyOf("figaro-commerce")]: commerceData() }, SPECS);
        const issuesOf = (follows: unknown) => {
            const a = { ...agreement, provenance, ...(follows === undefined ? {} : { follows }) } as Agreement;
            return validateCommitmentAgreement(a, rootOrZero(a), SPECS, COMMITMENT, picked).issues;
        };
        expect(issuesOf([])).toEqual([]);
        const absent = issuesOf(undefined);
        expect(placesOf(absent)).toEqual(["(topology):follows"]);
        expect(absent[0].message).toMatch(/carries no topology leaf/);
        expect(issuesOf(["0x1234"]).map((i) => i.message).join(" ")).toMatch(/not a 32-byte order hash/);
        expect(issuesOf([`0x${"a1".repeat(32)}`, `0x${"A1".repeat(32)}`]).map((i) => i.message).join(" ")).toMatch(/twice/);
        for (const noList of ["0xab", null]) expect(issuesOf(noList).map((i) => i.message).join(" ")).toMatch(/not a list/);
        expect(() => assertAgreementSignable({ ...agreement, provenance } as Agreement, computeCheckoutHash({ ...agreement, provenance }), SPECS, COMMITMENT, picked))
            .toThrow(/carries no topology leaf/);
        // An agreement built without a design may omit the leaf, as it omits provenance.
        expect(validateCommitmentAgreement(agreement, computeCheckoutHash(agreement), SPECS, COMMITMENT, null).issues).toEqual([]);
    });

    it("refuses, at each party's signature, an order whose signed edges depart in number from every design entry of its registered agreement", () => {
        // The root and the grandchild bind one registered agreement, with zero
        // and two edges; the child binds another, with one.
        const LOG = keyOf("figaro-merchant-process");
        const { design: picked, rootEntry, childEntry, grandchildEntry, processDesignHash } = threeOrderDesign();
        expect(rootEntry.agreementHash).toBe(grandchildEntry.agreementHash);
        const edge = (n: number) => `0x${n.toString(16).padStart(2, "0").repeat(32)}` as `0x${string}`;
        const orderFor = (agreementHash: `0x${string}`, clauses: Record<string, Record<string, unknown>>, follows: `0x${string}`[]) => {
            const { agreement } = buildOrderAgreement(BUYER, SELLER, clauses, SPECS);
            const signed: Agreement = { ...agreement, provenance: { agreementHash, processDesignHash }, follows };
            return { signed, root: computeCheckoutHash(signed) };
        };
        const commerceOnly = { [keyOf("figaro-commerce")]: commerceData() };
        const withLog = { ...commerceOnly, [LOG]: {} };
        // An order that follows another joins its process; one that follows
        // none is signed here as the opening order.
        const commitmentOf = (o: { signed: Agreement }) => (o.signed.follows?.length ? JOINING_COMMITMENT : COMMITMENT);
        const issuesOf = (o: { signed: Agreement; root: `0x${string}` }) =>
            validateCommitmentAgreement(o.signed, o.root, SPECS, commitmentOf(o), picked).issues;

        // The design's edge count for each entry passes: commerce alone is the
        // root with none or the grandchild with two; the child has one.
        expect(issuesOf(orderFor(rootEntry.agreementHash, commerceOnly, []))).toEqual([]);
        expect(issuesOf(orderFor(rootEntry.agreementHash, commerceOnly, [edge(1), edge(2)]))).toEqual([]);
        expect(issuesOf(orderFor(childEntry.agreementHash, withLog, [edge(1)]))).toEqual([]);

        // Any other count matches no entry of that registered agreement.
        for (const [agreementHash, clauses, follows] of [
            [rootEntry.agreementHash, commerceOnly, [edge(1)]],
            [rootEntry.agreementHash, commerceOnly, [edge(1), edge(2), edge(3)]],
            [childEntry.agreementHash, withLog, []],
            [childEntry.agreementHash, withLog, [edge(1), edge(2)]],
        ] as const) {
            const o = orderFor(agreementHash, clauses, [...follows]);
            const issues = issuesOf(o);
            expect(placesOf(issues)).toEqual(["(topology):follows"]);
            expect(issues[0].message).toMatch(new RegExp(`follows ${follows.length} order`));
            expect(() => assertAgreementSignable(o.signed, o.root, SPECS, commitmentOf(o), picked))
                .toThrow(/\(topology\) follows: .*the design gives/);
        }
    });

    it("refuses a commitment that opens a process (processId zero) and names any order it follows", () => {
        const built = buildProcessDesign({
            orders: [
                { orderHash: "root", follows: [] },
                { orderHash: "child", follows: ["root"] },
            ],
            clausesByOrderId: { root: COMMERCE, child: COMMERCE },
            specs: SPECS,
        });
        const picked: HydratedProcessDesign = { processDesign: built.processDesign, agreements: built.agreements };
        const { agreement } = buildOrderAgreement(BUYER, SELLER, { [keyOf("figaro-commerce")]: commerceData() }, SPECS);
        const signed: Agreement = {
            ...agreement,
            provenance: provenanceOf(built, 1),
            follows: [`0x${"a1".repeat(32)}`],
        };
        const root = computeCheckoutHash(signed);
        // Joining the process, the edge matches the child's entry.
        expect(validateCommitmentAgreement(signed, root, SPECS, JOINING_COMMITMENT, picked).issues).toEqual([]);
        // Opening one, any edge is refused, with no design in hand as with one.
        const opening = validateCommitmentAgreement(signed, root, SPECS, COMMITMENT, picked).issues;
        expect(placesOf(opening)).toEqual(["(topology):follows"]);
        expect(opening[0].message).toMatch(/opens a process \(processId zero\).*names 1/);
        expect(() => assertAgreementSignable(signed, root, SPECS, COMMITMENT, picked)).toThrow(/opens a process/);
        const bare: Agreement = { ...agreement, follows: [`0x${"a1".repeat(32)}`] };
        expect(validateCommitmentAgreement(bare, computeCheckoutHash(bare), SPECS, COMMITMENT, null).issues.map((i) => i.message).join(" "))
            .toMatch(/opens a process/);
        expect(validateCommitmentAgreement(bare, computeCheckoutHash(bare), SPECS, JOINING_COMMITMENT, null).issues).toEqual([]);
    });

    describe("followedOrderIssues — the counter-signer's own read of the orders an agreement follows", () => {
        const { design, rootEntry, childEntry, grandchildEntry, processDesignHash } = threeOrderDesign();
        const PROCESS = JOINING_COMMITMENT.processId;
        const ROOT_ORDER = `0x${"01".repeat(32)}` as const;
        const CHILD_ORDER = `0x${"02".repeat(32)}` as const;
        const STRAY_ORDER = `0x${"03".repeat(32)}` as const;
        const instantiating = (agreementHash: `0x${string}`, follows: `0x${string}`[] = [], hash = processDesignHash): Agreement => ({
            version: "a1", buyer: BUYER, seller: SELLER, clauses: [],
            provenance: { agreementHash, processDesignHash: hash }, follows,
        });
        const reads = [
            { orderHash: ROOT_ORDER, processId: PROCESS, agreement: instantiating(rootEntry.agreementHash) },
            { orderHash: CHILD_ORDER, processId: PROCESS, agreement: instantiating(childEntry.agreementHash, [ROOT_ORDER]) },
        ];
        const grandchild = (follows: `0x${string}`[]) => instantiating(grandchildEntry.agreementHash, follows);

        it("passes edges that name the design entry's parents, in its order, in the process the order joins", () => {
            expect(sdk.followedOrderIssues(grandchild([ROOT_ORDER, CHILD_ORDER]), JOINING_COMMITMENT, design, reads)).toEqual([]);
            expect(sdk.followedOrderIssues(instantiating(childEntry.agreementHash, [ROOT_ORDER]), JOINING_COMMITMENT, design, reads)).toEqual([]);
        });

        it("refuses an order whose edges differ from its design entry's", () => {
            const swapped = sdk.followedOrderIssues(grandchild([CHILD_ORDER, ROOT_ORDER]), JOINING_COMMITMENT, design, reads);
            expect(swapped.map((i) => i.path)).toEqual(["follows.0", "follows.1"]);
            expect(swapped[0].message).toMatch(/the design's entry follows agreement-0 at this place/);
            // A child naming the grandchild's sibling place: the child follows the child.
            const self = sdk.followedOrderIssues(instantiating(childEntry.agreementHash, [CHILD_ORDER]), JOINING_COMMITMENT, design, reads);
            expect(self.map((i) => i.path)).toEqual(["follows.0"]);
        });

        it("refuses an edge the chain records as no order, an order of another process, and one whose agreement was not read", () => {
            const unknown = sdk.followedOrderIssues(grandchild([ROOT_ORDER, STRAY_ORDER]), JOINING_COMMITMENT, design, reads);
            expect(unknown.map((i) => i.message).join(" ")).toMatch(/records as no committed order/);
            const elsewhere = [...reads, { orderHash: STRAY_ORDER, processId: `0x${"ee".repeat(32)}` as `0x${string}`, agreement: reads[1].agreement }];
            expect(sdk.followedOrderIssues(grandchild([ROOT_ORDER, STRAY_ORDER]), JOINING_COMMITMENT, design, elsewhere).map((i) => i.message).join(" "))
                .toMatch(/committed in process 0xee.*joins process/);
            const unread = [reads[0], { ...reads[1], agreement: null }];
            expect(sdk.followedOrderIssues(grandchild([ROOT_ORDER, CHILD_ORDER]), JOINING_COMMITMENT, design, unread).map((i) => i.message).join(" "))
                .toMatch(/agreement was not read/);
        });

        it("refuses an edge naming an order of another process design", () => {
            const foreign = [reads[0], { ...reads[1], agreement: instantiating(childEntry.agreementHash, [ROOT_ORDER], `0x${"cd".repeat(32)}`) }];
            expect(sdk.followedOrderIssues(grandchild([ROOT_ORDER, CHILD_ORDER]), JOINING_COMMITMENT, design, foreign).map((i) => i.message).join(" "))
                .toMatch(/instantiates process design 0xcdcd/);
        });

        it("leaves to the sign gate what it holds: no design, no provenance, a count no entry has", () => {
            expect(sdk.followedOrderIssues(grandchild([STRAY_ORDER, STRAY_ORDER]), JOINING_COMMITMENT, null, [])).toEqual([]);
            expect(sdk.followedOrderIssues({ ...grandchild([STRAY_ORDER]), provenance: undefined }, JOINING_COMMITMENT, design, [])).toEqual([]);
            // The grandchild's agreement stands in entries of no edge and of two.
            for (const follows of [[STRAY_ORDER], [STRAY_ORDER, STRAY_ORDER, STRAY_ORDER]]) {
                expect(sdk.followedOrderIssues(grandchild(follows), JOINING_COMMITMENT, design, [])).toEqual([]);
            }
        });

        it("passes an order that fits either of two entries of one agreement, each following another parent", () => {
            const LEAF = { [keyOf("figaro-geolocation")]: {} };
            const forked = hydrateAuthored({
                agreements: [
                    { id: "root", clauses: COMMERCE },
                    { id: "child", clauses: { ...COMMERCE, ...LEAF }, follows: ["root"] },
                    { id: "under-root", clauses: LEAF, follows: ["root"] },
                    { id: "under-child", clauses: LEAF, follows: ["child"] },
                ],
            });
            const instance = (index: number, follows: `0x${string}`[] = []) => {
                const { agreementHash, processDesignHash: hash } = provenanceOf(forked, index);
                return instantiating(agreementHash, follows, hash);
            };
            const orders = [
                { orderHash: ROOT_ORDER, processId: PROCESS, agreement: instance(0) },
                { orderHash: CHILD_ORDER, processId: PROCESS, agreement: instance(1, [ROOT_ORDER]) },
            ];
            expect(sdk.followedOrderIssues(instance(2, [ROOT_ORDER]), JOINING_COMMITMENT, forked, orders)).toEqual([]);
            expect(sdk.followedOrderIssues(instance(3, [CHILD_ORDER]), JOINING_COMMITMENT, forked, orders)).toEqual([]);
        });
    });

    it("refuses an order carrying a clause the design does not compose — a registered one with content, and an unregistered one withheld", () => {
        const { agreement } = instantiate({ documents: DESIGNER_DOCUMENTS }, { anticipatedEvents: DESIGNER_EVENTS });
        // A clause of a REGISTERED spec the design never composed, well-formed
        // (a process log's empty anchor), so the one issue is the design's.
        const withLog = specSourceOf([...DESIGN_SPECS.list(), viewOf(rawSpecOf("figaro-merchant-process"))]);
        const extra = {
            ...agreement,
            clauses: [...agreement.clauses, { clause: keyOf("figaro-merchant-process"), data: {} }],
        };
        const extraCheck = validateCommitmentAgreement(extra, computeCheckoutHash(extra), withLog, COMMITMENT, design);
        expect(extraCheck.ok).toBe(false);
        expect(placesOf(extraCheck.issues)).toEqual([`${keyOf("figaro-merchant-process")}:clause`]);
        expect(() => assertAgreementSignable(extra, computeCheckoutHash(extra), withLog, COMMITMENT, design))
            .toThrow(/the order carries this clause, which process design .* does not compose/);
        // A content-withheld leaf under a key no registry knows: nothing to
        // validate, nothing to show, and not the design's — refused by the
        // same rule, before any spec is asked for.
        const stray = { ...agreement, clauses: [...agreement.clauses, { clause: `0x${"ab".repeat(32)}` as const, dataHash: `0x${"cd".repeat(32)}` as const }] };
        const strayCheck = validateCommitmentAgreement(stray, computeCheckoutHash(stray), DESIGN_SPECS, COMMITMENT, design);
        expect(strayCheck.ok).toBe(false);
        // Two faults, each named: the leaf is withheld (unreadable at sign), and the design does not compose it.
        expect(strayCheck.issues.map((i) => i.path)).toEqual(["dataHash", "clause"]);
        expect(() => assertAgreementSignable(stray, computeCheckoutHash(stray), DESIGN_SPECS, COMMITMENT, design))
            .toThrow(/does not compose/);
    });

    it("refuses a design that is not the one the agreement's provenance names", () => {
        const { agreement, checkoutHash } = instantiate({ documents: DESIGNER_DOCUMENTS }, { applicableLaw: "England-Wales" },
            { agreementHash, processDesignHash: `0x${"5e".repeat(32)}` });
        expect(() => assertAgreementSignable(agreement, checkoutHash, DESIGN_SPECS, COMMITMENT, design))
            .toThrow(/provenance/);
    });

    it("refuses an agreement naming a registered agreement the design does not bind", () => {
        const { agreement, checkoutHash } = instantiate({ documents: DESIGNER_DOCUMENTS }, { anticipatedEvents: DESIGNER_EVENTS },
            { agreementHash: word(0x5e), processDesignHash });
        const { issues } = validateCommitmentAgreement(agreement, checkoutHash, DESIGN_SPECS, COMMITMENT, design);
        expect(placesOf(issues)).toEqual(["(provenance):agreementHash"]);
        expect(issues[0].message).toMatch(/binds no registered agreement/);
    });

    it("refuses an agreement naming no design when a design is supplied", () => {
        const { agreement } = buildOrderAgreement(BUYER, SELLER, { [keyOf("figaro-commerce")]: commerceData() }, DESIGN_SPECS);
        expect(() => assertAgreementSignable(agreement, computeCheckoutHash(agreement), DESIGN_SPECS, COMMITMENT, design))
            .toThrow(/provenance/);
    });
});

describe("the sign gate and the blinding value of a private clause", () => {
    /** A private clause no one has seen; `block` carries the fill lists under test. */
    const privateRaw = (clauseId: string, block?: Record<string, unknown>) => ({
        clauseId, version: 1, title: "Private", description: "A private value of few possibilities.",
        fields: [{ name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" }, BLINDING_FIELD],
        ...(block !== undefined && { block }),
    });
    const ONE = viewOf(privateRaw("test-private-one"));
    const TWO = viewOf(privateRaw("test-private-two"));
    const value = (byte: string) => `0x${byte.repeat(32)}`;
    const gate = (specs: SpecSource, clauses: Record<`0x${string}`, Record<string, unknown>>) => {
        const { agreement, checkoutHash } = buildOrderAgreement(BUYER, SELLER, clauses, specs);
        return validateCommitmentAgreement(agreement, checkoutHash, specs, COMMITMENT, null);
    };

    it("passes a private clause whose blinding value is fresh", () => {
        const check = gate(specSourceOf([ONE]), { [ONE.clauseKey]: { grade: "b", blinding: value("3c") } });
        expect(check.issues).toEqual([]);
    });

    it("checks the content of a clause whose block says article attestations and whose spec does not declare emptyAnchor: block is presentation", () => {
        const LOG = viewOf(privateRaw("test-private-log", { design: { article: "attestations" } }));
        const specs = specSourceOf([LOG]);
        // Content with no blinding value is refused, and so is a zero one.
        const missing = gate(specs, { [LOG.clauseKey]: { grade: "b" } });
        expect(missing.ok).toBe(false);
        expect(missing.issues).toEqual([expect.objectContaining({ clause: LOG.clauseKey, path: "$.blinding" })]);
        const zero = gate(specs, { [LOG.clauseKey]: { grade: "b", blinding: value("00") } });
        expect(zero.issues).toEqual([expect.objectContaining({ clause: LOG.clauseKey, path: "blinding", message: expect.stringMatching(/zero/) })]);
        // The article admits no empty anchor: `{}` is validated over the
        // fields like any content, and its required fields are missing.
        const empty = gate(specs, { [LOG.clauseKey]: {} });
        expect(empty.ok).toBe(false);
        expect(empty.issues.map((i) => i.path).sort()).toEqual(["$.blinding", "$.grade"]);
    });

    it("accepts the empty anchor for a stranger's clause that declares emptyAnchor under another article, and refuses any content for it", () => {
        const PORT = viewOf({
            clauseId: "harbor-port-calls", version: 3, title: "Port calls", description: "A vessel's port calls, attested as they happen.",
            fields: [{ name: "call", type: "enum", values: ["arrived", "berthed", "sailed"], required: true }],
            stages: { "1": [{ name: "berth", type: "string", required: true }] },
            emptyAnchor: true,
            block: { design: { article: "harbor-log" } },
        });
        expect(PORT.emptyAnchor).toBe(true);
        const specs = specSourceOf([PORT]);
        expect(gate(specs, { [PORT.clauseKey]: {} }).issues).toEqual([]);
        const content = gate(specs, { [PORT.clauseKey]: { call: "arrived" } });
        expect(content.ok).toBe(false);
        expect(content.issues).toEqual([expect.objectContaining({ clause: PORT.clauseKey, path: "$", message: expect.stringMatching(/emptyAnchor/) })]);
        // The tooling leaves the empty anchor as it is: no default, no blinding.
        expect(withSpecDefaults(specs, PORT.clauseKey, {})).toEqual({});
        expect(withClauseBlinding(specs, PORT.clauseKey, {})).toEqual({});
    });

    it.each([
        ["block.design.fills", { design: { article: "terms", fills: ["blinding"] } }],
        ["block.checkout.catalogueFills", { design: { article: "terms" }, checkout: { catalogueFills: ["blinding"] } }],
        ["block.checkout.profileFills", { design: { article: "terms" }, checkout: { profileFills: ["blinding"] } }],
        ["block.checkout.catalogueMeasures", { design: { article: "terms" }, checkout: { catalogueMeasures: { blinding: { from: "massGrams", combine: "sum" } } } }],
    ])("refuses a blinding field named in %s: its value would be public and the same in every order", (list, block) => {
        const named = viewOf(privateRaw("test-private-named", block));
        const check = gate(specSourceOf([named]), { [named.clauseKey]: { grade: "b", blinding: value("3c") } });
        expect(check.ok).toBe(false);
        const issue = check.issues.find((i) => i.path === "blinding");
        expect(issue?.clause).toBe(named.clauseKey);
        expect(issue?.message).toContain(list);
        expect(issue?.message).toMatch(/party that fills/);
    });

    it.each([
        ["block.design.fills", { design: { article: "terms", fills: ["grade"] } }],
        ["block.checkout.catalogueFills", { design: { article: "terms" }, checkout: { catalogueFills: ["grade"] } }],
        ["block.checkout.profileFills", { design: { article: "terms" }, checkout: { profileFills: ["grade"] } }],
    ])("refuses a private field named in %s: its value would be pinned in plain text in a public document", (list, block) => {
        const named = viewOf(privateRaw("test-private-grade-named", block));
        const check = gate(specSourceOf([named]), { [named.clauseKey]: { grade: "b", blinding: value("3c") } });
        expect(check.ok).toBe(false);
        const issue = check.issues.find((i) => i.path === "grade");
        expect(issue?.clause).toBe(named.clauseKey);
        expect(issue?.message).toContain("test-private-grade-named");
        expect(issue?.message).toContain("grade");
        expect(issue?.message).toContain(list);
        expect(issue?.message).toMatch(/plain text/);
    });

    it.each(clauseNames())(
        "the reference clause %s names no private field in a list another actor fills",
        (name) => {
            const view = viewOf(rawSpecOf(name));
            expect(namedPrivateFieldIssues(view.clauseKey, view)).toEqual([]);
        },
    );

    it("refuses a private object field named in a fill list, whose private value is nested", () => {
        const nested = viewOf({
            clauseId: "test-private-nested-named", version: 1, title: "Private", description: "A private value nested in an object.",
            fields: [
                { name: "terms", type: "object", required: true, disposition: "private", fields: [{ name: "grade", type: "enum", values: ["a", "b"], required: true, disposition: "private" }] },
                BLINDING_FIELD,
            ],
            block: { design: { article: "terms" }, checkout: { profileFills: ["terms"] } },
        });
        const check = gate(specSourceOf([nested]), { [nested.clauseKey]: { terms: { grade: "a" }, blinding: value("3c") } });
        expect(check.ok).toBe(false);
        expect(check.issues).toContainEqual(expect.objectContaining({
            clause: nested.clauseKey, path: "terms", message: expect.stringContaining("block.checkout.profileFills"),
        }));
    });

    it.each<[string, typeof validateCommitmentAgreement, Agreement["clauses"][number], string[]]>([
        ["an empty anchor", validateCommitmentAgreement, { clause: keyOf("figaro-merchant-process"), data: {} }, []],
        ["a withheld private clause of the public form", validatePublicFormAgreement, withholdClauseContent({ clause: ONE.clauseKey, data: { grade: "b" } }), []],
        ["one that carries content and a fingerprint", validateCommitmentAgreement, { clause: ONE.clauseKey, data: {}, dataHash: word(1) }, ["dataHash"]],
        ["one whose content is withheld", validateCommitmentAgreement, { clause: ONE.clauseKey, dataHash: word(1) }, ["dataHash"]],
        ["one whose spec is not loaded", validateCommitmentAgreement, { clause: word(1), data: {} }, ["clause"]],
    ])("refuses bad content in the clause that stands after %s", (_first, validate, first, firstPaths) => {
        const COMMERCE_KEY = keyOf("figaro-commerce");
        const agreement: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [first, { clause: COMMERCE_KEY, data: { lineItems: 5 } }] };
        const { issues } = validate(agreement, rootOrZero(agreement), specSourceWithRegistrations(SPECS, [ONE]), COMMITMENT, null);
        expect(placesOf(issues)).toEqual([...firstPaths.map((path) => `${first.clause}:${path}`), `${COMMERCE_KEY}:$.lineItems`]);
    });

    /** A private clause whose spec signs the empty anchor. */
    const ANCHOR: ProjectionSpecView = { ...ONE, emptyAnchor: true };

    it("draws no blinding value for an empty anchor and builds no field tree for it, nor for a clause whose spec is not loaded", () => {
        const specs = specSourceOf([ANCHOR]);
        const empty = {};
        expect(withClauseBlinding(specs, ANCHOR.clauseKey, empty)).toBe(empty);
        for (const clause of [ANCHOR.clauseKey, word(1)]) {
            const entry = { clause, data: { blinding: value("3c") } };
            expect(withPrivateFieldTree(specs, entry)).toBe(entry);
        }
    });

    it("gives content carried in an empty anchor as the one reason, its blinding value unread", () => {
        const { issues } = gate(specSourceOf([ANCHOR]), { [ANCHOR.clauseKey]: { grade: "b", blinding: value("00") } });
        expect(placesOf(issues)).toEqual([`${ANCHOR.clauseKey}:$`]);
    });

    const DRAWN = { grade: "b", blinding: value("3c") };
    it.each<[string, ProjectionSpecView | undefined, Record<string, unknown>, Record<string, unknown>, string]>([
        ["a public entry of a null format", undefined, commerceData(), { dataHashFormat: null }, "dataHashFormat"],
        ["a public entry of format 3", undefined, commerceData(), { dataHashFormat: 3 }, "dataHashFormat"],
        ["a public entry of format \"1\"", undefined, commerceData(), { dataHashFormat: "1" }, "dataHashFormat"],
        ["a public entry of a null blinding field", undefined, commerceData(), { blindingField: null }, "dataHashFormat"],
        ["a private entry of format 3", ONE, DRAWN, { dataHashFormat: 3, blindingField: "blinding" }, "dataHashFormat"],
        ["a private entry of format \"2\"", ONE, DRAWN, { dataHashFormat: "2", blindingField: "blinding" }, "dataHashFormat"],
        ["a private entry seeded by a name before its blinding field's", ONE, DRAWN, { dataHashFormat: 2, blindingField: "" }, "blindingField"],
        ["a private entry of format 3 with no value drawn", ONE, { grade: "b" }, { dataHashFormat: 3, blindingField: "other" }, "$.blinding"],
        ["a private entry of format \"2\" with no value drawn", ONE, { grade: "b" }, { dataHashFormat: "2", blindingField: "other" }, "$.blinding"],
    ])("refuses %s, for that one reason", (_what, view, data, entry, path) => {
        const clause = view?.clauseKey ?? keyOf("figaro-commerce");
        const agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [{ clause, data, ...entry }] } as Agreement;
        const { issues } = validateCommitmentAgreement(agreement, word(0), specSourceWithRegistrations(SPECS, [ONE]), COMMITMENT, null);
        expect(placesOf(issues)).toEqual([`${clause}:${path}`]);
    });

    it("names each private field a fill list names, after a public field and after the blinding field", () => {
        const mixed = bareView("test-mixed", word(1), { fields: [OPEN_FIELD, BLINDING_FIELD, SECRET_FIELD], hints: { designFills: ["blinding", "secret"] } });
        expect(namedPrivateFieldIssues("mixed", mixed).map((i) => i.path)).toEqual(["blinding", "secret"]);
    });

    it("signs two public fields that hold one 32-byte value: neither is a blinding value", () => {
        const HASHES = viewOf({
            clauseId: "test-two-public-hashes", version: 1, title: "Hashes", description: "Two public references.",
            fields: ["one", "two"].map((name) => ({ name, type: "string", format: "bytes32-hex", required: true })),
        });
        expect(gate(specSourceOf([HASHES]), { [HASHES.clauseKey]: { one: value("3c"), two: value("3c") } }).issues).toEqual([]);
    });

    it("refuses a zero blinding value", () => {
        const check = gate(specSourceOf([ONE]), { [ONE.clauseKey]: { grade: "b", blinding: value("00") } });
        expect(check.ok).toBe(false);
        expect(check.issues).toEqual([expect.objectContaining({ clause: ONE.clauseKey, path: "blinding", message: expect.stringMatching(/zero.*draw a fresh/) })]);
    });

    it("refuses two clauses of one agreement that share a blinding value", () => {
        const shared = value("3c");
        const check = gate(specSourceOf([ONE, TWO]), {
            [ONE.clauseKey]: { grade: "b", blinding: shared },
            [TWO.clauseKey]: { grade: "a", blinding: upperHex(shared) },
        });
        expect(check.ok).toBe(false);
        expect(check.issues).toHaveLength(1);
        expect(check.issues[0]).toEqual(expect.objectContaining({ path: "blinding", message: expect.stringMatching(/same blinding value.*draw a fresh/) }));
    });

    it("the public form keeps the checkoutHash, withholds the blinding value with the clause, and its dataHash covers the value", () => {
        const specs = specSourceOf([ONE]);
        const { agreement, checkoutHash } = buildOrderAgreement(BUYER, SELLER, { [ONE.clauseKey]: { grade: "b", blinding: value("3c") } }, specs);
        const pinned = publicForm(agreement, specs);
        expect(computeCheckoutHash(pinned)).toBe(checkoutHash);
        expect(pinned.clauses[0].data).toBeUndefined();
        expect(JSON.stringify(pinned)).not.toContain("3c3c");
        expect(pinned.clauses[0].dataHash).toBe(hashClauseData(agreement.clauses[0]));
        const other = buildOrderAgreement(BUYER, SELLER, { [ONE.clauseKey]: { grade: "b", blinding: value("4d") } }, specs);
        expect(hashClauseData(other.agreement.clauses[0])).not.toBe(pinned.clauses[0].dataHash);
    });
});

describe("specIsProcessLog — the ladder a reference interface presents as a lifecycle", () => {
    it("is every clause of the attestations article", () => {
        expect(specIsProcessLog(viewOf(rawSpecOf("figaro-merchant-process")))).toBe(true);
    });

    // One article sorts before "attestations" and one after it.
    it.each(["agreement", "billing", undefined])("is no clause of the article %s", (article) => {
        const view = viewOf(rawSpecOf("figaro-merchant-process"));
        expect(specIsProcessLog({ ...view, hints: { ...view.hints!, article } })).toBe(false);
        expect(specIsProcessLog({ ...view, hints: undefined })).toBe(false);
    });
});
