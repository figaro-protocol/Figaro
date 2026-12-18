/**
 * What `leafOrderLanguage.test.ts` runs in a process of its own: with the
 * argument `print`, the language of the process and what the SDK computes
 * there, as JSON.
 */

import { keccak256, toHex, type Hex } from "viem";
import { computeCheckoutHash, sortLeaves, type Agreement } from "../src/agreement.js";

/** Leaves in ascending order. A Danish sort puts the two with "aa" last. */
export const SAMPLE_LEAVES: readonly Hex[] = ["a1", "aa", "ab", "b0", "baa0", "bab0", "ff"].map(
    (head) => `0x${head.padEnd(64, "0")}` as Hex,
);

/** Enough clauses that some of their leaves hold "aa" where the order is decided. */
export const LANGUAGE_SAMPLE: Agreement = {
    version: "a1",
    buyer: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    seller: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    clauses: Array.from({ length: 600 }, (_, i) => ({ clause: keccak256(toHex(`clause-${i}`)), data: { n: i } })),
};

if (process.argv.includes("print")) {
    console.log(JSON.stringify({
        language: Intl.DateTimeFormat().resolvedOptions().locale,
        aaSortsLast: "0xaa".localeCompare("0xb0") > 0,
        sorted: sortLeaves([...SAMPLE_LEAVES].reverse()),
        checkoutHash: computeCheckoutHash(LANGUAGE_SAMPLE),
    }));
}
