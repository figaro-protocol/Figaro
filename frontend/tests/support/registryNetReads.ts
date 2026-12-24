/**
 * `./registryNet` standing in for the three modules the registry reads go
 * through besides the event cache: the registries' addresses, the public
 * client that reads the list of keys, and the IPFS service that serves what
 * was pinned. Import it above the module under test; a test stands in for the
 * event cache itself, with `logReads()`.
 */
import { vi } from "vitest";

vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("./registryNet")).registryContracts(await importOriginal<typeof import("@/lib/registries/contracts")>()));
vi.mock("@/lib/shared/publicClient", async () => (await import("./registryNet")).bindingsClient());
vi.mock("@/lib/shared/ipfsService", async (importOriginal) =>
    (await import("./registryNet")).pinnedDocuments(await importOriginal<typeof import("@/lib/shared/ipfsService")>()));
