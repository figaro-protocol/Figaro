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
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import {
    COMMITMENT_TYPES, agreementHashOf, buildDomain, processDesignHashOf,
    type Hex, type HydratedProcessDesign,
} from "@figaro-protocol/sdk";
import { deserializeCommitmentPayload, serializeCommitmentPayload } from "@figaro-protocol/sdk/agent";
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
vi.mock("@/lib/shared/publicClient", () => ({
    publicClient: { getBlock: async () => ({ timestamp: 1_900_000_000n }) },
}));

const BUYER = "0x1111111111111111111111111111111111111111" as Hex;
const LEAD = "0x2222222222222222222222222222222222222222" as Hex;
const TOKEN = "0x3333333333333333333333333333333333333333" as Hex;

/** Four sellers, each with a key of its own. */
const FORGER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CHEAP = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const DEAR = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const SILENT = privateKeyToAccount("0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a");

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
/** The drafts the endpoints received, by seller. */
let received: Record<string, string>;

beforeEach(() => {
    received = {};
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
        const answer = answers[url];
        if (answer === undefined) throw new Error(`no seller at ${url}`);
        const draft = deserializeCommitmentPayload(init.body);
        received[draft.commitment.seller.toLowerCase()] = init.body;
        if (answer === "never") return new Promise<Response>(() => {});
        if (answer === "decline") return new Response(null, { status: 204 });
        const sellerSig = await answer.sign.signTypedData({
            domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment", message: draft.commitment,
        });
        return new Response(serializeCommitmentPayload({ ...draft, sellerSig }), { status: 200 });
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
});
