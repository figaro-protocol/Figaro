import { describe, it, expect } from "vitest";
import { proposeActions, proposeInitiations, filterActions } from "../src/agent/proposer.js";
import type { Process, Order, RegisteredProcessDesign } from "../src/types.js";
import { OrderState } from "../src/types.js";
import { narrow } from "./narrow.js";
import type { Hex, Address } from "../src/types.js";

const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
const SELLER2 = "0xdddddddddddddddddddddddddddddddddddddddd" as Address;
const TOKEN = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const PID = "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex;
const OH1 = "0x0000000000000000000000000000000000000000000000000000000000000010" as Hex;
const OH2 = "0x0000000000000000000000000000000000000000000000000000000000000020" as Hex;

function mkOrder(overrides: Partial<Order> = {}): Order {
    return {
        orderHash: OH1,
        processId: PID,
        buyer: BUYER,
        seller: SELLER,
        token: TOKEN,
        payment: 100n,
        runningTotal: 100n,
        checkoutHash: "0x" as Hex,
        salt: 1n,
        commitDeadline: 999999999n,
        state: OrderState.Active,
        blockNumber: 1,
        ...overrides,
    };
}

function mkProcess(overrides: Partial<Process> = {}): Process {
    const orders = new Map<Hex, Order>();
    orders.set(OH1, mkOrder());
    return {
        processId: PID,
        rootBuyer: BUYER,
        token: TOKEN,
        runningTotal: 100n,
        orders,
        resolved: false,
        ...overrides,
    };
}

describe("proposeActions", () => {
    it("proposes resolve + attest for buyer with active orders — and NO runtime compose verb", () => {
        const process = mkProcess();
        const actions = proposeActions(process, BUYER);

        // Composition is the designer's act: the buyer resolves and attests,
        // never extends a live process ad hoc (a commit-sub-order arm would
        // be an authority violation).
        expect(actions.length).toBe(2);
        expect(actions[0].type).toBe("resolve-process");
        expect(actions[1].type).toBe("attest-as-buyer");
    });

    it("resolve action includes correct resolution math", () => {
        const process = mkProcess();
        const actions = proposeActions(process, BUYER);
        expect(actions[0].type).toBe("resolve-process");
        const resolve = narrow(actions[0], "type", "resolve-process");
        // Commitments are reconstructed from the active orders (the executor
        // restores each root's signed processId at submission).
        expect(resolve.commitments).toHaveLength(1);
        expect(resolve.commitments[0].seller).toBe(SELLER);
        expect(resolve.commitments[0].payment).toBe(100n);
        expect(resolve.commitments[0].runningTotal).toBe(100n);
        expect(resolve.settlements).toHaveLength(1);
        // payment=100, sellerBond=2*100=200, buyerBond=2*100=200
        // sellerPayout = 100+200 = 300, buyerPayout = 200-100 = 100
        expect(resolve.settlements[0].resolution.sellerPayout).toBe(300n);
        expect(resolve.settlements[0].resolution.buyerPayout).toBe(100n);
        expect(resolve.totalSellerPayout).toBe(300n);
        expect(resolve.totalBuyerPayout).toBe(100n);
    });

    it("proposes attest-as-seller for seller", () => {
        const process = mkProcess();
        const actions = proposeActions(process, SELLER);

        expect(actions.length).toBe(1);
        expect(actions[0].type).toBe("attest-as-seller");
        expect(narrow(actions[0], "type", "attest-as-seller").orderHashes).toEqual([OH1]);
    });

    it("proposes nothing for unrelated address", () => {
        const process = mkProcess();
        const actions = proposeActions(process, "0x1111111111111111111111111111111111111111" as Address);
        expect(actions.length).toBe(0);
    });

    it("proposes nothing for resolved process", () => {
        const process = mkProcess({ resolved: true });
        // Mark order as resolved too
        process.orders.get(OH1)!.state = OrderState.Resolved;
        const actions = proposeActions(process, BUYER);
        expect(actions.length).toBe(0);
    });

    it("handles multiple active orders in resolve", () => {
        const process = mkProcess();
        process.orders.set(OH2, mkOrder({
            orderHash: OH2,
            seller: SELLER2,
            payment: 50n,
            runningTotal: 150n,
            blockNumber: 2,
        }));
        process.runningTotal = 150n;

        const actions = proposeActions(process, BUYER);
        const found = actions.find((a) => a.type === "resolve-process");
        expect(found).toBeDefined();
        const resolve = narrow(found!, "type", "resolve-process");
        expect(resolve.commitments).toHaveLength(2);
        // Worked by hand from the Core's closing: a seller gets twice its
        // running total plus its payment, the buyer gets its payment back
        // from its bond of twice the payment. Order 1: 2×100+100 and 100;
        // order 2: 2×150+50 and 50.
        expect(resolve.settlements.map((s) => [s.orderHash, s.seller, s.resolution.sellerPayout, s.resolution.buyerPayout]))
            .toEqual([[OH1, SELLER, 300n, 100n], [OH2, SELLER2, 350n, 50n]]);
        expect([resolve.totalSellerPayout, resolve.totalBuyerPayout]).toEqual([650n, 150n]);
    });

});

describe("proposeInitiations", () => {
    const COMP = "0x00000000000000000000000000000000000000000000000000000000000000ab" as Hex;
    const REGISTERED_BY = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Address;

    it("proposes one initiate-process per discovered assembly, buyer = me", () => {
        const assemblies: RegisteredProcessDesign[] = [
            { processDesignHash: COMP, registeredBy: REGISTERED_BY, contentURI: "ipfs://asm" },
        ];
        const inits = proposeInitiations(assemblies, BUYER);
        expect(inits).toHaveLength(1);
        expect(inits[0].type).toBe("initiate-process");
        expect(inits[0].buyer).toBe(BUYER);
        expect(inits[0].processDesignHash).toBe(COMP);
        expect(inits[0].contentURI).toBe("ipfs://asm");
        // No process exists yet — FigaroCore derives the id at root commit.
        expect(inits[0].processId).toBe(`0x${"0".repeat(64)}`);
    });

    it("proposes nothing when no assemblies are discovered", () => {
        expect(proposeInitiations([], BUYER)).toEqual([]);
    });
});

describe("filterActions", () => {
    it("filters by type", () => {
        const process = mkProcess();
        const actions = proposeActions(process, BUYER);

        const resolves = filterActions(actions, "resolve-process");
        expect(resolves).toHaveLength(1);
        expect(resolves[0].type).toBe("resolve-process");

        const attests = filterActions(actions, "attest-as-buyer");
        expect(attests).toHaveLength(1);
    });
});

describe("the proposer — the edges of each check", () => {
    /** A process not yet marked resolved whose second order's own resolution
     *  was read: one order active, one resolved. */
    const mixed = (overrides: Partial<Process> = {}) => {
        const orders = new Map<Hex, Order>();
        orders.set(OH1, mkOrder());
        orders.set(OH2, mkOrder({ orderHash: OH2, seller: SELLER2, payment: 50n, runningTotal: 150n, state: OrderState.Resolved }));
        return mkProcess({ orders, ...overrides });
    };
    const allResolved = () => {
        const orders = new Map<Hex, Order>();
        orders.set(OH1, mkOrder({ state: OrderState.Resolved }));
        return mkProcess({ orders });
    };

    it("counts the active orders alone, and says in words what the resolve pays", () => {
        const [resolve, attest] = proposeActions(mixed(), BUYER);
        expect(narrow(resolve!, "type", "resolve-process").commitments.map((c) => c.seller)).toEqual([SELLER]);
        expect(resolve!.description).toBe("Resolve process with 1 active order(s). You receive 100 back; sellers receive 300 total.");
        expect(narrow(attest!, "type", "attest-as-buyer").orderHashes).toEqual([OH1]);
    });

    it("names the relay for a process on the batch path, and for no other", () => {
        const suffix = " The process is on the batch path: the resolve goes through a relay.";
        const plain = "Resolve process with 1 active order(s). You receive 100 back; sellers receive 300 total.";
        expect(proposeActions(mixed({ path: "batch" }), BUYER)[0]!.description).toBe(plain + suffix);
        expect(proposeActions(mixed({ path: "direct" }), BUYER)[0]!.description).toBe(plain);
    });

    it("proposes nothing to a buyer or a seller whose orders are all resolved, in a process not yet marked resolved", () => {
        expect(proposeActions(allResolved(), BUYER)).toEqual([]);
        expect(proposeActions(allResolved(), SELLER)).toEqual([]);
        expect(proposeActions(mixed(), SELLER2)).toEqual([]);
    });

    it("says in words what an initiation is", () => {
        const hash = `0x${"ab".repeat(32)}` as Hex;
        const [action] = proposeInitiations([{ processDesignHash: hash, contentURI: "ipfs://x", registeredBy: SELLER } as RegisteredProcessDesign], BUYER);
        expect(action!.description).toBe(`Initiate a new process from assembly ${hash}. You would be the root buyer; sellers co-sign from the assembly's roles.`);
    });
});
