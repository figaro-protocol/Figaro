/**
 * The designer view page (`/processes/designer/view`) with everything around the
 * read under test stood in: the route, the key registry address, the publish
 * hook, and the three panels the view never needs. The process registry, the
 * withdrawal and the withdraw gate answer from `view`, which a test sets:
 * one live registration by `AUTHOR` of the pinned "Point of sale" document,
 * an open gate and a withdrawal spy unless it says otherwise. A test file
 * adds its own wallet, its own `bindings` read and its own canvas.
 */
import { vi } from "vitest";
import { deriveProcessDesignSlug } from "@/lib/shared/processDesign";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

vi.mock("next/navigation", async () => (await import("./navigationMock")).navigationMock("/processes/designer/view"));
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("./registryNet")).keyRegistryAt(await importOriginal<typeof import("@/lib/registries/contracts")>(), "0x3333333333333333333333333333333333333333"));
vi.mock("@/lib/designer/processDesignToDraft", () => ({ processDesignToOrders: () => [] }));
vi.mock("@/lib/designer/publishProcessDesign", () => ({ usePublishProcessDesign: () => ({ publish: vi.fn() }) }));
vi.mock("@/app/(tools)/processes/designer/_components/ProcessDesignIdentity", () => ({ ProcessDesignIdentity: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AgreementDrawer", () => ({ AgreementDrawer: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/ProcessDesignClausesPanel", () => ({ ProcessDesignClausesPanel: () => null }));

/** The published process design the page opens, and the slug its hash derives. */
export const HASH = `0x${"ab".repeat(32)}` as const;
export const SLUG = deriveProcessDesignSlug(HASH);

/** What `usePublishedProcessDesigns` answers: the one registration, live, by `author`, of `HASH` unless another hash is given. */
export const publishedBy = (author: string, processDesignHash: `0x${string}` = HASH) => ({
    read: { status: "present", value: [{ slug: deriveProcessDesignSlug(processDesignHash), processDesignHash, contentURI: "ipfs://a", registeredBy: author, stakeWithdrawn: false }] },
    refetch: () => undefined,
});

/** The account that registered the process design. */
export const AUTHOR = ANVIL_ACCOUNTS[1];

/** What the page reads beside the list of keys; a test replaces a field and puts it back. */
export const view = {
    /** What `usePublishedProcessDesigns` answers. */
    published: publishedBy(AUTHOR) as unknown,
    /** Fields the pinned document holds beside its name and its agreements. */
    doc: {} as Record<string, unknown>,
    /** The read of the design's document and its agreements, when a test runs
     *  its own in place of the "Point of sale" answer. */
    hydrate: null as null | (() => Promise<unknown>),
    /** The withdraw gate: open, nothing in flight, nothing unverified. */
    gate: { status: "present", value: { canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 } } as unknown,
    /** The reclaim the page's button calls. */
    withdraw: vi.fn(),
};

vi.mock("@/lib/registries/useProcessDesignRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessDesignRegistry")>()),
    usePublishedProcessDesigns: () => view.published,
    fetchHydratedProcessDesign: async () => view.hydrate ? view.hydrate() : ({ processDesign: { name: "Point of sale", agreements: [], ...view.doc }, agreements: {} }),
}));
vi.mock("@/lib/registries/useWithdrawStake", () => ({ useWithdrawProcessDesign: () => ({ withdraw: view.withdraw }) }));
vi.mock("@/lib/registries/withdrawGate", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/withdrawGate")>()),
    useWithdrawGate: () => ({ gate: view.gate }),
}));
