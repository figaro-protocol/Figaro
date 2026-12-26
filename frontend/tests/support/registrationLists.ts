/**
 * The four registration lists of one address, for the tests that run each of
 * them through the same cases. It registers no stand-in: a test file's `vi.mock`
 * calls are hoisted above the components it imports.
 */
import { ClausesList } from "@/app/(tools)/processes/designer/_components/ClausesList";
import { PublishedList } from "@/app/(tools)/processes/designer/_components/PublishedList";
import { RegisteredAgreementsReclaim } from "@/app/(tools)/processes/designer/_components/RegisteredAgreementsReclaim";
import { RegisteredClausesReclaim } from "@/app/(tools)/clauses/register/_components/RegisteredClausesReclaim";
import { REGISTRATION_KEY as KEY } from "./parties";

/** Each list: its component, its test-id prefix, its row's test id, its reclaim control's test id, its public list. */
export const LISTS = [
    ["ClausesList", ClausesList, "clauses", `clause-row-${KEY}`, null, "/registries?family=clauses"],
    ["PublishedList", PublishedList, "published", "published-row-point-of-sale", null, "/registries?family=process-designs"],
    ["RegisteredAgreementsReclaim", RegisteredAgreementsReclaim, "agreements-reclaim", `agreement-reclaim-row-${KEY}`, "agreement-withdraw-button", "/registries?family=agreements"],
    ["RegisteredClausesReclaim", RegisteredClausesReclaim, "clauses-reclaim", `clause-reclaim-row-${KEY}`, "clause-withdraw-button", "/registries?family=clauses"],
] as const;
