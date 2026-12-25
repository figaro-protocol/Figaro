/**
 * /evidence-display reads what its link names, and says so when that is not
 * this site's own deployment.
 *
 * The page is the reader a forum embeds: its link names the RPC, the core,
 * the coordinator and the first block. A link can name a node that answers
 * anything, so the page names the RPC's origin on every render, and warns
 * whenever the RPC, the chain or the core is not the site's own. A link that
 * names one chain while its RPC answers for another is refused with both ids.
 * The read itself never enters the site's shared event cache
 * (`tests/lib/processTimelineOutsideRpc.test.ts`).
 *
 * Proves: the warning shows for an outside RPC, an outside core and an
 * outside chain, and not for the site's own triple; the RPC origin is printed;
 * a chain mismatch shows no timeline; each row names the chain and the
 * contract whose log it is, on both paths. Does not prove: that the RPC the link
 * names answers truly, which nothing on the page can check.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROCESS } from "../support/parties";
import { render, screen, waitFor } from "@testing-library/react";
import type { ProcessTimeline } from "@/lib/data/audit/processTimeline";

const m = vi.hoisted(() => {
    process.env.NEXT_PUBLIC_FIGARO_CORE = "0x00000000000000000000000000000000000c0e01";
    return {
        params: new URLSearchParams(), timeline: null as unknown as ProcessTimeline,
        /** What the read of a link does in place of answering: nothing, a throw, or a wait on `held`. */
        read: "answers" as "answers" | "fails" | "held",
        held: Promise.resolve(),
    };
});

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/evidence-display", () => m.params));
vi.mock("@/lib/data/audit/processTimeline", () => ({
    buildProcessTimeline: async () => {
        if (m.read === "fails") throw new Error("the node did not answer");
        const answer = m.timeline;
        if (m.read === "held") await m.held;
        return answer;
    },
}));

import EvidenceDisplayPage from "@/app/(app)/evidence-display/page";
import { CONTRACTS } from "@/lib/core/contracts";
import { activeChain } from "@/lib/shared/chains";
import { pageRpcUrl as namedPageRpcUrl } from "@/lib/shared/publicClient";

// The local chain's endpoint is the project's own definition of it, so the page always has one here.
if (!namedPageRpcUrl) throw new Error("the page names no endpoint on the local chain");
const pageRpcUrl: string = namedPageRpcUrl;

const OUTSIDE_RPC = "https://rpc.outside.example";
const OUTSIDE_CORE = "0x00000000000000000000000000000000000ffe01";

function timeline(over: Partial<ProcessTimeline> = {}): ProcessTimeline {
    return {
        processId: PROCESS,
        chainId: activeChain.id,
        coreAddress: CONTRACTS.core,
        coordinatorAddress: null,
        batchVerifierAddress: null,
        scannedFromBlock: 0n,
        generatedAt: "2000-01-01T00:00:00.000Z",
        events: [],
        participants: [],
        missing: [],
        summary: { orderCount: 0, resolvedCount: 0, totalPayment: "0", totalSellerPayout: "0", totalBuyerPayout: "0" },
        ...over,
    } as unknown as ProcessTimeline;
}

function link(params: Record<string, string>) {
    m.params = new URLSearchParams({ processId: PROCESS, ...params });
}

async function rendered() {
    render(<EvidenceDisplayPage />);
    await waitFor(() => expect(screen.queryByText(/Loading process timeline/)).toBeNull());
}

describe("/evidence-display names what its link chose", () => {
    beforeEach(() => {
        m.timeline = timeline();
    });

    it("the site's own RPC, chain and core: the origin is named and no warning shows", async () => {
        link({ arbitrableJsonRpcUrl: pageRpcUrl });
        await rendered();
        expect(screen.getByText(`rpc: ${new URL(pageRpcUrl).origin}`)).toBeInTheDocument();
        expect(screen.queryByTestId("evidence-outside-deployment")).toBeNull();
    });

    it("an RPC the link chose: the warning names its origin", async () => {
        link({ arbitrableJsonRpcUrl: OUTSIDE_RPC });
        await rendered();
        expect(screen.getByTestId("evidence-outside-deployment")).toHaveTextContent(`The link chose what this page reads (${OUTSIDE_RPC})`);
    });

    it("the site's RPC with another core: the warning shows", async () => {
        m.timeline = timeline({ coreAddress: OUTSIDE_CORE as `0x${string}` });
        link({ arbitrableJsonRpcUrl: pageRpcUrl, coreAddress: OUTSIDE_CORE });
        await rendered();
        expect(screen.getByTestId("evidence-outside-deployment")).toBeInTheDocument();
    });

    it("the site's RPC answering for another chain: the warning shows", async () => {
        m.timeline = timeline({ chainId: activeChain.id + 1 });
        link({ arbitrableJsonRpcUrl: pageRpcUrl });
        await rendered();
        expect(screen.getByTestId("evidence-outside-deployment")).toBeInTheDocument();
    });

    it("a link naming one chain while its RPC answers for another: refused with both ids, no timeline", async () => {
        m.timeline = timeline({ chainId: 5 });
        link({ arbitrableJsonRpcUrl: OUTSIDE_RPC, chainID: "7" });
        await rendered();
        expect(screen.getByText("The link names chain 7, but its RPC answers for chain 5.")).toBeInTheDocument();
        expect(screen.queryByText("Figaro Process Timeline")).toBeNull();
    });
});

// The page is one mount inside a forum's frame, and the forum may point it at
// another link: each link's state is its own read's, never the one before.
describe("/evidence-display reads each link it is given afresh", () => {
    const OTHER = `0x${"0b".repeat(32)}`;
    beforeEach(() => {
        m.timeline = timeline();
        m.read = "answers";
    });

    it("a link read after one whose read failed shows its timeline, not the first link's failure", async () => {
        m.read = "fails";
        link({ arbitrableJsonRpcUrl: pageRpcUrl });
        const view = render(<EvidenceDisplayPage />);
        await screen.findByTestId("evidence-read-failed");

        m.read = "answers";
        m.timeline = timeline({ processId: OTHER as `0x${string}` });
        m.params = new URLSearchParams({ processId: OTHER, arbitrableJsonRpcUrl: pageRpcUrl });
        view.rerender(<EvidenceDisplayPage />);
        expect(await screen.findByText(`process: ${OTHER}`)).toBeInTheDocument();
        expect(screen.queryByTestId("evidence-read-failed")).toBeNull();
    });

    it("a link read after one that was refused for its chain shows its timeline, not the refusal", async () => {
        m.timeline = timeline({ chainId: 5 });
        link({ arbitrableJsonRpcUrl: OUTSIDE_RPC, chainID: "7" });
        const view = render(<EvidenceDisplayPage />);
        await screen.findByText("The link names chain 7, but its RPC answers for chain 5.");

        m.timeline = timeline({ chainId: 7 });
        m.params = new URLSearchParams({ processId: OTHER, arbitrableJsonRpcUrl: OUTSIDE_RPC, chainID: "7" });
        view.rerender(<EvidenceDisplayPage />);
        expect(await screen.findByText("Figaro Process Timeline")).toBeInTheDocument();
        expect(screen.queryByText(/The link names chain 7/)).toBeNull();
    });

    it("while a second link is read the page is loading, and the first link's timeline is not shown for it", async () => {
        link({ arbitrableJsonRpcUrl: pageRpcUrl });
        const view = render(<EvidenceDisplayPage />);
        await screen.findByText(`process: ${PROCESS}`);

        let release = () => {};
        m.held = new Promise<void>((resolve) => { release = resolve; });
        m.read = "held";
        m.timeline = timeline({ processId: OTHER as `0x${string}` });
        m.params = new URLSearchParams({ processId: OTHER, arbitrableJsonRpcUrl: pageRpcUrl });
        view.rerender(<EvidenceDisplayPage />);
        expect(screen.getByText(/Loading process timeline/)).toBeInTheDocument();
        expect(screen.queryByText(`process: ${PROCESS}`)).toBeNull();
        release();
        expect(await screen.findByText(`process: ${OTHER}`)).toBeInTheDocument();
    });
});

describe("/evidence-display labels each row with what backs it", () => {
    const COORDINATOR = "0x00000000000000000000000000000000000c0a01";
    const VERIFIER = "0x00000000000000000000000000000000000ba701";
    const row = (eventName: string, universe: "direct" | "batch", n: number) => ({
        label: eventName, blockNumber: BigInt(n), timestamp: n, iso: "2000-01-01T00:00:00.000Z",
        txHash: `0x${String(n).padStart(64, "0")}`, orderHash: `0x${"0a".repeat(32)}`,
        eventName, universe, details: {},
    });

    it("names the chain and the contract whose log each row is, on both paths", async () => {
        m.timeline = timeline({
            coordinatorAddress: COORDINATOR,
            batchVerifierAddress: VERIFIER,
            events: [
                row("OrderCommitted", "direct", 1),
                row("Attestation", "direct", 2),
                row("OrderResolved", "direct", 3),
                row("Attestation", "batch", 4),
            ],
        } as Partial<ProcessTimeline>);
        link({ arbitrableJsonRpcUrl: pageRpcUrl });
        await rendered();
        const labels = screen.getAllByTestId("evidence-event-backing");
        expect(labels).toHaveLength(4);
        for (const label of labels) expect(label).toHaveAttribute("data-backing", "chain");
        expect(labels[0]).toHaveTextContent("Backed by the chain: the OrderCommitted log of FigaroCore");
        expect(labels[1]).toHaveTextContent("Backed by the chain: the Attestation log of AttestationCoordinator");
        expect(labels[2]).toHaveTextContent("Backed by the chain: the OrderResolved log of FigaroCore");
        expect(labels[3]).toHaveTextContent("Backed by the chain: the Attestation log of FigaroBatchVerifier");
        expect(screen.queryByText(/emitted by FigaroCore at/)).toBeNull();
    });
});
