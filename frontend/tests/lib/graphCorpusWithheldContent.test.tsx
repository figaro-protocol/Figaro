/**
 * The `/data/explore` page draws what the chain holds before the gateway has
 * answered for any attestation's content.
 *
 * Content a party withheld is never pinned, so the gateway answers for it only
 * at its own miss deadline (Kubo: 30 s), and several such misses hold every
 * connection a browser allows one host. The corpus read used to wait for all
 * of them before it drew anything, so the page showed its loading line for a
 * minute or more on a chain with withheld content.
 *
 * Here the gateway answers nothing until the test releases it. The corpus line
 * must show the chain's counts while the content is still being recovered, and
 * then the recovered count once the gateway has answered. Reverting the read to
 * one projection after recovery fails the first assertion.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/partyContractsResolved";
import "../support/noAnalyst";
import "../support/noProcessDesigns";
import { COORDINATOR, VERIFIER } from "../support/parties";
import { act, render, screen, waitFor } from "@testing-library/react";
import { attestationLog, word } from "./__fixtures__/coreLogs";
import { ATTESTED_CLAUSE as CLAUSE, batchedAttestation as withheldB, cachedGetLogsMock, CLIENT, directAttestation as withheldA } from "../support/graphCorpusNet";

const { gateway, params } = vi.hoisted(() => ({
    gateway: { release: null as null | (() => void), asked: 0, down: false },
    params: { current: new URLSearchParams("view=overlays") },
}));

// The gateway holds every read open until the test releases it, then answers
// absence: the content was withheld.
vi.mock("@/lib/core/witnessContent", () => ({
    fetchWitnessContent: () => {
        gateway.asked += 1;
        if (gateway.down) return Promise.reject(new Error("no gateway answered"));
        return new Promise((resolve) => {
            const previous = gateway.release;
            gateway.release = () => {
                previous?.();
                resolve(null);
            };
        });
    },
}));
vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/data/explore", () => params.current));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => CLIENT }));

import { DataExplorer } from "@/components/data/DataExplorer";
import { flushReads } from "../support/readStates";

describe("/data/explore draws the chain's graphs before the gateway answers for withheld content", () => {
    beforeEach(() => {
        cachedGetLogsMock.mockReset();
        gateway.release = null;
        gateway.asked = 0;
        gateway.down = false;
        cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) => {
            if (opts.eventName !== "Attestation") return [];
            const address = opts.address.toLowerCase();
            if (address === COORDINATOR) return [withheldA];
            if (address === VERIFIER) return [withheldB];
            return [];
        });
    });

    it("shows the corpus line while every content read is still open, then the recovered count", async () => {
        render(<DataExplorer />);

        // Every content read is open, and the chain's counts are already drawn.
        await waitFor(() => expect(gateway.asked).toBe(2));
        const drawn = await screen.findByTestId("corpus-line");
        expect(drawn.textContent).toMatch(/2 attestations across 1 clause family/);
        expect(drawn.textContent).toMatch(/recovering the substance of the 2 most recent…/);
        expect(screen.queryByTestId("corpus-loading")).toBeNull();
        expect(screen.getByTestId(`overlay-row-${CLAUSE}`).textContent).toMatch(/2 attestations · 1 process/);

        // The gateway answers absence for both: the line states what was recovered.
        await act(async () => {
            gateway.release?.();
            await flushReads();
        });
        await waitFor(() => expect(screen.getByTestId("corpus-line").textContent).toMatch(/substance recovered for 0 of the 2 most recent\./));
        expect(screen.getByTestId("corpus-line").textContent).toMatch(/2 attestations across 1 clause family/);
    });

    it("says how many contents no gateway answered for, and reads those again", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            gateway.down = true;
            render(<DataExplorer />);
            await waitFor(() => expect(screen.getByTestId("corpus-line").textContent)
                .toMatch(/substance recovered for 0 of the 2 most recent\. No gateway answered for 2, which are read again\./));
            gateway.down = false;
            await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
            await waitFor(() => expect(gateway.asked).toBe(4));
            await act(async () => { gateway.release?.(); await flushReads(); });
            await waitFor(() => expect(screen.getByTestId("corpus-line").textContent).not.toMatch(/No gateway answered/));
        } finally {
            vi.useRealTimers();
        }
    });

    it("holds at most eight content reads open at once, and still asks for every one", async () => {
        const many = Array.from({ length: 20 }, (_, i) => attestationLog({
            ...(withheldA.args as Parameters<typeof attestationLog>[0]), address: COORDINATOR, blockNumber: BigInt(10 + i), contentRef: word(0x500 + i),
        }));
        cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) =>
            (opts.eventName === "Attestation" && opts.address.toLowerCase() === COORDINATOR ? many : []));

        render(<DataExplorer />);

        await waitFor(() => expect(gateway.asked).toBe(8));
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(gateway.asked).toBe(8);
        for (const asked of [16, 20]) {
            await act(async () => { gateway.release?.(); await flushReads(); });
            await waitFor(() => expect(gateway.asked).toBe(asked));
        }
        await act(async () => { gateway.release?.(); await flushReads(); });
        await waitFor(() => expect(screen.getByTestId("corpus-line").textContent).toMatch(/substance recovered for 0 of the 20 most recent\./));
    });
});
