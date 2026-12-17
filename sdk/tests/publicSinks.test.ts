/**
 * Every public place the SDK sends an agreement's content to, swept for a
 * private field's value.
 *
 * A clause spec marks a field `private` (`disposition`). Its value goes to the
 * counterparty alone (docs/DATA_LAYER.md): the signed agreement holds it, and
 * every public place holds the clause's fingerprint in its place. The sinks
 * below are each place the SDK puts bytes that anyone may read: the public pin
 * of an agreement, a race draft that goes to every candidate, the calldata of
 * each direct-path call, and the request body of each relay operation. The
 * sweep builds one real offer whose private clause carries a value no other
 * byte carries, runs every sink over it, and fails when any sink's output holds
 * a private value, plain or hex-encoded.
 *
 * The relay's door is enumerated against the client itself: a new `submit*`
 * method fails here until it is added to the sweep.
 */
import { describe, expect, it } from "vitest";
import { createWalletClient, encodeFunctionData, http, keccak256, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildBuyerOffer } from "../src/agent/originate.js";
import { candidateForm } from "../src/agent/dispatchRace.js";
import { serializeCommitmentPayload, type CommitmentPayload } from "../src/agent/coordination.js";
import { SequencerClient, toSequencerSig } from "../src/agent/sequencer.js";
import { ATTESTATION_COORDINATOR_ABI, CORE_ABI, USAGE_COUNTER_ABI } from "../src/abis.js";
import { buildSignedClauseInclusionProof, hashClauseData, PROVENANCE_LEAF_KEY } from "../src/agreement.js";
import { publicForm } from "../src/projection.js";
import { fieldCarriesPrivate } from "../src/clauses/spec.js";
import { buildUsageClaim, recordUseArgs } from "../src/rpgf/index.js";
import { keyOf, specSourceFromFixtures, specSourceWithRegistrations, viewOf } from "./specFixtures.js";
import { hydrateAuthored } from "./hydrate.js";
import type { Address, Hex } from "../src/types.js";

const BUYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil[0]
const SELLER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil[1]
const CURRENCY = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const CORE = "0x000000000000000000000000000000000000c0de" as Address;
const SIG = `0x${"ab".repeat(32)}${"cd".repeat(32)}1b` as Hex;

/** A clause no one has seen, whose committed set is private: the code that
 *  opens the gate where the goods are handed over. */
const HANDOVER = viewOf({
    clauseId: "test-private-handover",
    version: 1,
    title: "Handover",
    description: "How the goods are handed over, known to the counterparty alone.",
    fields: [
        { name: "gateCode", type: "string", required: true, disposition: "private" },
        { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
    ],
});
const PRIVATE_KEY = HANDOVER.clauseKey;
const COMMERCE = keyOf("figaro-commerce");
const SPECS = specSourceWithRegistrations(specSourceFromFixtures(["figaro-commerce"]), [HANDOVER]);
/** The private value: a string no other byte of a payload carries. */
const GATE_CODE = "Gate code 4471, behind the bakery";

async function signedOffer(): Promise<CommitmentPayload> {
    const design = hydrateAuthored({
        agreements: [{ id: "agreement-0", clauses: { [COMMERCE]: {}, [PRIVATE_KEY]: {} }, follows: [] }],
    });
    return buildBuyerOffer(createWalletClient({ account: BUYER, transport: http("http://localhost:0") }), {
        assembly: design, seller: SELLER.address, currency: CURRENCY, payment: 500n, chainId: 31337, core: CORE,
        deadline: 1_900_000_000n, specs: SPECS,
        overrides: {
            [COMMERCE]: { lineItems: [{ itemId: "x", name: "Item", quantity: 1, unitPrice: "500" }] },
            [PRIVATE_KEY]: { gateCode: GATE_CODE },
        },
    });
}

/** Every value the agreement carries in a field its spec marks private
 *  (`fieldCarriesPrivate`), as the strings a sink could leak it as: the value
 *  itself, its bytes as hex (calldata), and a hex value without its prefix. */
function privateNeedles(offer: CommitmentPayload): string[] {
    const needles: string[] = [];
    for (const clauseEntry of offer.agreement.clauses) {
        const spec = SPECS.get(clauseEntry.clause);
        if (!spec || !clauseEntry.data) continue;
        for (const field of spec.fields.filter(fieldCarriesPrivate)) {
            const value = clauseEntry.data[field.name];
            if (value === undefined) continue;
            const text = typeof value === "string" ? value : JSON.stringify(value);
            needles.push(text, stringToHex(text).slice(2));
            if (/^0x[0-9a-fA-F]+$/.test(text)) needles.push(text.slice(2));
        }
    }
    return needles.map((n) => n.toLowerCase());
}

type Sink = (offer: CommitmentPayload) => Promise<string>;

/** The private clause's attestation inputs, as the SDK builds them: its
 *  fingerprint, its inclusion proof, and a report's fingerprint. */
function attestationInputs(offer: CommitmentPayload) {
    const clauseEntry = offer.agreement.clauses.find((c) => c.clause.toLowerCase() === PRIVATE_KEY.toLowerCase())!;
    return {
        target: offer.commitment,
        clauseId: PRIVATE_KEY,
        stage: 0,
        clauseDataHash: hashClauseData(clauseEntry),
        inclusionProof: buildSignedClauseInclusionProof(offer.agreement, PRIVATE_KEY).proof,
        contentRef: keccak256(stringToHex(`Report: delivered through the gate, code ${GATE_CODE}`)),
    };
}

/** Each relay operation, by the client method that sends it. */
const RELAY_SENDS: Record<string, (c: SequencerClient, offer: CommitmentPayload) => Promise<unknown>> = {
    submit: (c, o) => c.submit({
        type: "Resolve", process_id: o.commitment.processId, running_total: o.commitment.runningTotal.toString(),
        commitments: [], buyer_sig: toSequencerSig(SIG),
    }),
    submitCommit: (c, o) => c.submitCommit(o.commitment, SIG, SIG),
    submitResolve: (c, o) => c.submitResolve(o.commitment.processId, o.commitment.runningTotal, [o.commitment], SIG),
    submitResolveByWalletCode: (c, o) => c.submitResolveByWalletCode(o.commitment.processId, o.commitment.runningTotal, [o.commitment], "0x01"),
    submitAttestAsSeller: (c, o) => c.submitAttestAsSeller({ ...attestationInputs(o), sellerSig: SIG }),
    submitAttestAsBuyer: (c, o) => c.submitAttestAsBuyer({ ...attestationInputs(o), buyerSig: SIG }),
    submitSignedAttestation: (c, o) => {
        const { inclusionProof, ...at } = attestationInputs(o);
        return c.submitSignedAttestation("seller", { ...at, proof: inclusionProof }, SIG);
    },
    submitAttestByWalletCode: (c, o) => c.submitAttestByWalletCode({ ...attestationInputs(o), role: "Buyer", authorization: "0x01" }),
    submitUsageClaim: (c, o) => c.submitUsageClaim(buildUsageClaim(o.commitment, o.agreement, { provenanceLeaf: PROVENANCE_LEAF_KEY })),
};

/** The request bodies `send` makes the relay client post. */
async function relayBodies(send: (c: SequencerClient) => Promise<unknown>): Promise<string[]> {
    const bodies: string[] = [];
    const client = new SequencerClient({
        url: "http://relay.test",
        fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
            bodies.push(String(init?.body));
            return new Response(JSON.stringify({ id: 1, pending: 1 }), { status: 200 });
        }) as typeof globalThis.fetch,
    });
    await send(client);
    return bodies;
}

const SINKS: Record<string, Sink> = {
    "the public pin of an agreement (publicForm)": async (o) => JSON.stringify(publicForm(o.agreement, SPECS)),
    "a race draft as every candidate receives it (candidateForm)": async (o) => serializeCommitmentPayload(candidateForm(o, SPECS)),
    "the direct-path commit call": async (o) => encodeFunctionData({ abi: CORE_ABI, functionName: "commit", args: [o.commitment, SIG, SIG] }),
    "the direct-path resolve call": async (o) => encodeFunctionData({ abi: CORE_ABI, functionName: "resolveProcess", args: [o.commitment.processId, [o.commitment]] }),
    "the direct-path attestations": async (o) => {
        const a = attestationInputs(o);
        const args = [a.target, a.clauseId, a.stage, a.clauseDataHash, a.inclusionProof, a.contentRef] as const;
        return ["attestAsSeller", "attestAsBuyer"].map((functionName) =>
            encodeFunctionData({ abi: ATTESTATION_COORDINATOR_ABI, functionName: functionName as "attestAsSeller", args })).join("\n");
    },
    "the direct-path usage record": async (o) => encodeFunctionData({
        abi: USAGE_COUNTER_ABI, functionName: "recordUse",
        args: recordUseArgs(o.commitment, buildUsageClaim(o.commitment, o.agreement, { provenanceLeaf: PROVENANCE_LEAF_KEY })),
    }),
    ...Object.fromEntries(Object.entries(RELAY_SENDS).map(([method, send]): [string, Sink] => [
        `the relay request of SequencerClient.${method}`,
        async (o) => (await relayBodies((c) => send(c, o))).join("\n"),
    ])),
};

describe("no public place carries a private field's value", () => {
    it("the sweep's needles are live: the signed offer, which goes to the counterparty alone, carries them", async () => {
        const offer = await signedOffer();
        const needles = privateNeedles(offer);
        // The gate code and the blinding value, each plain and hex-encoded.
        expect(needles.length).toBeGreaterThanOrEqual(4);
        expect(needles).toContain(GATE_CODE.toLowerCase());
        const whole = serializeCommitmentPayload(offer).toLowerCase();
        expect(needles.some((n) => whole.includes(n))).toBe(true);
    });

    it("the relay part of the sweep names every method the client sends with", () => {
        const methods = Object.getOwnPropertyNames(SequencerClient.prototype).filter((n) => n.startsWith("submit")).sort();
        expect(Object.keys(RELAY_SENDS).sort()).toEqual(methods);
    });

    it("every public sink holds no private value, plain or hex-encoded", async () => {
        const offer = await signedOffer();
        const needles = privateNeedles(offer);
        const leaks: string[] = [];
        for (const [name, sink] of Object.entries(SINKS)) {
            const out = (await sink(offer)).toLowerCase();
            expect(out.length, name).toBeGreaterThan(0);
            for (const needle of needles) if (out.includes(needle)) leaks.push(`${name}: ${needle}`);
        }
        expect(leaks).toEqual([]);
    });
});

describe("an attestation sent to the relay carries fingerprints only", () => {
    it("each attestation operation is the order, the clause key, the stage, the report's fingerprint, an authorization and the clause's fingerprint with its proof", async () => {
        const offer = await signedOffer();
        const a = attestationInputs(offer);
        const sends = ["submitAttestAsSeller", "submitAttestAsBuyer", "submitSignedAttestation", "submitAttestByWalletCode"];
        for (const method of sends) {
            const [raw] = await relayBodies((c) => RELAY_SENDS[method](c, offer));
            const body = JSON.parse(raw) as { operation: Record<string, Record<string, unknown>> };
            expect(Object.keys(body), method).toEqual(["operation"]);
            const [[tag, op]] = Object.entries(body.operation);
            const authorization = tag === "AttestByWalletCode" ? ["authorization", "role"] : [tag === "AttestAsBuyer" ? "buyer_sig" : "seller_sig"];
            expect(Object.keys(op).sort(), method).toEqual(["clause_id", "content_ref", "proof", "stage", "target", ...authorization].sort());
            expect(op.clause_id, method).toBe(a.clauseId);
            expect(op.stage, method).toBe(a.stage);
            expect(op.content_ref, method).toBe(a.contentRef);
            // The clause travels as its fingerprint and the path to the signed
            // root: what the coordinator takes, and nothing that opens it.
            expect(op.proof, method).toEqual({ clause_data_hash: a.clauseDataHash, inclusion_proof: a.inclusionProof });
            expect(raw.toLowerCase(), method).not.toContain(GATE_CODE.toLowerCase());
        }
    });
});
