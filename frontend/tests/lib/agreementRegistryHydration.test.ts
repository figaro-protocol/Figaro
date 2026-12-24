/**
 * agreementRegistryHydration.test.ts — the registered agreement read at the
 * edge, and the designer's binding of one to an agreement.
 *
 * `fetchRegisteredAgreement` reads the list of keys (agreement kind) binding BY KEY, the
 * pinned document at its `contentURI`, and verifies the document against the
 * key: no binding, a document that is not JSON, or one whose clauses key
 * elsewhere is ABSENCE (null), and `hydrateAnchoredAssembly` then offers no
 * assembly — never a fallback to another copy. A gateway that did not answer
 * with the document is a read that failed: the read rejects, keeps nothing,
 * and `hydrateAnchoredAssembly` rejects with it.
 *
 * The designer binds a registered agreement to an agreement as is
 * (`registeredByOrderId`), and composes a new one for another: the build
 * keeps the bound key, registers only the new one, and refuses an agreement
 * that does both with the SDK's own message.
 */
import { ZERO_ADDRESS } from "@/lib/shared/evm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AGREEMENT_KIND, agreementHashOf, canonicalize, type RegisteredAgreement, type Hex } from "@figaro-protocol/sdk";

const reads = vi.hoisted(() => ({
    bindings: new Map<string, readonly [string, bigint, boolean, string]>(),
    documents: new Map<string, string | null>(),
    /** AGREEMENT_KIND, keccak256("figaro:agreement"); held to the SDK's export below. */
    agreementKind: "0xc316111140126ef4372b3f81e5d0bcf437f6a46be59dee11adcd6c7602a0d2ba",
}));

vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/contracts")>();
    return { ...actual, REGISTRY_CONTRACTS: { ...actual.REGISTRY_CONTRACTS, keyRegistry: "0x00000000000000000000000000000000000a9e01" }, getKeyRegistry: () => "0x00000000000000000000000000000000000a9e01" };
});
vi.mock("@/lib/shared/publicClient", () => ({
    publicClient: {
        // Every key here is listed under the agreement kind; any other kind reads unbound.
        readContract: async ({ args }: { args: [string, string] }) =>
            (args[0] === reads.agreementKind ? reads.bindings.get(args[1].toLowerCase()) : undefined) ?? [ZERO_ADDRESS, 0n, false, ""],
    },
}));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        DEFAULT_IPFS_SERVICE: { ...actual.DEFAULT_IPFS_SERVICE, resolveFetchUrl: (uri: string) => uri },
        fetchCappedContent: async (url: string) => {
            const body = reads.documents.get(url);
            if (body === null || body === undefined) throw new Error("unreachable");
            return { ok: true, status: 200, statusText: "OK", text: async () => body };
        },
    };
});

import { fetchRegisteredAgreement, getRegisteredAgreement, getRegisteredAgreementLoadError, hydrateAnchoredAssembly } from "@/lib/registries/useAgreementRegistry";
import { projectSnapshotForReview } from "@/lib/designer/draftToAssembly";
import { createSyntheticRootOrder, createSyntheticSubOrder, startSyntheticSession } from "@/lib/designer/syntheticProcess";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";
import { keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import { narrow } from "../../../test/fixtures/narrow";

const REGISTRANT = "0x0000000000000000000000000000000000005e11";

/** Register `doc` under its key at `uri` — the binding a registry read returns. */
function register(doc: RegisteredAgreement, uri: string, body: string | null = canonicalize(doc)): Hex {
    const key = agreementHashOf(doc);
    reads.bindings.set(key.toLowerCase(), [REGISTRANT, 7n, false, uri]);
    reads.documents.set(uri, body);
    return key;
}

beforeAll(async () => {
    await primeClauseSpecs(["figaro-commerce", "figaro-schedule", "figaro-acceptance-criteria"]);
});

it("the stubbed list answers under the SDK's agreement kind", () => {
    expect(reads.agreementKind).toBe(AGREEMENT_KIND);
});

describe("fetchRegisteredAgreement — the binding by key, the document verified against it", () => {
    beforeEach(() => {
        reads.bindings.clear();
        reads.documents.clear();
    });

    it("reads a registered agreement and keeps it for the session", async () => {
        const doc = { name: "Counter sale · agreement-0", clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-schedule")]: {} } };
        const key = register(doc, "ipfs://registered-1");
        const read = await fetchRegisteredAgreement(key);
        expect(read?.clauses).toEqual(doc.clauses);
        expect(read?.name).toBe(doc.name);
        expect(getRegisteredAgreement(key)?.clauses).toEqual(doc.clauses);
    });

    it("reads an agreement whose stake was withdrawn — bindings are never cleared", async () => {
        const doc = { clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-acceptance-criteria")]: {} } };
        const key = register(doc, "ipfs://withdrawn");
        reads.bindings.set(key.toLowerCase(), [REGISTRANT, 7n, true, "ipfs://withdrawn"]);
        expect((await fetchRegisteredAgreement(key))?.clauses).toEqual(doc.clauses);
    });

    it("is absent when no binding exists", async () => {
        expect(await fetchRegisteredAgreement(`0x${"5a".repeat(32)}`)).toBeNull();
    });

    it("rejects when no gateway answered with the pinned document; is absent when the document is not JSON", async () => {
        const unreachable = register({ clauses: { [keyOf("figaro-schedule")]: { a: 1 } } }, "ipfs://gone", null);
        await expect(fetchRegisteredAgreement(unreachable)).rejects.toThrow();
        const garbled = register({ clauses: { [keyOf("figaro-schedule")]: { a: 2 } } }, "ipfs://garbled", "not json");
        expect(await fetchRegisteredAgreement(garbled)).toBeNull();
    });

    it("is absent when the document's clauses key elsewhere — the name rides outside the key, the clauses do not — and that absence is PERMANENT: recorded, never re-read", async () => {
        const doc = { clauses: { [keyOf("figaro-schedule")]: { a: 3 } } };
        const other = { clauses: { [keyOf("figaro-schedule")]: { a: 4 } } };
        const key = register(doc, "ipfs://swapped", canonicalize(other));
        expect(await fetchRegisteredAgreement(key)).toBeNull();
        expect(getRegisteredAgreementLoadError(key)).toMatch(/not the agreement the key/);
        // The binding now points at a document that WOULD verify: a retired
        // registration's bytes never change, so the failure is not re-read.
        reads.documents.set("ipfs://swapped", canonicalize(doc));
        expect(await fetchRegisteredAgreement(key)).toBeNull();
        expect(getRegisteredAgreement(key)).toBeUndefined();
    });

    it("a gateway miss is NOT permanent: nothing is recorded and the next read lands", async () => {
        const doc = { clauses: { [keyOf("figaro-schedule")]: { a: 5 } } };
        const key = register(doc, "ipfs://late", null);
        await expect(fetchRegisteredAgreement(key)).rejects.toThrow();
        expect(getRegisteredAgreementLoadError(key)).toBeUndefined();
        reads.documents.set("ipfs://late", canonicalize(doc));
        expect((await fetchRegisteredAgreement(key))?.clauses).toEqual(doc.clauses);
    });

    it("hydrates an assembly only when every agreement's agreement reads", async () => {
        const present = { clauses: { [keyOf("figaro-commerce")]: {} } };
        const presentKey = register(present, "ipfs://present");
        const absentKey = agreementHashOf({ clauses: { [keyOf("figaro-commerce")]: { never: true } } });
        const entries = [
            { id: "agreement-0", agreementHash: presentKey, clauses: {} },
            { id: "agreement-1", agreementHash: absentKey, clauses: {} },
        ];
        expect(await hydrateAnchoredAssembly({ agreements: entries })).toBeNull();
        const whole = await hydrateAnchoredAssembly({ agreements: [entries[0]] });
        expect(whole?.agreements[presentKey.toLowerCase() as Hex]?.clauses).toEqual(present.clauses);
    });

    it("rejects the hydration when a gateway did not answer with one agreement's document, never null", async () => {
        const present = { clauses: { [keyOf("figaro-commerce")]: { here: true } } };
        const presentKey = register(present, "ipfs://present-2");
        const unanswered = register({ clauses: { [keyOf("figaro-commerce")]: { late: true } } }, "ipfs://unanswered", null);
        await expect(hydrateAnchoredAssembly({
            agreements: [
                { id: "agreement-0", agreementHash: presentKey, clauses: {} },
                { id: "agreement-1", agreementHash: unanswered, clauses: {} },
            ],
        })).rejects.toThrow();
    });
});

describe("the designer binds a registered agreement to one agreement and composes another", () => {
    function snapshot(composition: Pick<DesignSnapshot, "clausesByOrderId" | "registeredByOrderId">): DesignSnapshot & { rootId: string; subId: string } {
        const session = startSyntheticSession();
        const root = createSyntheticRootOrder(session);
        const sub = createSyntheticSubOrder(session, root.order);
        return {
            slug: "bind-and-compose",
            name: "Bind and compose",
            processId: session.processId,
            nextOrderIndex: session.nextOrderIndex,
            nextSellerIndex: session.nextSellerIndex,
            orders: [root.order, sub.order],
            createdAt: 1,
            updatedAt: 1,
            rootId: root.order.orderHash,
            subId: sub.order.orderHash,
            ...composition,
        };
    }

    it("keeps the bound key, registers only the new agreement, and states both on the review", async () => {
        // A registered agreement carrying the commerce clause and one more.
        const registered = { name: "Scheduled work", clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-schedule")]: {} } };
        const boundKey = register(registered, "ipfs://scheduled-work");
        await fetchRegisteredAgreement(boundKey);
        const base = snapshot({});
        const snap = {
            ...base,
            registeredByOrderId: { [base.rootId]: boundKey },
            clausesByOrderId: { [base.subId]: { [keyOf("figaro-acceptance-criteria")]: {} } },
        };
        const review = projectSnapshotForReview(snap);
        if (!review.ok) throw new Error(review.error);
        expect(review.entries.map((s) => [s.agreementHash === boundKey, s.bound])).toEqual([[true, true], [false, false]]);
        const newKeys = Object.keys(review.newAgreements);
        expect(newKeys).toHaveLength(1);
        expect(newKeys[0]).not.toBe(boundKey);
        // The new agreement carries exactly the designer's composition.
        expect(Object.keys(review.newAgreements[newKeys[0] as Hex].clauses))
            .toEqual([keyOf("figaro-acceptance-criteria")]);
        // The bound agreement's entry carries no fill, and its own topology: the root's empty list.
        expect(review.assembly.agreements[0]).toMatchObject({ clauses: {}, follows: [] });
    });

    it("refuses an agreement that binds and composes — the SDK's message reaches the review", async () => {
        const registered = { clauses: { [keyOf("figaro-commerce")]: {} } };
        const boundKey = register(registered, "ipfs://plain");
        await fetchRegisteredAgreement(boundKey);
        const base = snapshot({});
        const review = projectSnapshotForReview({
            ...base,
            registeredByOrderId: { [base.rootId]: boundKey },
            clausesByOrderId: { [base.rootId]: { [keyOf("figaro-schedule")]: {} } },
        });
        expect(review.ok).toBe(false);
        expect(narrow(review, "ok", false).error).toMatch(/binds a registered agreement and also composes clauses/);
    });

    it("binds a registered agreement that names no topology: the entry carries the canvas edges", async () => {
        const plain = { name: "No topology", clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-schedule")]: {} } };
        const boundKey = register(plain, "ipfs://no-topology");
        await fetchRegisteredAgreement(boundKey);
        const base = snapshot({});
        const review = projectSnapshotForReview({
            ...base,
            registeredByOrderId: { [base.rootId]: boundKey },
            clausesByOrderId: { [base.subId]: { [keyOf("figaro-commerce")]: {} } },
        });
        if (!review.ok) throw new Error(review.error);
        expect(review.assembly.agreements[0]).toMatchObject({ agreementHash: boundKey, clauses: {}, follows: [] });
        expect(review.assembly.agreements[1].follows).toEqual(["agreement-0"]);
    });

    it("refuses a binding this tab has not read — the build never binds an agreement it cannot read", () => {
        const base = snapshot({});
        const review = projectSnapshotForReview({ ...base, registeredByOrderId: { [base.rootId]: `0x${"6c".repeat(32)}` } });
        expect(review.ok).toBe(false);
        expect(narrow(review, "ok", false).error).toMatch(/has not been read/);
    });
});
