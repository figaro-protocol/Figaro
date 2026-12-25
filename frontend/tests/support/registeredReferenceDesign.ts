/**
 * A reference process design registered on `./registryNet`'s network. Kept
 * out of `./registryNet`, which the `vi.mock` factories import: this module
 * reads the clause specs, and through them modules a factory stands in for.
 */
import { AGREEMENT_KIND, PROCESS_DESIGN_KIND, canonicalize, processDesignHashOf, type Hex, type ProcessDesign } from "@figaro-protocol/sdk";
import { referenceProcessDesign } from "../lib/primeClauseSpecs";
import { keyRegistered, pinText } from "./registryNet";

/**
 * The designer's registrations of one reference process design, from block
 * 10 on: each of its agreements, then the design over them. Answers the
 * design's hash. `alter` rewrites the design document before it is hashed and
 * pinned, for a design a registrant wrote by hand.
 */
export function registerReferenceDesign(name: string, alter: (design: ProcessDesign) => ProcessDesign = (design) => design): Hex {
    const reference = referenceProcessDesign(name);
    const agreements = reference.agreements;
    const processDesign = alter(reference.processDesign);
    let block = 10n;
    for (const [agreementHash, doc] of Object.entries(agreements)) {
        keyRegistered(AGREEMENT_KIND, agreementHash as Hex, pinText(canonicalize(doc)), block++);
    }
    const designHash = processDesignHashOf(processDesign);
    keyRegistered(PROCESS_DESIGN_KIND, designHash, pinText(canonicalize(processDesign)), block++);
    return designHash;
}
