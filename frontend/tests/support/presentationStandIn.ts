/**
 * The stand-in presentation standard for the unit tests, and the order such a
 * presentation is made for: one whose agreement carries a request in the
 * credential-proof clause.
 */
import { computeCheckoutHash, presentationChallenge, registerPresentationVerifier, type Agreement, type Commitment, type Hex } from "@figaro-protocol/sdk";
import { encodePresentationRequest, presentationFieldsOf, type PresentationRequestV1 } from "@figaro-protocol/sdk/clauses";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { keyOf } from "../lib/primeClauseSpecs";
import { registerStandInVerifierWith } from "../../../test/fixtures/presentationStandIn";

/** The seller and the token of the made-up order a presentation is made for. */
export const STAND_IN_SELLER = "0xAd29D7a8aD3639F97798c768202F27C1dE81DC55" as Hex;
export const STAND_IN_TOKEN = "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f" as Hex;

/** Registers the stand-in verifier under `standard`
 *  (`test/fixtures/presentationStandIn.ts`). */
export function registerStandInVerifier(standard: string) {
    registerStandInVerifierWith(registerPresentationVerifier, standard);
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
