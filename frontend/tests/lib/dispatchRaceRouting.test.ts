/**
 * The race's profile-keyed endpoint routing (the channel seam, DID
 * verification included): a declared did:web routes through the
 * DID-VERIFYING resolver, and a DID that fails verification yields NO
 * endpoint — never a fallback to the raw `services.rest` it was supposed to
 * vouch for.
 */

import { describe, it, expect, vi } from "vitest";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import * as race from "@/lib/checkout/dispatchRace";
import { createRelayCoordinationChannel } from "@/lib/data/handoff/relayChannel";
import { createNullChannel } from "@/lib/data/handoff/nullChannel";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { signedKeyRead } from "../support/signedSealingKey";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { madeUpCommitment } from "../support/madeUpCommitment";

// The order hash the adapter keys a draft by needs a core domain.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));

const { resolveAgentEndpoint } = race;

const CANDIDATE = ANVIL_ACCOUNTS[2];
const OTHER = ANVIL_ACCOUNTS[1];
const CHAIN_ID = 11155111;
const DID = "did:web:agent.example";

function didDocument({ address = CANDIDATE as string, services = true } = {}) {
    return {
        "@context": "https://www.w3.org/ns/did/v1",
        id: DID,
        verificationMethod: [{
            id: `${DID}#eth`,
            type: "EcdsaSecp256k1RecoveryMethod2020",
            controller: DID,
            blockchainAccountId: `eip155:${CHAIN_ID}:${address}`,
        }],
        ...(services ? {
            service: [{
                id: `${DID}#rest`,
                type: "RESTEndpoint",
                serviceEndpoint: "https://agent.example/offers",
            }],
        } : {}),
    };
}

function fetchServing(document: unknown): typeof fetch {
    return (async () => new Response(JSON.stringify(document), {
        status: 200,
        headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

const fetchFailing: typeof fetch = async () => { throw new Error("host unreachable"); };

describe("resolveAgentEndpoint — the profile-keyed rule", () => {
    it("no services, or no endpoint declaration, yields no endpoint (relay candidate)", async () => {
        expect(await resolveAgentEndpoint(undefined, CANDIDATE, CHAIN_ID, fetchFailing)).toBeUndefined();
        expect(await resolveAgentEndpoint({}, CANDIDATE, CHAIN_ID, fetchFailing)).toBeUndefined();
    });

    it("a bare services.rest keeps the raw endpoint — today's https-guarded path", async () => {
        expect(await resolveAgentEndpoint(
            { rest: "https://raw.example/offers" }, CANDIDATE, CHAIN_ID, fetchFailing,
        )).toBe("https://raw.example/offers");
    });

    it("a DID of an unresolvable method falls back to the raw rest endpoint", async () => {
        expect(await resolveAgentEndpoint(
            { did: "did:key:z6Mk", rest: "https://raw.example/offers" }, CANDIDATE, CHAIN_ID, fetchFailing,
        )).toBe("https://raw.example/offers");
    });

    it("a consistent did:web yields the DID document's RESTEndpoint, not services.rest", async () => {
        const endpoint = await resolveAgentEndpoint(
            { did: DID, rest: "https://raw.example/offers" },
            CANDIDATE, CHAIN_ID, fetchServing(didDocument()),
        );
        expect(endpoint).toBe("https://agent.example/offers");
    });

    it("a DID naming a DIFFERENT address yields NO endpoint — no rest fallback", async () => {
        expect(await resolveAgentEndpoint(
            { did: DID, rest: "https://raw.example/offers" },
            CANDIDATE, CHAIN_ID, fetchServing(didDocument({ address: OTHER })),
        )).toBeUndefined();
    });

    it("an unreachable DID host yields NO endpoint — no rest fallback", async () => {
        expect(await resolveAgentEndpoint(
            { did: DID, rest: "https://raw.example/offers" },
            CANDIDATE, CHAIN_ID, fetchFailing,
        )).toBeUndefined();
    });

    it("a consistent DID with no RESTEndpoint service yields NO endpoint", async () => {
        expect(await resolveAgentEndpoint(
            { did: DID, rest: "https://raw.example/offers" },
            CANDIDATE, CHAIN_ID, fetchServing(didDocument({ services: false })),
        )).toBeUndefined();
    });
});

/**
 * A wallet with no push channel: the relay adapter's send meets the
 * links-only floor, which refuses (`NoPushChannelError`). The draft never
 * reached its seller, so the race must not end saying no seller answered.
 */
describe("the race with no push channel open for the buyer's wallet", () => {
    const DRAFT = {
        commitment: madeUpCommitment({
            buyer: OTHER, seller: CANDIDATE, token: `0x${"ab".repeat(20)}`, checkoutHash: `0x${"22".repeat(32)}`, commitDeadline: 9_999_999_999n,
        }),
        agreement: { clauses: [] },
    } as unknown as CommitmentPayload;

    it("the relay adapter settles the offer null at once and records that the floor refused it", async () => {
        const floor = createNullChannel();
        // The seller publishes a sealing key, so the draft is sealed and the
        // floor refuses the sealed send.
        const sellerKey = generateOrderKeypair();
        const relay = createRelayCoordinationChannel({
            handoffMessaging: {
                sendSealedOrder: ({ recipientAddress, message }) => floor.sendSealedOrder({ recipientAddress, message }),
                subscribeCommitmentPayload: async ({ orderId, callback }) => floor.onCommitmentPayload(orderId, callback),
            },
            senderAddress: OTHER,
            chainId: CHAIN_ID,
            readKey: async (member) => signedKeyRead(member, sellerKey.publicKeyHex, CHAIN_ID),
        });
        expect(relay.notSent().noPushChannel).toBe(false);
        // No window closes the race here: the refusal itself settles the offer.
        await expect(relay.sendOffer(CANDIDATE, DRAFT)).resolves.toBeNull();
        expect(relay.notSent().noPushChannel).toBe(true);
        relay.close();
    });

    it("a race with no winner after such a refusal says no seller could be reached, never that none answered", () => {
        const message = (race as { raceNoWinnerMessage?: (a: { noPushChannel: boolean; anyEndpoint: boolean }) => string }).raceNoWinnerMessage;
        expect(message).toBeTypeOf("function");
        expect(message!({ noPushChannel: true, anyEndpoint: false })).toBe(
            "No seller could be reached: No push channel is open between this wallet and the counterparty (no transport this site carries serves both, or the wallet has not been asked to sign yet), so nothing was sent. Pick a seller directly.",
        );
        expect(message!({ noPushChannel: true, anyEndpoint: true })).toMatch(/^No candidate countersigned\. The sellers with no agent endpoint could not be reached: No push channel is open between this wallet and the counterparty/);
        expect(message!({ noPushChannel: false, anyEndpoint: false })).toBe("No candidate countersigned within the race window — try again, or pick a seller directly.");
    });

    it("says whether a held draft's seller publishes no sealing key or one its wallet did not sign", async () => {
        const { UnboundSealingKeyError, NoSealingKeyError } = await import("@/lib/data/handoff/sealedOrders");
        const missing = "the seller publishes no sealing key, and must publish one first";
        const unbound = "the seller publishes a sealing key its wallet did not sign, and must publish it again, signed by its wallet";
        const end = "No candidate countersigned within the race window — try again, or pick a seller directly.";
        expect(race.raceNoWinnerMessage({ noPushChannel: false, anyEndpoint: true, noSealingKey: 1 })).toBe(`${end} 1 draft was not sent: ${missing}.`);
        expect(race.raceNoWinnerMessage({ noPushChannel: false, anyEndpoint: true, unboundKey: 2 })).toBe(`${end} 2 drafts were not sent: ${unbound}.`);
        expect(race.agentDeliveryFailureLine(new NoSealingKeyError("0x1111111111111111111111111111111111111111"))).toContain(missing);
        expect(race.agentDeliveryFailureLine(new UnboundSealingKeyError("0x1111111111111111111111111111111111111111", "unsigned"))).toContain(unbound);
    });
});
