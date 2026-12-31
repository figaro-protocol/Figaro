/**
 * The relay's client over a stand-in relay: a fetch that keeps each request
 * and answers it, and one call of every method the client sends with. No
 * relay runs; the live pipeline is `batch-e2e.test.ts`.
 */
import { SequencerClient, toSequencerSig } from "../src/agent/sequencer.js";
import type { Commitment } from "../src/types.js";
import { MADE_UP_SIG as SIG } from "./madeUpCommitment.js";

type Hex = `0x${string}`;

/** The stand-in relay's URL: no host answers there. */
export const RELAY_URL = "http://relay.test";

/** A client over `fetch`, which stands in for the relay. */
export const clientOver = (fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<unknown>, url = RELAY_URL) =>
    new SequencerClient({ url, fetch: fetch as unknown as typeof globalThis.fetch });

/** A client whose every request is kept, answered as `answer` says; unless
 *  given, with a receipt numbered by the request's place among them. */
export function recordingRelay(answer: (count: number) => { status?: number; body: unknown } = (count) => ({ body: { id: count, pending: 1 } })) {
    const sent: { url: string; body: string }[] = [];
    const client = clientOver(async (input, init) => {
        sent.push({ url: String(input), body: String(init?.body) });
        const { status = 200, body } = answer(sent.length);
        return new Response(JSON.stringify(body), { status });
    });
    return { client, sent };
}

/** What an attestation submission names beside the target order. */
export interface RelayAttestation {
    clauseId: Hex;
    stage: number;
    contentRef: Hex;
    clauseDataHash: Hex;
    inclusionProof: Hex[];
}

/** One call of each `submit*` method, for the order `o` and an attestation `at` on it. */
export const RELAY_SENDS: Record<string, (c: SequencerClient, o: Commitment, at: RelayAttestation) => Promise<{ id: number }>> = {
    submit: (c, o) => c.submit({
        type: "Resolve", process_id: o.processId, running_total: o.runningTotal.toString(), commitments: [], buyer_sig: toSequencerSig(SIG),
    }),
    submitCommit: (c, o) => c.submitCommit(o, SIG, SIG),
    submitResolve: (c, o) => c.submitResolve(o.processId, o.runningTotal, [o], SIG),
    submitResolveByWalletCode: (c, o) => c.submitResolveByWalletCode(o.processId, o.runningTotal, [o], "0x01"),
    submitAttestAsSeller: (c, o, at) => c.submitAttestAsSeller({ target: o, ...at, sellerSig: SIG }),
    submitAttestAsBuyer: (c, o, at) => c.submitAttestAsBuyer({ target: o, ...at, buyerSig: SIG }),
    submitSignedAttestation: (c, o, { inclusionProof, ...at }) => c.submitSignedAttestation("seller", { target: o, ...at, proof: inclusionProof }, SIG),
    submitAttestByWalletCode: (c, o, at) => c.submitAttestByWalletCode({ target: o, ...at, role: "Buyer", authorization: "0x01" }),
};
