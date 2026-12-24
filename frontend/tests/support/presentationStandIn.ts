/**
 * A stand-in presentation standard for the unit tests: a presentation is a
 * plain object naming the challenge and audience it was made for, its issuer
 * and its claims, and the verifier shows the claims of one made for the order
 * it is checked against.
 */
import { presentationChallenge, registerPresentationVerifier, type Commitment } from "@figaro-protocol/sdk";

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

/** The presentation the holder's own wallet would make for `commitment` on
 *  the path of `contract`: by "issuer-a", claiming `licensed`. */
export function standInPresentation(standard: string, commitment: Commitment, chainId: number, contract: `0x${string}`, over: Record<string, unknown> = {}) {
    const { challenge, audience } = presentationChallenge(commitment, chainId, contract);
    return { standard, presentation: { challenge, audience, issuer: "issuer-a", claims: { licensed: true }, ...over } };
}
