/**
 * What the tests of `agreementFetch` read and publish: one signed agreement
 * between two Anvil accounts, and an evidence transport that pins nothing
 * real. Constants and a builder only: importing it registers no stand-in.
 *
 *     import { AGREEMENT, evidenceTransport } from "../support/witnessedAgreement";
 */
import { vi } from "vitest";
import type { Agreement } from "@figaro-protocol/sdk";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

/** An agreement of one clause, whose one committed value a test may change. */
export const AGREEMENT: Agreement = {
    version: "a1",
    buyer: ANVIL_ACCOUNTS[8],
    seller: ANVIL_ACCOUNTS[1],
    clauses: [{ clause: `0x${"0c".repeat(32)}`, data: { payment: "1" } }],
};

/** An evidence transport whose pin answers `cid` (nothing when none is
 *  named) and whose fetch address is the URI itself unless a test maps it. */
export function evidenceTransport(options: { cid?: string; resolveFetchUrl?: (uri: string) => string } = {}) {
    const pinJSON = vi.fn();
    if (options.cid !== undefined) pinJSON.mockResolvedValue(options.cid);
    return {
        pinJSON,
        buildURI: (c: string) => `ipfs://${c}`,
        resolveFetchUrl: options.resolveFetchUrl ?? ((uri: string) => uri),
    };
}
