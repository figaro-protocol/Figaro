/**
 * The page's own public client, set by the test before each read: the event
 * cache takes no client from a caller and reads through the page's, so a test
 * of it names the client here. Import it right after vitest, above the module
 * under test:
 *
 *     import { page } from "../support/pageClient";
 *
 *     page.client = endpoint.client;
 *
 * Every other export of `@/lib/shared/publicClient` stays the site's own.
 */
import { vi } from "vitest";

export const page = { client: null as unknown };

vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    get publicClient() {
        return page.client;
    },
}));
