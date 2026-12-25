/**
 * A stand-in presentation standard for the unit tests: a presentation is a
 * plain object naming the challenge and audience it was made for, its issuer
 * and its claims, and the verifier shows the claims of one made for the order
 * it is checked against. Beside it, the order such a presentation is made
 * for: one whose agreement carries a request in the credential-proof clause.
 */
import { computeCheckoutHash, presentationChallenge, registerPresentationVerifier, type Agreement, type Commitment, type Hex } from "@figaro-protocol/sdk";
import { encodePresentationRequest, presentationFieldsOf, type PresentationRequestV1 } from "@figaro-protocol/sdk/clauses";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { keyOf } from "../lib/primeClauseSpecs";

/** Registers the stand-in verifier under `standard`. A presentation marked
 *  `unreadable` is left unchecked; one made for another challenge or audience
 *  is refused with that reason. */
export function registerStandInVerifier(standard: string) {
    registerPresentationVerifier(standard, async ({ presentation, challenge, audience }) => {
        const p = presentation.presentation as { challenge: string; audience: string; issuer: string; claims: unknown; unreadable?: true };
        if (p.unreadable) return { kind: "unchecked", reason: "the issuer document could not be read" };
        if (p.challenge !== challenge) throw new Error("the presentation was made for another challenge");
        if (p.audience !== audience) throw new Error("the presentation was made for another audience");
        return { kind: "shown", issuer: p.issuer, disclosed: p.claims };
    });
}

/** What a verifier asks of the seller under `standard`: the claim `licensed`, by "issuer-a". */
export const standInRequest = (standard: string): PresentationRequestV1 =>
    ({ holder: "seller", standard, query: { claim: "licensed" }, issuers: ["issuer-a"] });

/** The presentation the holder's own wallet would make for `commitment` on
 *  the path of `contract`: by "issuer-a", claiming `licensed`. */
export function standInPresentation(standard: string, commitment: Commitment, chainId: number, contract: `0x${string}`, over: Record<string, unknown> = {}) {
    const { challenge, audience } = presentationChallenge(commitment, chainId, contract);
    return { standard, presentation: { challenge, audience, issuer: "issuer-a", claims: { licensed: true }, ...over } };
}

/** The credential-proof clause, once `primeClauseSpecs(["figaro-credential-proof"])`
 *  has run: its key, and the fields that carry a request and a presentation. */
export function credentialProofClause() {
    const clauseKey = keyOf("figaro-credential-proof") as Hex;
    return { clauseKey, fields: presentationFieldsOf(specSource().get(clauseKey)!)! };
}

/** An unbound order (salt 7) whose agreement carries `request` in the
 *  credential-proof clause, between the parties and for the figures a test
 *  gives. Answers the clause's key and fields with the agreement and the
 *  commitment over it. */
export function presentationOrder(request: PresentationRequestV1, terms: Pick<Commitment, "buyer" | "seller" | "token" | "payment" | "runningTotal" | "commitDeadline">) {
    const { clauseKey, fields } = credentialProofClause();
    const agreement: Agreement = {
        version: "a1", buyer: terms.buyer, seller: terms.seller,
        clauses: [{ clause: clauseKey, data: { [fields.request]: encodePresentationRequest(request) } }],
    };
    const commitment: Commitment = { processId: `0x${"00".repeat(32)}`, ...terms, checkoutHash: computeCheckoutHash(agreement), salt: 7n };
    return { clauseKey, fields, agreement, commitment };
}
