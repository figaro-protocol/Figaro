/**
 * A stand-in presentation standard for the tests: a presentation is a plain
 * object naming the challenge and audience it was made for, its issuer and
 * its claims, and the verifier shows the claims of one made for the order it
 * is checked against.
 */
import { registerPresentationVerifier } from "../src/index.js";

/** What a stand-in presentation says. */
export interface StandInPresentation {
    challenge: string;
    audience: string;
    issuer: string;
    claims: unknown;
    /** When the issuer's status was read, where the test gives one. */
    statusAt?: number;
    /** The issuer's document could not be read: the verifier checks nothing. */
    unreadable?: true;
}

/** Registers the stand-in verifier under `standard`. A presentation marked
 *  `unreadable` is left unchecked; one made for another challenge or audience
 *  is refused with that reason. */
export function registerStandInVerifier(standard: string): void {
    registerPresentationVerifier(standard, async ({ presentation, challenge, audience }) => {
        const said = presentation.presentation as StandInPresentation;
        if (said.unreadable) return { kind: "unchecked", reason: "the issuer document could not be read" };
        for (const [name, made, asked] of [["challenge", said.challenge, challenge], ["audience", said.audience, audience]] as const) {
            if (made !== asked) throw new Error(`the presentation was made for another ${name}`);
        }
        return { kind: "shown", issuer: said.issuer, disclosed: said.claims, ...(said.statusAt !== undefined && { statusAt: said.statusAt }) };
    });
}

/** What the holder's wallet says for a challenge and an audience: issued by
 *  "issuer-a", claiming `licensed`. */
export const standInClaims = (challenge: string, audience: string): StandInPresentation =>
    ({ challenge, audience, issuer: "issuer-a", claims: { licensed: true } });
