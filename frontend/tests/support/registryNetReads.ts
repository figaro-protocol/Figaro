/**
 * `./registryNet` standing in for two of the modules the registry reads go
 * through besides the event cache: the public client that reads the list of
 * keys, and the IPFS service that serves what was pinned. Import it above the
 * module under test; a test stands in for the event cache itself, with
 * `logReads()`, and for the registries' addresses, with `registryContracts`
 * over `@/lib/core/contracts`.
 */
import { vi } from "vitest";

vi.mock("@/lib/shared/publicClient", async () => (await import("./registryNet")).bindingsClient());
vi.mock("@/lib/shared/ipfsService", async (importOriginal) =>
    (await import("./registryNet")).pinnedDocuments(await importOriginal<typeof import("@/lib/shared/ipfsService")>()));
