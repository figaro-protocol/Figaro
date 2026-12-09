/**
 * The race panel over the real `useDispatchRace`, from the buyer's click to
 * the winner the panel names.
 *
 * Nothing between the panel and the wire is stood in: the hook draws its
 * candidates from the members' catalogs, drafts one order for each, sends
 * each draft to its candidate's agent endpoint over the SDK's offer wire, and
 * the SDK's race engine verifies each reply. Only the transport is stood in:
 * `fetch` answers as four sellers' endpoints, and the node answers the latest
 * block's time.
 *
 * Each seller's answer is the draft it was sent, signed with that seller's
 * own key. One seller, the cheapest, answers with another wallet's signature,
 * so a reply that does not recover to its candidate is told apart from one
 * that does. One seller never answers, so the race stays open for the buyer's
 * own choice.
 *
 * The members registry's read of each member's profile is stood in too: each
 * seller and the buyer publish a sealing key, the sellers publish none, or the
 * read failed. Each endpoint opens its sealed draft with its seller's key, as
 * the SDK's `answerOffer` does, and seals its answer to the buyer's published
 * key, which this browser keeps. With no seller key, or a failed read, no
 * draft leaves the page.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import {
    COMMITMENT_TYPES, agreementHashOf, buildDomain, processDesignHashOf,
    type Hex, type HydratedProcessDesign,
} from "@figaro-protocol/sdk";
import { answerOffer, deserializeCommitmentPayload, serializeCommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import type { MemberSealingKey } from "@figaro-protocol/sdk";
import { signedKeyFor } from "../support/signedSealingKey";
import { keepSealingKey } from "@/lib/core/witnessContent";
import { sealingDeployment } from "@/lib/data/handoff/sealedOrders";
import { DispatchRacePanel } from "@/components/runtime/DispatchRacePanel";
import { useDispatchRace } from "@/lib/checkout/dispatchRace";
import type { MemberCatalog } from "@/lib/registries/types";
import type { BoundAssembly } from "@/lib/registries/useMemberBoundAssemblies";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";

const CORE = "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" as const;
const CHAIN_ID = 31337;

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({}, { useWalletClient: () => ({ data: undefined }) }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({ handoffMessaging: {} }) }));
/** How the members registry answers a profile read: every member publishes
 *  its key, the sellers publish no profile (so no sealing key), or a failure. */
let profileRead: "keys" | "sellers-absent" | "failed" = "keys";
/** The sealing key each member's profile publishes, by lowercased address. */
/** Each member's published key, signed by the member's own wallet. */
const publishedKeys: Record<string, MemberSealingKey> = {};
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async (_chainId: number, member: string) => {
        if (profileRead === "failed") throw new Error("the node did not answer");
        const isBuyer = member.toLowerCase() === BUYER.toLowerCase();
        if (profileRead === "sellers-absent" && !isBuyer) return null;
        return `ipfs://${member.toLowerCase()}`;
    },
}));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/profileFetcher")>()),
    fetchMemberProfile: async (uri: string) => {
        const member = uri.slice("ipfs://".length);
        return { name: member, ...(publishedKeys[member] ? { handoffSealingKey: publishedKeys[member] } : {}) };
    },
}));
vi.mock("@/lib/shared/publicClient", () => ({
    publicClient: { getBlock: async () => ({ timestamp: 1_900_000_000n }) },
}));

const BUYER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266" as Hex;
const LEAD = "0x2222222222222222222222222222222222222222" as Hex;
const TOKEN = "0x3333333333333333333333333333333333333333" as Hex;

/** Four sellers, each with a key of its own. */
const FORGER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CHEAP = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const DEAR = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const SILENT = privateKeyToAccount("0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a");

/** Each member's sealing key: the sellers' kept by their endpoints, the
 *  buyer's kept by this browser. */
const SEALING = new Map([BUYER, FORGER.address, CHEAP.address, DEAR.address, SILENT.address].map((a) => [a.toLowerCase(), generateOrderKeypair()]));
for (const [address, key] of SEALING) publishedKeys[address] = await signedKeyFor(address, key.publicKeyHex);
const sellerAt = (url: string) => [FORGER, CHEAP, DEAR, SILENT].find((a) => endpointOf(a.address) === url)!;

const endpointOf = (address: string) => `https://${address.toLowerCase()}.example/offer`;
const row = (address: string) => screen.getByTestId(`race-candidate-${address.toLowerCase()}`);

let hydrated: HydratedProcessDesign;
let designHash: Hex;

beforeAll(async () => {
    await primeClauseSpecs(["figaro-commerce"]);
    const clauses = { [keyOf("figaro-commerce")]: {} };
    const agreementHash = agreementHashOf({ clauses });
    hydrated = {
        assembly: {
            agreements: [
                { id: "agreement-0", agreementHash, clauses: {}, follows: [] },
                { id: "agreement-1", agreementHash, clauses: {}, follows: ["agreement-0"] },
            ],
        },
        agreements: { [agreementHash.toLowerCase() as Hex]: { clauses } },
    };
    designHash = processDesignHashOf(hydrated.assembly);
});

function catalog(address: string, price: string): MemberCatalog {
    return {
        name: address.slice(0, 8),
        address,
        description: "",
        specialty: "",
        items: [{ id: "service", name: "Service", description: "Service", price, available: true }],
        processBindings: [{ bindingId: "b-0", subjectAddress: address, processDesignHash: designHash }],
        agentServices: { rest: endpointOf(address) },
    } as MemberCatalog;
}

/** How each endpoint answers: `sign` with the named key, `decline`, or never. */
type Answer = { sign: typeof CHEAP } | "decline" | "never";
let answers: Record<string, Answer>;
/** The drafts the endpoints opened, by seller. */
let received: Record<string, string>;
/** What went over the wire to the endpoints, as sent. */
let wires: string[];

beforeEach(() => {
    received = {};
    wires = [];
    profileRead = "keys";
    localStorage.clear();
    const buyerKey = SEALING.get(BUYER.toLowerCase())!;
    keepSealingKey({ address: BUYER, chainId: CHAIN_ID }, { publicKeyHex: buyerKey.publicKeyHex, privateKeyHex: buyerKey.privateKeyHex });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
        const answer = answers[url];
        if (answer === undefined) throw new Error(`no seller at ${url}`);
        wires.push(init.body);
        const seller = sellerAt(url);
        const result = await answerOffer(init.body, async (draft) => {
            received[draft.commitment.seller.toLowerCase()] = serializeCommitmentPayload(draft);
            if (answer === "never") return new Promise<never>(() => {});
            if (answer === "decline") return null;
            const sellerSig = await answer.sign.signTypedData({
                domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment", message: draft.commitment,
            });
            return { ...draft, sellerSig };
        }, {
            sealing: { address: seller.address, sealingPrivateKeyHex: SEALING.get(seller.address.toLowerCase())!.privateKeyHex, deployment: sealingDeployment(CHAIN_ID) },
            readProfile: async (member) => ({ name: member, handoffSealingKey: publishedKeys[member.toLowerCase()]! }) as never,
        });
        if (result.outcome === "declined") return new Response(null, { status: 204 });
        if (result.outcome !== "signed") return new Response(result.outcome, { status: 422 });
        return new Response(result.wire, { status: 200 });
    }));
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

/** The checkout page's own wiring of the panel to the hook. */
function Harness({ catalogs }: { catalogs: MemberCatalog[] }) {
    const race = useDispatchRace();
    return (
        <DispatchRacePanel
            race={race}
            tokenSymbol="TKN"
            decimals={0}
            onStart={(policy) => void race.start({
                checkout: {
                    buyer: BUYER,
                    leadSellerAddress: LEAD,
                    currency: TOKEN,
                    payment: 10n,
                    lineItems: [{ itemId: "i1", name: "Coffee", quantity: 1, unitPrice: "10" }],
                    assembly: { slug: "asm-race", name: "Race", hydratedAssembly: hydrated, coSellerBindings: [] } as BoundAssembly,
                    sellerCatalogs: catalogs,
                    tokenDecimals: 0,
                    clauseFills: {},
                },
                racedNodeId: "agreement-1",
                windowMs: policy.windowMs,
            })}
        />
    );
}

const FOUR = () => [
    catalog(FORGER.address, "1"),
    catalog(CHEAP.address, "2"),
    catalog(DEAR.address, "3"),
    catalog(SILENT.address, "4"),
];

async function raceToTwoReplies() {
    answers = {
        // The cheapest seller's endpoint signs with another wallet's key.
        [endpointOf(FORGER.address)]: { sign: SILENT },
        [endpointOf(CHEAP.address)]: { sign: CHEAP },
        [endpointOf(DEAR.address)]: { sign: DEAR },
        [endpointOf(SILENT.address)]: "never",
    };
    render(<Harness catalogs={FOUR()} />);
    fireEvent.click(screen.getByTestId("race-start"));
    await waitFor(() => {
        expect(row(CHEAP.address).getAttribute("data-replied")).toBe("true");
        expect(row(DEAR.address).getAttribute("data-replied")).toBe("true");
    }, { timeout: 5000 });
}

describe("the race panel over the real useDispatchRace and the sellers' endpoints", () => {
    it("each seller receives its own draft at its own price, and only a reply signed by its seller counts", async () => {
        await raceToTwoReplies();
        expect(row(FORGER.address).getAttribute("data-payment")).toBe("1");
        expect(row(CHEAP.address).getAttribute("data-payment")).toBe("2");
        expect(row(DEAR.address).getAttribute("data-payment")).toBe("3");
        expect(row(SILENT.address).getAttribute("data-payment")).toBe("4");
        // Every draft went sealed: none of what crossed the wire reads as an order.
        expect(wires.length).toBeGreaterThanOrEqual(4);
        for (const wire of wires) expect(() => deserializeCommitmentPayload(wire)).toThrow();
        // Every endpoint received a draft naming its own seller and price.
        for (const [account, price] of [[FORGER, 1n], [CHEAP, 2n], [DEAR, 3n], [SILENT, 4n]] as const) {
            const draft = deserializeCommitmentPayload(received[account.address.toLowerCase()]);
            expect(draft.commitment.payment).toBe(price);
            expect(draft.commitment.buyer.toLowerCase()).toBe(BUYER);
            expect(draft.sellerSig).toBeUndefined();
        }
        // The forged reply is no reply; the silent seller is still awaited.
        expect(row(FORGER.address).getAttribute("data-replied")).toBe("false");
        expect(row(SILENT.address).getAttribute("data-replied")).toBe("false");
        expect(screen.getByTestId("race-panel").textContent).toContain("Racing 4 candidates — 2 available");
    });

    it("taking the best offer names the cheapest seller whose signature recovers, at its price", async () => {
        await raceToTwoReplies();
        fireEvent.click(screen.getByTestId("race-select-now"));
        const winner = await screen.findByTestId("race-winner");
        expect(winner.getAttribute("data-seller")).toBe(CHEAP.address.toLowerCase());
        expect(winner.textContent).toContain("— 2 TKN");
    });

    it("the buyer's own choice of a dearer seller is the winner", async () => {
        await raceToTwoReplies();
        fireEvent.click(screen.getByTestId(`race-pick-${DEAR.address.toLowerCase()}`));
        const winner = await screen.findByTestId("race-winner");
        expect(winner.getAttribute("data-seller")).toBe(DEAR.address.toLowerCase());
        expect(winner.textContent).toContain("— 3 TKN");
    });

    it("a race every seller declines ends with no winner, and says so", async () => {
        answers = {
            [endpointOf(CHEAP.address)]: "decline",
            [endpointOf(DEAR.address)]: "decline",
        };
        render(<Harness catalogs={[catalog(CHEAP.address, "2"), catalog(DEAR.address, "3")]} />);
        fireEvent.click(screen.getByTestId("race-start"));
        await waitFor(() => {
            expect(screen.getByTestId("race-panel").textContent).toContain("No candidate countersigned within the race window");
        }, { timeout: 5000 });
        expect(screen.queryByTestId("race-winner")).toBeNull();
    });

    it("with no seller key, no draft leaves the page, nothing offers another way, and the end says the seller must publish one", async () => {
        profileRead = "sellers-absent";
        answers = {
            [endpointOf(CHEAP.address)]: { sign: CHEAP },
            [endpointOf(DEAR.address)]: { sign: DEAR },
        };
        render(<Harness catalogs={[catalog(CHEAP.address, "2"), catalog(DEAR.address, "3")]} />);
        expect(screen.queryByRole("checkbox")).toBeNull();
        fireEvent.click(screen.getByTestId("race-start"));
        await waitFor(() => {
            expect(screen.getByTestId("race-error").textContent).toBe(
                "No candidate countersigned within the race window — try again, or pick a seller directly. 2 drafts were not sent: the seller publishes no sealing key signed by its wallet, and must publish one before it can be sent a draft.",
            );
        }, { timeout: 5000 });
        expect(received).toEqual({});
        expect(wires).toEqual([]);
    });

    it("a failed read of the sellers' profiles is never read as no key: no draft leaves", async () => {
        profileRead = "failed";
        answers = {
            [endpointOf(CHEAP.address)]: { sign: CHEAP },
            [endpointOf(DEAR.address)]: { sign: DEAR },
        };
        render(<Harness catalogs={[catalog(CHEAP.address, "2"), catalog(DEAR.address, "3")]} />);
        fireEvent.click(screen.getByTestId("race-start"));
        await waitFor(() => {
            expect(screen.getByTestId("race-error").textContent).toContain(
                "2 drafts were not sent: the seller's member profile could not be read.",
            );
        }, { timeout: 5000 });
        expect(received).toEqual({});
    });
});
