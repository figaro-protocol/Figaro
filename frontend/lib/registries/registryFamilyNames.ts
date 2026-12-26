import type { RegistryFamily } from "@/lib/registries/explorer";

/**
 * What each registry family is called: as a title (a tab, a breadcrumb), and
 * in running text for one registration and for several. The one table for the
 * components and the breadcrumb that name a family.
 */
export const REGISTRY_FAMILY_NAMES: Record<RegistryFamily, { title: string; singular: string; plural: string }> = {
    clauses: { title: "Clauses", singular: "clause", plural: "clauses" },
    agreements: { title: "Agreements", singular: "agreement", plural: "agreements" },
    "process-designs": { title: "Process designs", singular: "process design", plural: "process designs" },
    members: { title: "Members", singular: "member", plural: "members" },
};
