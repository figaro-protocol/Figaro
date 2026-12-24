/**
 * Rules that were written in two places with two answers, each held here to its
 * one: an override for a clause the design lacks, which id opens a process, a
 * process design's key in any letter case, an order of a resolved process, and
 * the order of one block's commits.
 */
import { describe, expect, it } from "vitest";
import { agreementFromClauses, isNewProcessId, ZERO_PROCESS_ID } from "../src/index.js";
import { DiscoveryGraph } from "../src/discovery.js";
import { Topology, type CoreEvents } from "../src/state.js";
import type { Hex, OrderCommittedEvent } from "../src/types.js";
import { word } from "./hex.js";
import { BUYER, SELLER } from "./parties.js";


describe("one rule, one answer", () => {
    it("keeps an override for a clause the bag does not hold", () => {
        const { clauses } = agreementFromClauses({ [word(1)]: { a: 1 } }, BUYER, SELLER, { [word(1)]: { b: 2 }, [word(2)]: { c: 3 } });
        expect(clauses).toEqual([{ clause: word(1), data: { a: 1, b: 2 } }, { clause: word(2), data: { c: 3 } }]);
    });

    it("reads only the 32-byte zero as the id that opens a process", () => {
        expect(isNewProcessId(ZERO_PROCESS_ID)).toBe(true);
        expect(isNewProcessId("0x0")).toBe(false);
        expect(isNewProcessId(word(1))).toBe(false);
        // An id written with `0X` is the zero id still, as the process id's own derivation reads it.
        expect(isNewProcessId(`0X${"0".repeat(64)}`)).toBe(true);
        // A missing id opens nothing.
        expect(isNewProcessId(undefined)).toBe(false);
        expect(isNewProcessId(null)).toBe(false);
    });

    it("finds and withdraws a process design whatever the letter case of its key", () => {
        const upper = `0x${"AB".repeat(32)}` as Hex;
        const lower = upper.toLowerCase() as Hex;
        const at = { blockNumber: 1, logIndex: 0, transactionHash: null };
        const none = { clauseRegistered: [], clauseWithdrawn: [], memberRegistered: [], memberWithdrawn: [], agreementRegistered: [], agreementWithdrawn: [] };
        const graph = new DiscoveryGraph();
        graph.applyEvents({ ...none, assemblyWithdrawn: [], assemblyRegistered: [{ processDesignHash: upper, registeredBy: SELLER, contentURI: "ipfs://x", ...at }] });
        expect(graph.getAssembly(lower)?.contentURI).toBe("ipfs://x");
        graph.applyEvents({ ...none, assemblyRegistered: [], assemblyWithdrawn: [{ processDesignHash: lower, registeredBy: SELLER, ...at }] });
        expect(graph.getAssemblies()).toEqual([]);
    });

    const committed = (n: number, logIndex: number): OrderCommittedEvent => ({
        orderHash: word(n), processId: word(9), buyer: BUYER, seller: SELLER, token: SELLER, payment: 1n, runningTotal: BigInt(n),
        checkoutHash: word(0), salt: 0n, commitDeadline: 0n, blockNumber: 5, logIndex, transactionHash: null,
    });
    const events = (e: Partial<CoreEvents>): CoreEvents => ({ orderCommitted: [], orderResolved: [], processResolved: [], ...e });

    it("replays one block's commits by their place in it", () => {
        const topology = new Topology();
        topology.applyEvents(events({ orderCommitted: [committed(2, 7), committed(1, 3)] }));
        expect([...topology.getProcess(word(9))!.orders.keys()]).toEqual([word(1), word(2)]);
    });

    it("marks every order of a resolved process, one read later included", () => {
        const topology = new Topology();
        topology.applyEvents(events({ orderCommitted: [committed(1, 3)], processResolved: [{ processId: word(9), buyer: BUYER, orderCount: 2n, blockNumber: 6 }] }));
        topology.applyEvents(events({ orderCommitted: [committed(2, 4)] }));
        expect([...topology.getProcess(word(9))!.orders.values()].map((o) => o.processResolved)).toEqual([true, true]);
    });
});
