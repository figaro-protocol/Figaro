import { describe, it, expect } from "vitest";
import {
    deriveInFlightOrders,
    deriveClauseWithdrawGate,
    deriveProcessWithdrawGate,
    deriveAgreementWithdrawGate,
    type InFlightAgreement,
} from "../src/derive/withdraw.js";
import type { CoreEvents } from "../src/state.js";
import type { Agreement } from "../src/agreement.js";
import type {
    Hex,
    Address,
    OrderCommittedEvent,
    OrderResolvedEvent,
    ProcessResolvedEvent,
} from "../src/types.js";
import { keyOf } from "./specFixtures.js";
import { ANVIL_ACCOUNTS } from "../../test/fixtures/anvilAccounts.js";

const BUYER = ANVIL_ACCOUNTS[0] as Address;
const SELLER = ANVIL_ACCOUNTS[1] as Address;
const CURRENCY = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address;

const PROC_A = ("0x" + "a".repeat(64)) as Hex;
const PROC_B = ("0x" + "b".repeat(64)) as Hex;
const ORDER_1 = ("0x" + "11".repeat(32)) as Hex;
const CHECKOUT_HASH = ("0x" + "99".repeat(32)) as Hex;

function committed(overrides: Partial<OrderCommittedEvent> = {}): OrderCommittedEvent {
    return {
        orderHash: ORDER_1,
        processId: PROC_A,
        buyer: BUYER,
        seller: SELLER,
        token: CURRENCY,
        payment: 1000n,
        runningTotal: 1000n,
        checkoutHash: CHECKOUT_HASH,
        salt: 0n,
        commitDeadline: 0n,
        blockNumber: 1,
        transactionHash: null,
        ...overrides,
    };
}

function coreEvents(overrides: Partial<CoreEvents> = {}): CoreEvents {
    return {
        orderCommitted: [],
        orderResolved: [],
        processResolved: [],
        ...overrides,
    };
}

/** An agreement composing exactly the given clause ids (data is irrelevant to
 *  the gate — it keys on `clauseEntry.clause`). */
function agreementWith(clauses: string[]): Agreement {
    return {
        version: "a1",
        buyer: BUYER,
        seller: SELLER,
        clauses: clauses.map((name) => ({ clause: keyOf(name), data: {} })),
    };
}

// ── deriveInFlightOrders ──────────────────────────────────────────────────────

describe("deriveInFlightOrders", () => {
    it("returns nothing for an empty event set", () => {
        expect(deriveInFlightOrders(coreEvents())).toEqual([]);
    });

    it("surfaces a committed, unresolved order as in-flight", () => {
        const refs = deriveInFlightOrders(coreEvents({ orderCommitted: [committed()] }));
        expect(refs).toHaveLength(1);
        expect(refs[0]).toMatchObject({ orderHash: ORDER_1, processId: PROC_A, checkoutHash: CHECKOUT_HASH });
    });

    it("drops orders whose process resolved (atomic resolution)", () => {
        const events = coreEvents({
            orderCommitted: [committed()],
            orderResolved: [{ orderHash: ORDER_1, processId: PROC_A, sellerPayout: 3000n, buyerPayout: 1000n, blockNumber: 2 } as OrderResolvedEvent],
            processResolved: [{ processId: PROC_A, buyer: BUYER, orderCount: 1n, blockNumber: 2 } as ProcessResolvedEvent],
        });
        expect(deriveInFlightOrders(events)).toEqual([]);
    });
});

// ── Clause gate ────────────────────────────────────────────────────────────────

describe("deriveClauseWithdrawGate", () => {
    it("zero orders → canWithdraw true (absence, not error)", () => {
        expect(deriveClauseWithdrawGate(keyOf("figaro-emissions"), [])).toEqual({
            canWithdraw: true,
            inFlightCount: 0,
            unverifiedCount: 0,
        });
    });

    it("an in-flight order composing the clause → false with the count", () => {
        const agreements: InFlightAgreement[] = [
            { processId: PROC_A, agreement: agreementWith(["figaro-commerce", "figaro-emissions"]) },
        ];
        expect(deriveClauseWithdrawGate(keyOf("figaro-emissions"), agreements)).toEqual({
            canWithdraw: false,
            inFlightCount: 1,
            unverifiedCount: 0,
        });
    });

    it("in-flight orders NOT composing the clause → true", () => {
        const agreements: InFlightAgreement[] = [
            { processId: PROC_A, agreement: agreementWith(["figaro-commerce", "figaro-modalities"]) },
        ];
        expect(deriveClauseWithdrawGate(keyOf("figaro-emissions"), agreements).canWithdraw).toBe(true);
    });

    it("counts each in-flight order naming the clause", () => {
        const agreements: InFlightAgreement[] = [
            { processId: PROC_A, agreement: agreementWith(["figaro-emissions"]) },
            { processId: PROC_A, agreement: agreementWith(["figaro-emissions", "figaro-commerce"]) },
            { processId: PROC_B, agreement: agreementWith(["figaro-commerce"]) },
        ];
        expect(deriveClauseWithdrawGate(keyOf("figaro-emissions"), agreements).inFlightCount).toBe(2);
    });

    it("unverified-only (party-private terms) → surfaced as a caveat, never blocking", () => {
        const agreements: InFlightAgreement[] = [
            { processId: PROC_A, agreement: null },
        ];
        expect(deriveClauseWithdrawGate(keyOf("figaro-emissions"), agreements)).toEqual({
            canWithdraw: true,
            inFlightCount: 0,
            unverifiedCount: 1,
        });
    });

    it("mixed: a verified composing deal blocks, unverified counted alongside", () => {
        const agreements: InFlightAgreement[] = [
            { processId: PROC_A, agreement: agreementWith(["figaro-emissions"]) },
            { processId: PROC_B, agreement: null },
        ];
        expect(deriveClauseWithdrawGate(keyOf("figaro-emissions"), agreements)).toEqual({
            canWithdraw: false,
            inFlightCount: 1,
            unverifiedCount: 1,
        });
    });
});

// ── Assembly gate ────────────────────────────────────────────────────────────

const COMPOSITION = ("0x" + "c0".repeat(32)) as Hex;
const OTHER_COMPOSITION = ("0x" + "c1".repeat(32)) as Hex;
const AGREEMENT_HASH = ("0x" + "a0".repeat(32)) as Hex;
const OTHER_AGREEMENT_HASH = ("0x" + "a1".repeat(32)) as Hex;

/** An agreement whose provenance leaf names the given registered agreement
 *  and assembly. */
function instantiated(agreementHash: Hex, processDesignHash: Hex): Agreement {
    return { ...agreementWith(["figaro-commerce"]), follows: [], provenance: { agreementHash, processDesignHash } };
}

for (const [label, derive, key, other] of [
    ["deriveProcessWithdrawGate", deriveProcessWithdrawGate, COMPOSITION, OTHER_COMPOSITION],
    ["deriveAgreementWithdrawGate", deriveAgreementWithdrawGate, AGREEMENT_HASH, OTHER_AGREEMENT_HASH],
] as const) {
    const named = (k: Hex) => label === "deriveProcessWithdrawGate"
        ? instantiated(AGREEMENT_HASH, k)
        : instantiated(k, COMPOSITION);

    describe(label, () => {
        it("zero orders → canWithdraw true (absence, not error)", () => {
            expect(derive(key, [])).toEqual({ canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 });
        });

        it("a process whose verified provenance names the key → false", () => {
            expect(derive(key, [{ processId: PROC_A, agreement: named(key) }])).toEqual({
                canWithdraw: false, inFlightCount: 1, unverifiedCount: 0,
            });
        });

        it("matches the key in any letter case", () => {
            const upper = key.toUpperCase().replace("0X", "0x") as Hex;
            expect(derive(upper, [{ processId: PROC_A, agreement: named(key) }]).inFlightCount).toBe(1);
        });

        it("a process naming another key, or no provenance, does NOT match", () => {
            expect(derive(key, [
                { processId: PROC_A, agreement: named(other) },
                { processId: PROC_B, agreement: agreementWith(["figaro-commerce"]) },
            ]).canWithdraw).toBe(true);
        });

        it("counts distinct in-flight processes, not orders", () => {
            expect(derive(key, [
                { processId: PROC_A, agreement: named(key) },
                { processId: PROC_A, agreement: named(key) },
                { processId: PROC_B, agreement: named(key) },
            ]).inFlightCount).toBe(2);
        });

        it("unverified-only: a process with an unverifiable agreement is a caveat, never blocking", () => {
            expect(derive(key, [
                { processId: PROC_A, agreement: named(key) },
                { processId: PROC_A, agreement: null },
            ])).toEqual({ canWithdraw: true, inFlightCount: 0, unverifiedCount: 1 });
        });

        it("mixed: a verified composing process blocks, unverified counted alongside", () => {
            expect(derive(key, [
                { processId: PROC_A, agreement: named(key) },
                { processId: PROC_B, agreement: null },
            ])).toEqual({ canWithdraw: false, inFlightCount: 1, unverifiedCount: 1 });
        });
    });
}

// ── The edges of each check ─────────────────────────────────────────────────

describe("the withdraw gates — the edges of each check", () => {
    const ORDER_2 = ("0x" + "22".repeat(32)) as Hex;
    const ORDER_3 = ("0x" + "33".repeat(32)) as Hex;
    const LOW_KEY = ("0x" + "00".repeat(32)) as Hex;

    it("lists the active orders of an open process, and passes over one whose own resolution was read", () => {
        // The process's ProcessResolved is not among the logs read; the
        // resolution of its second order is.
        const events = coreEvents({
            orderCommitted: [
                committed(),
                committed({ orderHash: ORDER_2, payment: 500n, runningTotal: 1500n, blockNumber: 2 }),
                committed({ orderHash: ORDER_3, payment: 500n, runningTotal: 2000n, blockNumber: 3 }),
            ],
            orderResolved: [{ orderHash: ORDER_2, processId: PROC_A, sellerPayout: 3500n, buyerPayout: 500n, blockNumber: 4 } as OrderResolvedEvent],
        });
        expect(deriveInFlightOrders(events).map((r) => r.orderHash)).toEqual([ORDER_1, ORDER_3]);
    });

    it("the clause gate reads on after an agreement it could not verify", () => {
        expect(deriveClauseWithdrawGate(keyOf("figaro-emissions"), [
            { processId: PROC_A, agreement: null },
            { processId: PROC_B, agreement: agreementWith(["figaro-emissions"]) },
        ])).toEqual({ canWithdraw: false, inFlightCount: 1, unverifiedCount: 1 });
    });

    for (const [label, derive, key, named] of [
        ["deriveProcessWithdrawGate", deriveProcessWithdrawGate, COMPOSITION, (k: Hex) => instantiated(AGREEMENT_HASH, k)],
        ["deriveAgreementWithdrawGate", deriveAgreementWithdrawGate, AGREEMENT_HASH, (k: Hex) => instantiated(k, COMPOSITION)],
    ] as const) {
        it(`${label} reads every order of a process, the earlier ones too`, () => {
            expect(derive(key, [
                { processId: PROC_A, agreement: named(key) },
                { processId: PROC_A, agreement: agreementWith(["figaro-commerce"]) },
            ])).toEqual({ canWithdraw: false, inFlightCount: 1, unverifiedCount: 0 });
        });

        it(`${label} reads every order of a process, the later ones too`, () => {
            expect(derive(key, [
                { processId: PROC_A, agreement: agreementWith(["figaro-commerce"]) },
                { processId: PROC_A, agreement: named(key) },
            ])).toEqual({ canWithdraw: false, inFlightCount: 1, unverifiedCount: 0 });
            expect(derive(key, [
                { processId: PROC_A, agreement: named(key) },
                { processId: PROC_A, agreement: null },
                { processId: PROC_B, agreement: named(key) },
            ])).toEqual({ canWithdraw: false, inFlightCount: 1, unverifiedCount: 1 });
        });

        it(`${label} reads on after a process it could not verify`, () => {
            expect(derive(key, [
                { processId: PROC_A, agreement: null },
                { processId: PROC_B, agreement: named(key) },
            ])).toEqual({ canWithdraw: false, inFlightCount: 1, unverifiedCount: 1 });
        });

        it(`${label} does not match a key that sorts before its own`, () => {
            expect(derive(key, [{ processId: PROC_A, agreement: named(LOW_KEY) }])).toEqual({ canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 });
        });
    }
});
