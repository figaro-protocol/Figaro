/**
 * Test helper: a hydrated process design from the AUTHORED shape the tests write
 * (`agreements[].clauses` keyed by clause key, `agreements[].follows` the
 * `agreement-<j>` labels of the entries it follows). Each authored agreement
 * becomes a registered agreement over its clauses, and its entry carries the
 * `follows` labels, as the seeding derives a reference process design
 * (`composeAuthoredAgreement`, `composeAuthoredProcessDesign`), so a test's clause set
 * is the one it wrote.
 */
import type { Hex } from "viem";
import { agreementHashOf, processDesignHashOf, type RegisteredAgreement, type HydratedProcessDesign, type ProcessDesignAgreement } from "../src/process.js";
import type { MemberProfileReader } from "../src/memberProfile.js";
import { keyOf } from "./specFixtures.js";

export interface AuthoredProcessDesign {
    name?: string;
    summary?: string;
    description?: string;
    faq?: { question: string; answer: string }[];
    processDesignClauses?: Record<Hex, Record<string, unknown>>;
    agreements: { id: string; clauses: Record<Hex, Record<string, unknown>>; follows?: string[] }[];
}

export function hydrateAuthored(authored: AuthoredProcessDesign): HydratedProcessDesign {
    const agreements: Record<Hex, RegisteredAgreement> = {};
    const entries: ProcessDesignAgreement[] = authored.agreements.map((entry) => {
        const clauses = { ...entry.clauses };
        // The production composer's refusal (`composeAuthoredAgreement`): an
        // agreement of no clause hashes to bytes32(0), which
        // the list of keys' `register` refuses.
        if (Object.keys(clauses).length === 0) {
            throw new Error(`${entry.id}: composes no clause — its key would be bytes32(0), which the list of keys (agreement kind) refuses`);
        }
        const agreementHash = agreementHashOf({ clauses });
        agreements[agreementHash.toLowerCase() as Hex] = { clauses };
        return { id: entry.id, agreementHash, clauses: {}, follows: [...(entry.follows ?? [])] };
    });
    const { agreements: _authored, ...rest } = authored;
    return { processDesign: { ...rest, agreements: entries }, agreements };
}

/** Test helper: a hydrated design of the given topology, each agreement one clause. */
export const designOf = (...entries: { id: string; follows: string[] }[]): HydratedProcessDesign =>
    hydrateAuthored({ agreements: entries.map((e) => ({ ...e, clauses: { [keyOf("figaro-modalities")]: {} } })) });

/** Test helper: a member-profile reader under which every member's profile
 *  binds exactly the given process designs — what a seller's own profile,
 *  MembersRegistry → metadataURI → IPFS, returns once the seller has bound
 *  them. */
export function profileBinding(...hydrated: HydratedProcessDesign[]): MemberProfileReader {
    return async (member) => ({
        name: "Test member",
        processDesignBindings: hydrated.map((h, i) => ({
            bindingId: `test-${i}`,
            subjectAddress: member,
            processDesignHash: processDesignHashOf(h.processDesign),
        })),
    });
}
