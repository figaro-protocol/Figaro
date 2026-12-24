/**
 * `CommitmentSharePanel` as the buyer sees it after signing: the buyer's
 * wallet is connected with no wallet client, the Core is `CORE`, the handoff
 * services are empty, and a kept sent copy is recorded, not stored. The two
 * parties are Anvil accounts, in lower case: the seller's published key is
 * signed by its own account. The seller's profile read answers what
 * `sharePanel.profile` says, with a key unless a test says otherwise, and the
 * QR encoder records what it encodes in `sharePanel.encoded`. A test file
 * states the share itself.
 */
import { vi } from "vitest";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { CORE } from "./parties";
import type { ProfileRead } from "./signedSealingKey";

export const BUYER = ANVIL_ACCOUNTS[1].toLowerCase() as `0x${string}`;
export const SELLER = ANVIL_ACCOUNTS[2].toLowerCase() as `0x${string}`;

const SELLER_KEY = generateOrderKeypair();

export const sharePanel = {
    /** What the seller's profile read answers. */
    profile: "with-key" as ProfileRead,
    /** The texts the QR encoder was handed. */
    encoded: [] as string[],
};

vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) =>
    (await import("./signedSealingKey")).memberProfileUriMock(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>(), () => sharePanel.profile));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) =>
    (await import("./signedSealingKey")).memberProfileMock(await importOriginal<typeof import("@/lib/registries/profileFetcher")>(),
        () => ({ member: SELLER, name: "Seller A1", key: SELLER_KEY.publicKeyHex, read: sharePanel.profile })));
vi.mock("qrcode", () => ({ toDataURL: async (text: string) => { sharePanel.encoded.push(text); return "data:image/png;base64,"; } }));

vi.mock("wagmi", async () => (await import("./wagmiMock")).wagmiMock({ address: () => BUYER }, {
    useWalletClient: () => ({ data: null }),
}));
// The order hash the panel keys the order by needs a core domain.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("./contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: CORE }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({
    useRuntimeServices: () => ({ handoffMessaging: {}, evidenceTransport: {} }),
}));
vi.mock("@/lib/checkout/signedUnsentOrders", () => ({ keepSentOrder: vi.fn() }));
