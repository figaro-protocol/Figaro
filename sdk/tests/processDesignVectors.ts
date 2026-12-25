/**
 * The process design parity vectors' inputs — shared by `processDesignParity.test.ts`
 * (which freezes them into `test/fixtures/process-design-vectors.json`) and
 * `merkleParity.test.ts` (whose design-carrying agreement names the third
 * process design's root and its first agreement's agreement in its provenance).
 *
 * Three registered agreements drawn from the three merkle-vector agreements
 * (their clause keys and values),
 * and three process designs over them: one agreement, two agreements, and three
 * agreements with a parent edge and non-empty process-design-scoped terms.
 */
import type { ProcessDesign, RegisteredAgreement } from "../src/process.js";
import { agreementHashOf } from "../src/process.js";
import { keyOf } from "./specFixtures.js";

export const REGISTERED_THREE: RegisteredAgreement = {
    clauses: {
        [keyOf("figaro-modalities")]: { modality: "delivery" },
        [keyOf("figaro-geolocation")]: { hops: 2, origin: "site-7" },
        [keyOf("figaro-applicable-law")]: { law: "ch" },
    },
};
export const REGISTERED_ONE: RegisteredAgreement = {
    clauses: { [keyOf("figaro-modalities")]: { modality: "pickup" } },
};
export const REGISTERED_DESIGN: RegisteredAgreement = {
    clauses: {
        [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "i-7", name: "Item", quantity: 1, unitPrice: "7" }] },
    },
};

export const PROCESS_DESIGN_ONE: ProcessDesign = {
    agreements: [{ id: "agreement-0", agreementHash: agreementHashOf(REGISTERED_ONE), clauses: {} }],
};
export const PROCESS_DESIGN_TWO: ProcessDesign = {
    agreements: [
        { id: "agreement-0", agreementHash: agreementHashOf(REGISTERED_THREE), clauses: {} },
        { id: "agreement-1", agreementHash: agreementHashOf(REGISTERED_ONE), clauses: {} },
    ],
};
export const PROCESS_DESIGN_THREE: ProcessDesign = {
    processDesignClauses: {
        [keyOf("figaro-applicable-law")]: { applicableLaw: "ch", forum: "Zurich", language: "en" },
    },
    agreements: [
        { id: "agreement-0", agreementHash: agreementHashOf(REGISTERED_DESIGN), clauses: {}, follows: [] },
        { id: "agreement-1", agreementHash: agreementHashOf(REGISTERED_DESIGN), clauses: {}, follows: ["agreement-0"] },
        { id: "agreement-2", agreementHash: agreementHashOf(REGISTERED_THREE), clauses: {} },
    ],
};
