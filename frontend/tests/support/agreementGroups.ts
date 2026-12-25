/**
 * The checkout's agreement groups of a hydrated design that binds no
 * co-seller and reads no catalog, and one clause's row among them.
 *
 *     import { groupsOf, rowOf } from "../support/agreementGroups";
 */
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import { hydrateAuthored } from "../lib/primeClauseSpecs";
import { deriveAgreementGroups } from "@/lib/checkout/checkoutDerivations";

/** The lead seller `groupsOf` reads the groups for. */
export const LEAD = "0x1111111111111111111111111111111111111111" as const;

/** The groups `deriveAgreementGroups` reads from `hydratedProcessDesign`, the lead seller a made-up address. */
export const groupsOf = (hydratedProcessDesign: HydratedProcessDesign) =>
    deriveAgreementGroups({
        pickedProcessDesign: { hydratedProcessDesign, coSellerBindings: [] },
        leadAddress: LEAD,
        sellerCatalogs: [] as never,
    });

/** `groupsOf` an authored design, hydrated with no composition. */
export const groupsFor = (authored: Record<string, unknown>) => groupsOf(hydrateAuthored(authored, { compose: false }));

/** The row of the clause `clauseKey` in the group `key`. */
export const rowOf = (groups: ReturnType<typeof groupsOf>, key: string, clauseKey: string) =>
    groups.find((g) => g.key === key)?.clauses.find((c) => c.clauseKey === clauseKey);
