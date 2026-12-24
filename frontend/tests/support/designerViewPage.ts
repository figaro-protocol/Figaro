/**
 * The designer view page (`/processes/designer/view`) with everything around the
 * read under test stood in: the route, the key registry address, the publish
 * hook, and the three panels the view never needs. A test file adds its own
 * wallet, its own registry reads and its own canvas.
 */
import { vi } from "vitest";
import { deriveProcessDesignSlug } from "@/lib/shared/assembly";

vi.mock("next/navigation", async () => (await import("./navigationMock")).navigationMock("/processes/designer/view"));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getKeyRegistry: () => "0x3333333333333333333333333333333333333333",
}));
vi.mock("@/lib/designer/assemblyToDraft", () => ({ assemblyToOrders: () => [] }));
vi.mock("@/lib/designer/publishAssembly", () => ({ usePublishAssembly: () => ({ publish: vi.fn() }) }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyIdentity", () => ({ AssemblyIdentity: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AgreementDrawer", () => ({ AgreementDrawer: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyTermsPanel", () => ({ AssemblyTermsPanel: () => null }));

/** The published process design the page opens, and the slug its hash derives. */
export const HASH = `0x${"ab".repeat(32)}` as const;
export const SLUG = deriveProcessDesignSlug(HASH);

/** What `usePublishedAssemblies` answers: the one registration, live, by `author`. */
export const publishedBy = (author: string) => ({
    read: { status: "present", value: [{ slug: SLUG, processDesignHash: HASH, contentURI: "ipfs://a", registeredBy: author, stakeWithdrawn: false }] },
    refetch: () => undefined,
});
