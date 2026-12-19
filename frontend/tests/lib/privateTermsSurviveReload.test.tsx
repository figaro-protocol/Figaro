/**
 * A party's own private committed terms survive a reload of the page.
 *
 * The buyer signs an order whose agreement carries a private clause, through
 * the real `useOrderCommitmentFlow().signCommitment`, and the agreement is
 * pinned through the real `publishAgreement`, which withholds the private
 * clause from the pin. Then the page reloads: every module is loaded afresh
 * (so every in-memory cache is empty), session storage is cleared and the
 * shared agreement store on `window` is dropped; local storage stays, as a
 * browser keeps it. The agreement comes back through the real
 * `fetchAgreement`, from the pin, and the evidence file is built for the
 * buyer's wallet. It holds the private values and the blinding value, read
 * from the buyer's own store in this browser. Built for another wallet, or
 * for a file pinned in public, it still names the clause withheld.
 *
 * Stood in for: the wallet prompt (a fixed signature), the confirm, the
 * contracts' addresses, and the network (the pin service and the gateway,
 * served from one map).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { ZERO_PROCESS_ID, computeCheckoutHash, type Commitment, type Hex } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { pinSpec } from "./primeClauseSpecs";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

const BUYER = ANVIL_ACCOUNTS[5] as Hex;
const SELLER = "0x00000000000000000000000000000000000000a1" as Hex;
const OTHER = "0x00000000000000000000000000000000000000e1";
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;
const CHAIN_ID = 31337;

const PRIVATE = pinSpec({
    clauseId: "test-reload-private",
    version: 1,
    title: "Private grade",
    description: "A private committed value of few possibilities.",
    fields: [
        { name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" },
        { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
    ],
});

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc" }, {
    useWalletClient: () => ({ data: null }),
    useSignTypedData: () => ({ signTypedDataAsync: async () => `0x${"11".repeat(65)}` }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/contracts")>()),
    CONTRACTS: { core: "0x00000000000000000000000000000000000000c0", batchVerifier: "0x00000000000000000000000000000000000000b7" },
    getBatchVerifier: () => "0x00000000000000000000000000000000000000b7",
}));
vi.mock("@/lib/checkout/orderPreview", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPreview")>()),
    requestSignConfirmation: async () => true,
}));
vi.mock("@/lib/core/useFigaroActions", () => ({ useFigaroActions: () => ({ commit: vi.fn() }) }));
vi.mock("@/lib/composability/useSwapAndCommitActions", () => ({ useSwapAndCommitActions: () => ({ swapAndCommit: vi.fn() }) }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({}) }));

/** The public network: what a pin service keeps and a gateway serves. */
const pinned = new Map<string, unknown>();
const transport = {
    pinJSON: async (data: unknown) => {
        const cid = `cid${pinned.size}`;
        pinned.set(cid, JSON.parse(JSON.stringify(data)));
        return cid;
    },
    buildURI: (cid: string) => `ipfs://${cid}`,
    resolveFetchUrl: (uri: string) => `https://gateway.test/ipfs/${uri.slice("ipfs://".length)}`,
};

async function loadSpec(): Promise<void> {
    const { loadClauseSpec, setClauseSpecFetcher } = await import("@/lib/shared/clauseSpecSource");
    setClauseSpecFetcher(async () => PRIVATE.bytes);
    await loadClauseSpec(PRIVATE.clauseKey, "mem://reload-private");
}

/** What a reload clears: every module (and so every in-memory cache), the
 *  tab's session storage and the agreement store kept on `window`. Local
 *  storage stays. */
async function reload(): Promise<void> {
    vi.resetModules();
    window.sessionStorage.clear();
    delete (window as unknown as { __FIGARO_AGREEMENT_STORES__?: unknown }).__FIGARO_AGREEMENT_STORES__;
    await loadSpec();
}

let checkoutHash: Hex;
let signedGrade: unknown;
let signedBlinding: unknown;

beforeAll(async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.stubGlobal("fetch", async (url: string) => {
        const cid = String(url).split("/ipfs/")[1];
        return pinned.has(cid) ? new Response(JSON.stringify(pinned.get(cid)), { status: 200 }) : new Response("", { status: 404 });
    });
    await loadSpec();
    const { specSource } = await import("@/lib/shared/clauseSpecSource");
    const { withClauseBlinding, buildOrderAgreement } = await import("@figaro-protocol/sdk");
    const data = withClauseBlinding(specSource(), PRIVATE.clauseKey, { grade: "b" });
    const { agreement } = buildOrderAgreement(BUYER, SELLER, { [PRIVATE.clauseKey]: data }, specSource());
    checkoutHash = computeCheckoutHash(agreement);
    signedGrade = data.grade;
    signedBlinding = data.blinding;
    const commitment: Commitment = {
        processId: ZERO_PROCESS_ID as Hex, buyer: BUYER, seller: SELLER, token: CURRENCY,
        payment: 100n, runningTotal: 100n, checkoutHash, salt: 9n, commitDeadline: 9_999_999_999n,
    };

    const { useOrderCommitmentFlow } = await import("@/lib/checkout/orderCommitmentFlow");
    const { rememberSignedUnsent } = await import("@/lib/checkout/signedUnsentOrders");
    const { publishAgreement } = await import("@/lib/data/agreementPublish");
    const { result } = renderHook(() => useOrderCommitmentFlow());
    let payload: CommitmentPayload | undefined;
    await act(async () => { payload = await result.current.signCommitment({ commitment, agreement } as never); });
    // What the checkout does with a signed payload before it is sent: kept
    // for the tab, and its agreement pinned in public form.
    rememberSignedUnsent({ address: BUYER, chainId: CHAIN_ID, payload: payload! });
    await publishAgreement(payload!.agreement, { evidenceTransport: transport, holder: { address: BUYER, chainId: CHAIN_ID } });
    expect(JSON.stringify([...pinned.values()])).not.toContain(String(signedBlinding).slice(2));
});

afterAll(() => { vi.unstubAllGlobals(); });

async function evidenceFor(holder: { address: string; chainId: number } | null, forPublicPin = false) {
    await reload();
    const { fetchAgreement } = await import("@/lib/core/agreementFetch");
    const { buildAuditBundleData } = await import("@/lib/data/audit/auditBundlePdf");
    const { OrderState } = await import("@/lib/core/store");
    // The agreement is read at the address the buyer witnessed, whoever the
    // evidence file is then built for.
    const read = await fetchAgreement(checkoutHash, undefined, { evidenceTransport: transport, holder: { address: BUYER, chainId: CHAIN_ID } });
    expect(read.status).toBe("present");
    const agreement = (read as { value: import("@figaro-protocol/sdk").Agreement }).value;
    // The agreement read back from the pin carries the private clause withheld.
    expect(agreement.clauses[0].dataHash).toBeDefined();
    const order = {
        orderHash: `0x${"0a".repeat(32)}`, processId: `0x${"0f".repeat(32)}`, buyer: BUYER, seller: SELLER, token: CURRENCY,
        checkoutHash, payment: 100n, runningTotal: 100n, state: OrderState.Active,
        sellerBond: 0n, buyerBond: 0n, salt: 9n, commitDeadline: 9_999_999_999n,
    } as unknown as import("@/lib/core/store").Order;
    const data = await buildAuditBundleData(order.processId, [order], CHAIN_ID, new Map([[checkoutHash, agreement]]), { holder, forPublicPin });
    return data.perOrderBundles[0].clauseData;
}

describe("a party's own private committed terms after a reload", () => {
    it("the buyer's evidence file holds the private values and the blinding value", async () => {
        const clauseData = await evidenceFor({ address: BUYER, chainId: CHAIN_ID });
        expect(clauseData.clauses[0].withheld).toBe(false);
        expect(JSON.stringify(clauseData.clauses[0])).toContain(String(signedGrade));
        expect(clauseData.blindingValues).toEqual([{ clauseKey: PRIVATE.clauseKey, field: "blinding", value: signedBlinding }]);
        expect(clauseData.missing.some((m) => m.part.startsWith("Content of private clause"))).toBe(false);
    });

    it("another wallet's evidence file still names the clause withheld", async () => {
        const clauseData = await evidenceFor({ address: OTHER, chainId: CHAIN_ID });
        expect(clauseData.clauses[0].withheld).toBe(true);
        expect(clauseData.blindingValues).toEqual([]);
        expect(clauseData.missing.some((m) => m.part === `Content of private clause ${PRIVATE.clauseKey}`)).toBe(true);
    });

    it("a file pinned in public still names the clause withheld, even for the buyer", async () => {
        const clauseData = await evidenceFor({ address: BUYER, chainId: CHAIN_ID }, true);
        expect(clauseData.clauses[0].withheld).toBe(true);
        expect(clauseData.blindingValues).toEqual([]);
    });

    it("a kept entry whose values were changed does not hash to the pinned data hash, so the clause stays withheld", async () => {
        const saved = { ...window.localStorage };
        const key = Object.keys(saved).find((k) => k.includes(":committed:"))!;
        const stored = JSON.parse(saved[key]) as { clauseEntry: { data: Record<string, unknown> } };
        stored.clauseEntry.data.grade = stored.clauseEntry.data.grade === "a" ? "c" : "a";
        window.localStorage.setItem(key, JSON.stringify(stored));
        try {
            const clauseData = await evidenceFor({ address: BUYER, chainId: CHAIN_ID });
            expect(clauseData.clauses[0].withheld).toBe(true);
            expect(clauseData.blindingValues).toEqual([]);
        } finally {
            window.localStorage.setItem(key, saved[key]);
        }
    });

    it("the holder's export carries its private terms, and its import into a browser that keeps none brings them back", async () => {
        await reload();
        const holder = { address: BUYER, chainId: CHAIN_ID };
        const w = await import("@/lib/core/witnessContent");
        expect(w.countHeldWitnessContent(holder)).toBe(1);
        const file = w.exportKeptWitnessContent(holder)!;
        expect(file).toContain(String(signedBlinding));
        const saved = { ...window.localStorage };
        // The browser the file is imported into keeps no private content.
        for (const k of Object.keys(saved)) if (k.startsWith(w.KEPT_WITNESS_STORAGE_KEY)) window.localStorage.removeItem(k);
        expect(w.countHeldWitnessContent(holder)).toBe(0);
        try {
            expect(w.importKeptWitnessContent(holder, file)).toEqual({ kept: 1, dropped: 0, refusal: null });
            const clauseData = await evidenceFor(holder);
            expect(clauseData.blindingValues).toEqual([{ clauseKey: PRIVATE.clauseKey, field: "blinding", value: signedBlinding }]);
        } finally {
            window.localStorage.clear();
            for (const [k, v] of Object.entries(saved)) window.localStorage.setItem(k, v);
        }
    });

    it("an agreement the pin withholds nothing from keeps nothing, and with no wallet connected private terms are refused", async () => {
        await reload();
        const w = await import("@/lib/core/witnessContent");
        const { withholdClauseContent, buildOrderAgreement, withClauseBlinding } = await import("@figaro-protocol/sdk");
        const { specSource } = await import("@/lib/shared/clauseSpecSource");
        const before = window.localStorage.length;
        const empty = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [] } as import("@figaro-protocol/sdk").Agreement;
        expect(w.keepCommittedPrivateClauses({ address: BUYER, chainId: CHAIN_ID }, empty)).toBe("public");
        const { agreement } = buildOrderAgreement(BUYER, SELLER, { [PRIVATE.clauseKey]: withClauseBlinding(specSource(), PRIVATE.clauseKey, { grade: "a" }) }, specSource());
        expect(w.keepCommittedPrivateClauses(null, agreement)).toBe("refused");
        // An agreement already withheld carries no values to keep.
        expect(w.keepCommittedPrivateClauses({ address: BUYER, chainId: CHAIN_ID }, { ...agreement, clauses: agreement.clauses.map(withholdClauseContent) })).toBe("public");
        expect(window.localStorage.length).toBe(before);
    });
});
