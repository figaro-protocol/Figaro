/**
 * `CommitmentSharePanel` as the buyer sees it after signing: the buyer's
 * wallet is connected with no wallet client, the Core is `CORE`, the handoff
 * services are empty, and a kept sent copy is recorded, not stored. The two
 * parties are Anvil accounts, in lower case: the seller's published key is
 * signed by its own account. A test file states the seller's profile read,
 * the QR encoder and the share itself.
 */
import { vi } from "vitest";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { CORE } from "./parties";

export const BUYER = ANVIL_ACCOUNTS[1].toLowerCase() as `0x${string}`;
export const SELLER = ANVIL_ACCOUNTS[2].toLowerCase() as `0x${string}`;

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
