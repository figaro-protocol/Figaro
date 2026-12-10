/**
 * chooseReceivedOrder and chainStanding — which received order `/sign` shows:
 * the newest by arrival that opened and that the chain does not hold, chosen
 * once every newer order has finished opening and been read against the
 * chain; a failed opening is reported only when no order opened.
 */
import { describe, expect, it } from "vitest";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { chainStanding, chooseReceivedOrder, type ChainStanding, type ReceivedCandidate, type ReceivedOpening } from "@/lib/checkout/signState";

const order = (salt: bigint) => ({ commitment: { salt } }) as unknown as CommitmentPayload;
const opened = (salt: bigint): ReceivedOpening => ({ status: "opened", payload: order(salt) });
const candidate = (key: string, opening: ReceivedOpening): ReceivedCandidate => ({ key, json: key, opening });
const all = (s: ChainStanding) => () => s;

describe("chooseReceivedOrder", () => {
    it("the newest opened order is chosen, whatever an older one is doing", () => {
        const choice = chooseReceivedOrder([candidate("a", { status: "opening" }), candidate("b", opened(2n))], all("uncommitted"));
        expect(choice).toMatchObject({ kind: "chosen", key: "b", others: 0 });
    });

    it("a newer order still opening holds the choice", () => {
        expect(chooseReceivedOrder([candidate("a", opened(1n)), candidate("b", { status: "opening" })], all("uncommitted"))).toEqual({ kind: "waiting" });
    });

    it("a newer order that failed is passed over, and the older one counts no others", () => {
        const choice = chooseReceivedOrder([candidate("a", opened(1n)), candidate("b", { status: "failed" })], all("uncommitted"));
        expect(choice).toMatchObject({ kind: "chosen", key: "a", others: 0 });
    });

    it("older opened orders the chain does not hold are counted as waiting", () => {
        const choice = chooseReceivedOrder([candidate("a", opened(1n)), candidate("b", opened(2n)), candidate("c", opened(3n))], all("uncommitted"));
        expect(choice).toMatchObject({ kind: "chosen", key: "c", others: 2 });
    });

    it("a committed order is passed over and not counted", () => {
        const standing = (p: CommitmentPayload): ChainStanding => (p.commitment.salt === 2n ? "committed" : "uncommitted");
        const choice = chooseReceivedOrder([candidate("a", opened(1n)), candidate("b", opened(2n))], standing);
        expect(choice).toMatchObject({ kind: "chosen", key: "a", others: 0 });
    });

    it("an order whose chain standing is unknown holds the choice", () => {
        expect(chooseReceivedOrder([candidate("a", opened(1n))], all("unknown"))).toEqual({ kind: "waiting" });
    });

    it("only failures: failed; failures beside a committed order: nothing, and no failure", () => {
        expect(chooseReceivedOrder([candidate("a", { status: "failed" }), candidate("b", { status: "failed" })], all("uncommitted"))).toEqual({ kind: "failed" });
        expect(chooseReceivedOrder([candidate("a", opened(1n)), candidate("b", { status: "failed" })], all("committed"))).toEqual({ kind: "none" });
        expect(chooseReceivedOrder([], all("uncommitted"))).toEqual({ kind: "none" });
    });
});

describe("chainStanding", () => {
    const p = order(1n);
    it("a page that reads no chain holds every order uncommitted", () => {
        expect(chainStanding(p, { readsChain: false, known: false, isUncommitted: () => false })).toBe("uncommitted");
    });
    it("committed only once the read has answered without the order", () => {
        expect(chainStanding(p, { readsChain: true, known: true, isUncommitted: () => false })).toBe("committed");
        expect(chainStanding(p, { readsChain: true, known: false, isUncommitted: () => false })).toBe("unknown");
        expect(chainStanding(p, { readsChain: true, known: true, isUncommitted: () => true })).toBe("uncommitted");
    });
});
