/**
 * The stand-in presentation standard (`test/fixtures/presentationStandIn.ts`)
 * registered in this package's SDK, and what its holder's wallet says.
 */
import { registerPresentationVerifier } from "../src/index.js";
import { registerStandInVerifierWith, type StandInPresentation } from "../../test/fixtures/presentationStandIn.js";

export type { StandInPresentation };

/** Registers the stand-in verifier under `standard`. */
export function registerStandInVerifier(standard: string): void {
    registerStandInVerifierWith(registerPresentationVerifier, standard);
}

/** What the holder's wallet says for a challenge and an audience: issued by
 *  "issuer-a", claiming `licensed`. */
export const standInClaims = (challenge: string, audience: string): StandInPresentation =>
    ({ challenge, audience, issuer: "issuer-a", claims: { licensed: true } });
