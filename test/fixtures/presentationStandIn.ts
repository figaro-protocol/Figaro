/**
 * A stand-in presentation standard for the tests of the SDK and the website: a
 * presentation is a plain object naming the challenge and audience it was made
 * for, its issuer and its claims, and the verifier shows the claims of one
 * made for the order it is checked against.
 *
 * It imports nothing: the SDK's verifier registry is module-global, so each
 * suite hands in the registering function of the SDK it runs.
 */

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

type StandInVerifier = (input: { presentation: { presentation: unknown }; challenge: string; audience: string }) => Promise<
    | { kind: "unchecked"; reason: string }
    | { kind: "shown"; issuer: string; disclosed: unknown; statusAt?: number }
>;

/** Registers the stand-in verifier under `standard` with `register`. A
 *  presentation marked `unreadable` is left unchecked; one made for another
 *  challenge or audience is refused with that reason. */
export function registerStandInVerifierWith(register: (standard: string, verifier: StandInVerifier) => void, standard: string): void {
    register(standard, async ({ presentation, challenge, audience }) => {
        const said = presentation.presentation as StandInPresentation;
        if (said.unreadable) return { kind: "unchecked", reason: "the issuer document could not be read" };
        for (const [name, made, asked] of [["challenge", said.challenge, challenge], ["audience", said.audience, audience]] as const) {
            if (made !== asked) throw new Error(`the presentation was made for another ${name}`);
        }
        return { kind: "shown", issuer: said.issuer, disclosed: said.claims, ...(said.statusAt !== undefined && { statusAt: said.statusAt }) };
    });
}
