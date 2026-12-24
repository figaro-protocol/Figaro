import { describe, it, expect } from "vitest";
import {
    filterByClause,
    filterByProcess,
    filterByOrder,
    filterByStage,
} from "../src/derive/attestation.js";
import type { Address, AttestationEvent } from "../src/types.js";
import { keccak256, stringToHex, encodeAbiParameters } from "viem";
import { word } from "./hex.js";

// ── Helpers ─────────────────────────────────────────────────────────────────

const addr = (n: number): Address =>
    `0x${n.toString(16).padStart(40, "0")}` as Address;

// Two arbitrary clause IDs — the filters are clause-agnostic.
const CLAUSE_A_ID = keccak256(encodeAbiParameters([{ type: "string" }, { type: "uint64" }], ["clause-a", 1n]));
const CLAUSE_B_ID = keccak256(stringToHex("clause-b"));

function makeAttestation(overrides: Partial<AttestationEvent> = {}): AttestationEvent {
    return {
        orderHash: word(1),
        processId: word(100),
        attester: addr(1),
        clauseId: CLAUSE_A_ID,
        stage: 0,
        contentRef: word(0),
        blockNumber: 10,
        transactionHash: null,
        ...overrides,
    };
}

// ── Attestation event filtering ─────────────────────────────────────────────

describe("event filtering", () => {
    const events: AttestationEvent[] = [
        makeAttestation({ processId: word(100), clauseId: CLAUSE_A_ID, stage: 0 }),
        makeAttestation({ processId: word(100), clauseId: CLAUSE_B_ID, stage: 1 }),
        makeAttestation({ processId: word(200), clauseId: CLAUSE_A_ID, stage: 1 }),
        makeAttestation({ processId: word(100), clauseId: CLAUSE_A_ID, stage: 1, orderHash: word(5) }),
    ];

    // Each filter returns the very events that match, in their order: the
    // expected lists name the events by index, so a filter that rewrote,
    // reordered or swapped an event fails, not only one that miscounts.
    it("filterByClause returns the events of that clause", () => {
        expect(filterByClause(events, CLAUSE_A_ID)).toEqual([events[0], events[2], events[3]]);
        expect(filterByClause(events, CLAUSE_B_ID)).toEqual([events[1]]);
    });

    it("filterByProcess returns the events of that process", () => {
        expect(filterByProcess(events, word(100))).toEqual([events[0], events[1], events[3]]);
        expect(filterByProcess(events, word(200))).toEqual([events[2]]);
    });

    it("filterByOrder returns the events of that order", () => {
        expect(filterByOrder(events, word(5))).toEqual([events[3]]);
        expect(filterByOrder(events, word(1))).toEqual([events[0], events[1], events[2]]);
    });

    it("filterByStage returns the events of that stage", () => {
        expect(filterByStage(events, 0)).toEqual([events[0]]);
        expect(filterByStage(events, 1)).toEqual([events[1], events[2], events[3]]);
    });
});
