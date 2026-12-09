/**
 * The member pages over a network read that fails or is still in flight
 * (docs/OPEN_WORLD.md § 1 "No fallbacks — absence is the representation").
 *
 * The edit pages under /members/edit/ read the wallet's registration from
 * `MembersRegistry`, then its profile document from IPFS, through
 * `useMemberProfileEditor`. Either read failing leaves the page with the one
 * line that says the network could not be read, and nothing else: no form (a
 * blind save would overwrite what the read would have shown). A document that
 * comes back with nothing usable leaves the page with no text at all. A read
 * in flight shows the wait line.
 *
 * The wizard steps under /members/ that read the process registry show the
 * registry's process designs as rows. A failed read shows the line that says
 * the network could not be read, no stand-in row, and a save that is
 * disabled; so do their edit twins. A read that resolved empty shows no row
 * and no line about the network.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { FAILED, PENDING, present } from "@/lib/shared/networkRead";

const WALLET = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;

const m = vi.hoisted(() => ({
    /** Whether a wallet is connected; the read-state cases run connected. */
    connected: true,
    registration: undefined as unknown,
    profile: (async () => null) as () => Promise<unknown>,
    choices: undefined as unknown,
    /** The registered catalogs' own read; where a test sets none, it answers as the choices do. */
    catalogs: undefined as unknown,
    catalog: (async () => null) as () => Promise<unknown>,
    onboarding: {
        state: {},
        loaded: true,
        subject: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
        update: () => undefined,
    },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined }) }));
vi.mock("wagmi", () => ({
    useAccount: () => (m.connected ? { address: WALLET, isConnected: true } : { address: undefined, isConnected: false }),
    useChainId: () => 31337,
    usePublicClient: () => undefined,
    useReadContract: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => () => undefined }));
vi.mock("@/lib/registries/useMembersRegistry", () => ({
    useMemberProfile: () => ({ read: m.registration }),
    useUpdateProfile: () => ({ updateProfile: async () => undefined, isPending: false, isConfirming: false, isSuccess: false, error: null, hash: undefined }),
}));
vi.mock("@/lib/registries/profileFetcher", () => ({ fetchMemberProfile: () => m.profile() }));
vi.mock("@/lib/registries/catalogFetcher", () => ({ fetchMemberCatalog: () => m.catalog() }));
vi.mock("@/lib/registries/onboardingState", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/onboardingState")>()),
    useOnboardingState: () => m.onboarding,
}));
vi.mock("@/lib/registries/assemblyChoices", () => ({ useAssemblyChoices: () => ({ read: m.choices }) }));
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => ({ read: m.catalogs ?? m.choices }) }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 0, loaded: true }) }));

import { MemberEditProfile } from "@/components/members/MemberEditProfile";
import { MemberEditAgents } from "@/components/members/MemberEditAgents";
import { MemberEditBuyer } from "@/components/members/MemberEditBuyer";
import { MemberEditAssemblies } from "@/components/members/MemberEditAssemblies";
import { MemberEditCatalog } from "@/components/members/MemberEditCatalog";
import { OnboardingBuyerForm } from "@/components/members/OnboardingBuyerForm";
import { OnboardingCatalogForm } from "@/components/members/OnboardingCatalogForm";
import { OnboardingAssembliesForm } from "@/components/members/OnboardingAssembliesForm";
import EditIdentityPage from "@/app/(app)/members/edit/identity/page";
import EditAgentsPage from "@/app/(app)/members/edit/agents/page";
import EditBuyerPage from "@/app/(app)/members/edit/buyer/page";
import EditProcessesPage from "@/app/(app)/members/edit/processes/page";
import EditCatalogPage from "@/app/(app)/members/edit/catalog/page";
import BuyerStepPage from "@/app/(app)/members/buyer/page";
import ProcessesStepPage from "@/app/(app)/members/processes/page";
import AgentsStepPage from "@/app/(app)/members/agents/page";
import EndpointsStepPage from "@/app/(app)/members/endpoints/page";
import IdentityStepPage from "@/app/(app)/members/identity/page";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";

/** Words a page may not show in a read's place when the read failed or came back empty. */
const ERROR_TEXT = /\bfail(s|ed|ure)?\b|\berror\b|could ?n[o']t|unavailable|unable|unreachable/i;

/** The one line a page shows in the place of a failed read. */
const NOTICE = "The network could not be read for this profile, so nothing is shown here.";

const REGISTERED = present({ registered: true, metadataURI: "ipfs://QmProfile", registeredBlock: 1n });

async function flush() {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

const EDIT_PAGES = [
    ["/members/edit/identity", MemberEditProfile],
    ["/members/edit/agents", MemberEditAgents],
    ["/members/edit/buyer", MemberEditBuyer],
    ["/members/edit/processes", MemberEditAssemblies],
    ["/members/edit/catalog", MemberEditCatalog],
] as const;

describe("member edit pages: a failed read says so and shows no form", () => {
    beforeEach(() => {
        m.registration = PENDING;
        m.profile = async () => null;
        m.choices = PENDING;
    });

    it.each(EDIT_PAGES)("%s — the registration read fails: the one line, no form", async (_route, Page) => {
        m.registration = FAILED;
        const { container } = render(<Page />);
        await flush();
        expect(container.textContent).toBe(NOTICE);
        expect(container.querySelector("form")).toBeNull();
    });

    it.each(EDIT_PAGES)("%s — the profile document fails to read: the one line, no form", async (_route, Page) => {
        m.registration = REGISTERED;
        m.profile = async () => { throw new Error("fetch failed: gateway unreachable"); };
        const { container } = render(<Page />);
        await flush();
        expect(container.textContent).toBe(NOTICE);
        expect(container.querySelector("form")).toBeNull();
    });

    it.each(EDIT_PAGES)("%s — the profile document resolves empty: no text, no form", async (_route, Page) => {
        m.registration = REGISTERED;
        m.profile = async () => null;
        const { container } = render(<Page />);
        await flush();
        expect(container.textContent).toBe("");
    });

    it.each(EDIT_PAGES)("%s — the registration read is in flight: the wait line only", async (_route, Page) => {
        const { container } = render(<Page />);
        await flush();
        expect(container.textContent).toBe("Reading registry…");
    });
});

/** /members/edit/catalog reads a second document once the profile has loaded:
 *  the catalog behind the profile's `catalogURI`. Its failure leaves the page
 *  as the profile's does: the one line, no form (a blind save would clobber the
 *  catalog's items). Its read in flight shows its own wait line. */
describe("/members/edit/catalog: the registry and the profile answered, the catalog document did not", () => {
    beforeEach(() => {
        m.registration = REGISTERED;
        m.profile = async () => ({ name: "Kitchen", subjectAddress: WALLET, catalogURI: "ipfs://QmCatalog" });
    });

    it("the catalog document loads: the editor renders past the gate (the read reaches the page)", async () => {
        m.catalog = async () => ({ subjectAddress: WALLET, items: [], version: "1.0.0" });
        const { container } = render(<MemberEditCatalog />);
        await flush();
        expect(container.textContent).not.toBe("");
        expect(container.textContent).not.toMatch(/Fetching catalog from IPFS…|Reading registry…/);
    });

    it("the catalog document fails to read: the one line, no form", async () => {
        m.catalog = async () => { throw new Error("fetch failed: gateway unreachable"); };
        const { container } = render(<MemberEditCatalog />);
        await flush();
        expect(container.textContent).toBe(NOTICE);
        expect(container.querySelector("form")).toBeNull();
    });

    it("the catalog document resolves empty: no text, no form", async () => {
        m.catalog = async () => null;
        const { container } = render(<MemberEditCatalog />);
        await flush();
        expect(container.textContent).toBe("");
        expect(container.querySelector("form")).toBeNull();
    });

    it("the catalog document is in flight: its wait line only", async () => {
        m.catalog = () => new Promise(() => undefined);
        const { container } = render(<MemberEditCatalog />);
        await flush();
        expect(container.textContent).toBe("Fetching catalog from IPFS…");
    });
});

/** Each step, and the selector of what it shows from the read: an assembly
 *  row, or (the catalog step) the item fields the bound assemblies' clauses ask for. */
const WIZARD_STEPS = [
    ["/members/buyer", OnboardingBuyerForm, '[data-testid^="buyer-assembly-"]'],
    ["/members/catalog", OnboardingCatalogForm, '[data-testid$="-clauses"]'],
    ["/members/processes", OnboardingAssembliesForm, '[data-testid^="seller-assembly-"]'],
] as const;

/** The line each wizard step shows in place of its rows when the read failed. */
const STEP_NOTICE = "The network could not be read for the published process designs, so nothing is shown here.";

/** The draft every step reads; the catalog step asks for a default token first. */
const WITH_TOKEN = { profile: { defaultTokenAddress: "0x0000000000000000000000000000000000000d01" } };

function submitButton(container: HTMLElement): HTMLButtonElement {
    const button = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!button) throw new Error("the step renders no submit button");
    return button;
}

describe("member wizard steps: the assembly-registry read shows no row it did not read", () => {
    beforeEach(() => { m.onboarding = { ...m.onboarding, state: WITH_TOKEN }; });
    afterEach(() => { m.onboarding = { ...m.onboarding, state: {} }; });

    it.each(WIZARD_STEPS)("%s — the read fails: the line that says so, no stand-in row, and the save disabled", async (_route, Step, fromRead) => {
        m.choices = FAILED;
        const { container } = render(<Step />);
        await flush();
        expect(container.textContent).toContain(STEP_NOTICE);
        expect(container.querySelector(fromRead)).toBeNull();
        expect(submitButton(container)).toBeDisabled();
    });

    it.each(WIZARD_STEPS)("%s — the read resolves empty: no row, no line about the network, and the save enabled", async (_route, Step, fromRead) => {
        m.choices = present([]);
        const { container } = render(<Step />);
        await flush();
        expect(container.textContent ?? "").not.toMatch(ERROR_TEXT);
        expect(container.querySelector(fromRead)).toBeNull();
        expect(submitButton(container)).not.toBeDisabled();
    });

    it.each(WIZARD_STEPS)("%s — the read is in flight: no line about the network", async (_route, Step) => {
        m.choices = PENDING;
        const { container } = render(<Step />);
        await flush();
        expect(container.textContent ?? "").not.toContain(STEP_NOTICE);
    });
});

/** The edit twins render the same steps behind the profile gate. */
const EDIT_TWINS = [
    ["/members/edit/buyer", MemberEditBuyer],
    ["/members/edit/processes", MemberEditAssemblies],
    ["/members/edit/catalog", MemberEditCatalog],
] as const;

describe("member edit twins: the profile read, the assembly-registry read failed", () => {
    beforeEach(() => {
        m.onboarding = { ...m.onboarding, state: WITH_TOKEN };
        m.registration = REGISTERED;
        m.profile = async () => ({ name: "Kitchen", subjectAddress: WALLET, catalogURI: "ipfs://QmCatalog", ...WITH_TOKEN.profile });
        m.catalog = async () => ({ subjectAddress: WALLET, items: [], version: "1.0.0" });
    });
    afterEach(() => { m.onboarding = { ...m.onboarding, state: {} }; });

    it.each(EDIT_TWINS)("%s — the line that says so, and the save disabled", async (_route, Page) => {
        m.choices = FAILED;
        const { container } = render(<Page />);
        await flush();
        expect(container.textContent).toContain(STEP_NOTICE);
        expect(submitButton(container)).toBeDisabled();
    });
});

/** One published assembly, as the registry read answers before its document loads. */
const CHOICE = {
    slug: "asm-point-of-sale", registeredBy: WALLET, processDesignHash: `0x${"ab".repeat(32)}`, contentURI: "ipfs://a",
    blockNumber: 1n, networkTargets: [], state: "loading", name: "Point of sale", summary: null, image: null,
    agreementCount: null, clauses: null, hydratedAssembly: null, stakeWithdrawn: false,
};

/** The wizard is filled with no wallet, under an anonymous draft the first wallet to connect adopts. */
describe("member wizard steps: no wallet, the assembly-registry read present", () => {
    it.each([
        ["/members/processes", OnboardingAssembliesForm, "seller-assembly"],
        ["/members/buyer", OnboardingBuyerForm, "buyer-assembly"],
    ] as const)("no wallet, read present: %s lists the registry's assemblies, and no prompt to connect stands in for them", async (_route, Step, prefix) => {
        m.connected = false;
        m.choices = present([CHOICE]);
        // The catalogs are another read, of another shape: none registered here.
        m.catalogs = present([]);
        try {
            const { container, getByTestId } = render(<Step />);
            await flush();
            expect(getByTestId(`${prefix}-row-${CHOICE.slug}`).textContent).toMatch(/Point of sale/);
            expect(container.textContent ?? "").not.toMatch(CONNECT_PROMPT);
        } finally {
            m.connected = true;
            m.catalogs = undefined;
        }
    });
});

/**
 * The page files themselves: each wraps its view in static copy (a heading,
 * the step's frame), and the view's read states stand inside it. The copy
 * says nothing about the read.
 */
describe("the member page files hold their view's read states", () => {
    const EDIT_FILES = [
        ["/members/edit/identity", EditIdentityPage],
        ["/members/edit/agents", EditAgentsPage],
        ["/members/edit/buyer", EditBuyerPage],
        ["/members/edit/processes", EditProcessesPage],
        ["/members/edit/catalog", EditCatalogPage],
    ] as const;
    const STEP_FILES = [
        ["/members/buyer", BuyerStepPage, "buyer-assembly"],
        ["/members/processes", ProcessesStepPage, "seller-assembly"],
    ] as const;
    /** The steps that read nothing of the network before the visitor types. */
    const INPUT_FILES = [
        ["/members/agents", AgentsStepPage],
        ["/members/endpoints", EndpointsStepPage],
        ["/members/identity", IdentityStepPage],
    ] as const;

    beforeEach(() => {
        m.registration = PENDING;
        m.profile = async () => null;
        m.choices = PENDING;
        m.catalogs = undefined;
    });

    it.each(EDIT_FILES)("%s — the registration read fails: the line that says so and no form; in flight: the wait line and no such line", async (_route, Page) => {
        m.registration = FAILED;
        const failed = render(<Page />);
        await flush();
        expect(failed.container.textContent).toContain(NOTICE);
        expect(failed.container.querySelector("form")).toBeNull();
        expect(failed.container.textContent).not.toContain("Reading registry…");
        failed.unmount();

        m.registration = PENDING;
        const pending = render(<Page />);
        await flush();
        expect(pending.container.textContent).toContain("Reading registry…");
        expect(pending.container.textContent).not.toContain(NOTICE);
        expect(pending.container.querySelector("form")).toBeNull();
    });

    it.each(EDIT_FILES)("%s — the profile document resolves empty: no form, no wait line, no line about the network", async (_route, Page) => {
        m.registration = REGISTERED;
        m.profile = async () => null;
        const { container } = render(<Page />);
        await flush();
        expect(container.querySelector("form")).toBeNull();
        expect(container.textContent).not.toContain("Reading registry…");
        expect(container.textContent).not.toContain(NOTICE);
    });

    it.each(STEP_FILES)("%s — failed: the line, no row, the save disabled; empty: no row, no line; in flight: no line", async (_route, Page, prefix) => {
        m.choices = FAILED;
        const failed = render(<Page />);
        await flush();
        expect(failed.container.textContent).toContain(STEP_NOTICE);
        expect(failed.container.querySelector(`[data-testid^="${prefix}-"]`)).toBeNull();
        expect(submitButton(failed.container)).toBeDisabled();
        failed.unmount();

        m.choices = present([]);
        const empty = render(<Page />);
        await flush();
        expect(empty.container.textContent).not.toContain(STEP_NOTICE);
        expect(empty.container.querySelector(`[data-testid^="${prefix}-"]`)).toBeNull();
        expect(submitButton(empty.container)).not.toBeDisabled();
        empty.unmount();

        m.choices = PENDING;
        const pending = render(<Page />);
        await flush();
        expect(pending.container.textContent).not.toContain(STEP_NOTICE);
    });

    it.each(STEP_FILES)("%s — no wallet, the read present: the registry's process design shows, and no prompt to connect stands in for it", async (_route, Page, prefix) => {
        m.connected = false;
        m.choices = present([CHOICE]);
        m.catalogs = present([]);
        try {
            const { container, getByTestId } = render(<Page />);
            await flush();
            expect(getByTestId(`${prefix}-row-${CHOICE.slug}`).textContent).toMatch(/Point of sale/);
            expect(container.textContent ?? "").not.toMatch(CONNECT_PROMPT);
        } finally {
            m.connected = true;
        }
    });

    it.each(INPUT_FILES)("%s — reads nothing of the network: with every read failed, no line about the network and no wait line", async (_route, Page) => {
        m.registration = FAILED;
        m.choices = FAILED;
        const { container } = render(<Page />);
        await flush();
        expect(container.textContent ?? "").not.toMatch(/The network could not be read/);
        expect(container.textContent ?? "").not.toMatch(/Reading registry…|Loading/);
        expect(container.querySelector("form, input, textarea")).toBeTruthy();
    });
});
