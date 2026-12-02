import { describe, it, expect } from "vitest";
import {
    filterByClause,
    filterByProcess,
    filterByOrder,
    filterByStage,
} from "../src/derive/attestation.js";
import type { Hex, Address, AttestationEvent } from "../src/types.js";
import { keccak256, stringToHex, encodeAbiParameters } from "viem";

// ── Helpers ─────────────────────────────────────────────────────────────────

const addr = (n: number): Address =>
    `0x${n.toString(16).padStart(40, "0")}` as Address;
const hex32 = (n: number): Hex =>
    `0x${n.toString(16).padStart(64, "0")}` as Hex;

// Two arbitrary clause IDs — the filters are clause-agnostic.
const CLAUSE_A_ID = keccak256(encodeAbiParameters([{ type: "string" }, { type: "uint64" }], ["clause-a", 1n]));
const CLAUSE_B_ID = keccak256(stringToHex("clause-b"));

function makeAttestation(overrides: Partial<AttestationEvent> = {}): AttestationEvent {
    return {
        orderHash: hex32(1),
        processId: hex32(100),
        attester: addr(1),
        clauseId: CLAUSE_A_ID,
        stage: 0,
        contentRef: hex32(0),
        blockNumber: 10,
        transactionHash: null,
        ...overrides,
    };
}

// ── Attestation event filtering ─────────────────────────────────────────────

describe("event filtering", () => {
    const events: AttestationEvent[] = [
        makeAttestation({ processId: hex32(100), clauseId: CLAUSE_A_ID, stage: 0 }),
        makeAttestation({ processId: hex32(100), clauseId: CLAUSE_B_ID, stage: 1 }),
        makeAttestation({ processId: hex32(200), clauseId: CLAUSE_A_ID, stage: 1 }),
        makeAttestation({ processId: hex32(100), clauseId: CLAUSE_A_ID, stage: 1, orderHash: hex32(5) }),
    ];

    // Each filter returns the very events that match, in their order: the
    // expected lists name the events by index, so a filter that rewrote,
    // reordered or swapped an event fails, not only one that miscounts.
    it("filterByClause returns the events of that clause", () => {
        expect(filterByClause(events, CLAUSE_A_ID)).toEqual([events[0], events[2], events[3]]);
        expect(filterByClause(events, CLAUSE_B_ID)).toEqual([events[1]]);
    });

    it("filterByProcess returns the events of that process", () => {
        expect(filterByProcess(events, hex32(100))).toEqual([events[0], events[1], events[3]]);
        expect(filterByProcess(events, hex32(200))).toEqual([events[2]]);
    });

    it("filterByOrder returns the events of that order", () => {
        expect(filterByOrder(events, hex32(5))).toEqual([events[3]]);
        expect(filterByOrder(events, hex32(1))).toEqual([events[0], events[1], events[2]]);
    });

    it("filterByStage returns the events of that stage", () => {
        expect(filterByStage(events, 0)).toEqual([events[0]]);
        expect(filterByStage(events, 1)).toEqual([events[1], events[2], events[3]]);
    });
});
