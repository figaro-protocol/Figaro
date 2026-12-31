/**
 * `/data/explore` as a test renders it over the graph corpus's network
 * (`./graphCorpusNet`): the contracts of `./parties`, a gateway that serves no
 * content, the page's address with `params.current` as its query, and a
 * connected chain client. Import it above the module under test:
 *
 *     import { params } from "../support/explorerPage";
 *
 * The process designs the registry read answers stay each test's own.
 */
import { vi } from "vitest";
import "./partyContractsResolved";

const { params } = vi.hoisted(() => ({ params: { current: new URLSearchParams() } }));
export { params };

// The gateway serves no content: every row stays a fingerprint, and a count is
// the count of events.
vi.mock("@/lib/core/witnessContent", () => ({ fetchWitnessContent: async () => null }));
vi.mock("next/navigation", async () => (await import("./navigationMock")).navigationMock("/data/explore", () => params.current));
vi.mock("wagmi", async () => {
    const { CLIENT } = await import("./graphCorpusNet");
    return (await import("./wagmiMock")).wagmiMock({ client: () => CLIENT });
});
