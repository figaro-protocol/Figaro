/**
 * The write hooks of the members registry, run down to the wallet's send: the
 * registry the deployment names, a connected wallet, a public client that
 * answers the registry's two reads and passes every simulation, and a pinning
 * node that answers one address and keeps each profile it was handed. Import
 * it above the module under test; it sets the registry's address as the site
 * reads it on load, and resets the record before each test.
 *
 * `w` is the record a test reads and changes: the wallet's send (`write`), the
 * client, whether the wallet is registered, and the profiles pinned.
 */
import { beforeEach, vi, type Mock } from "vitest";
import { CONFIGURED_MEMBERS_REGISTRY, MEMBER_WALLET, TX, membersRegistryClient, publishingIpfsMock } from "./writeSiteMock";
import { wagmiMock, writeHooks } from "./wagmiMock";

process.env.NEXT_PUBLIC_MEMBERS_REGISTRY = CONFIGURED_MEMBERS_REGISTRY;

/** The stake the registry answers. */
export const STAKE = 10n ** 16n;

interface RegistryWrites {
    registered: boolean;
    client: Record<string, unknown>;
    write: Mock<(call: Record<string, unknown>) => Promise<unknown>>;
    profilePins: Record<string, unknown>[];
}
const freshRecord = (): RegistryWrites => ({
    registered: false,
    client: membersRegistryClient(() => w.registered, STAKE),
    write: vi.fn(async (_call: Record<string, unknown>): Promise<unknown> => TX),
    profilePins: [],
});
export const w: RegistryWrites & { wallet: `0x${string}` } = { wallet: MEMBER_WALLET, ...freshRecord() };

vi.mock("wagmi", () => wagmiMock({ address: () => w.wallet, client: () => w.client }, writeHooks(() => w.write)));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) =>
    publishingIpfsMock(await importOriginal<typeof import("@/lib/shared/ipfsService")>(), (doc) => { w.profilePins.push(doc); }));

beforeEach(() => { Object.assign(w, freshRecord()); });
