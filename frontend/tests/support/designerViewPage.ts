/**
 * The designer view page (`/processes/designer/view`) with everything around the
 * read under test stood in: the route, the key registry address, the publish
 * hook, and the panels the view never needs. The process registry, the
 * withdrawal and the withdraw gate answer from `view`, which a test sets:
 * one live registration by `AUTHOR` of the pinned "Point of sale" document,
 * an open gate and a withdrawal spy unless it says otherwise. A test file
 * adds its own wallet, its own `bindings` read and its own canvas.
 */
import { vi } from "vitest";
import { deriveProcessDesignSlug } from "@figaro-protocol/sdk";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import "./designerCanvasNoSurfaces";

vi.mock("next/navigation", async () => (await import("./navigationMock")).navigationMock("/processes/designer/view"));
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("./registryNet")).keyRegistryAt(await importOriginal<typeof import("@/lib/registries/contracts")>(), "0x3333333333333333333333333333333333333333"));
vi.mock("@/lib/designer/processDesignToDraft", () => ({ processDesignToOrders: () => [] }));
vi.mock("@/lib/designer/publishProcessDesign", () => ({ usePublishProcessDesign: () => ({ publish: vi.fn() }) }));
vi.mock("@/app/(tools)/processes/designer/_components/ProcessDesignIdentity", () => ({ ProcessDesignIdentity: () => null }));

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

/** The row the list of keys answers for the design: `author`'s live registration, or one whose stake is withdrawn. */
export const bindingOf = (author: string = AUTHOR, withdrawn = false) => [author, 1n, withdrawn, "ipfs://a"];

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
    /** The withdrawal request the page's button sends while the stake stands. */
    withdraw: vi.fn(),
    /** The requested stake the list of keys holds: none, so a withdrawn entry reads as paid. */
    release: { status: "present", value: { releaseAt: 0n, due: false } } as unknown,
    /** The claim the page's button sends once the stake is requested. */
    claim: vi.fn(),
};

vi.mock("@/lib/registries/useProcessDesignRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessDesignRegistry")>()),
    usePublishedProcessDesigns: () => view.published,
    fetchHydratedProcessDesign: async () => view.hydrate ? view.hydrate() : ({ processDesign: { name: "Point of sale", agreements: [], ...view.doc }, agreements: {} }),
}));
vi.mock("@/lib/registries/useWithdrawStake", () => ({
    useWithdrawProcessDesign: () => ({ requestWithdrawal: view.withdraw }),
    useStakeClaim: () => ({ release: view.release, claim: view.claim, refetch: () => undefined }),
}));
vi.mock("@/lib/registries/withdrawGate", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/withdrawGate")>()),
    useWithdrawGate: () => ({ gate: view.gate }),
}));
