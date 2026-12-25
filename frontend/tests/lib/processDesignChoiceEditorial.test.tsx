import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { agreementHashOf, deriveProcessDesignSlug } from "@figaro-protocol/sdk";

/**
 * The editorial projection: a process design reaches a reader as the designer's
 * NAME and SUMMARY, with the content-derived slug secondary. A list of slugs
 * and clause names is what made a mug seller bind a freight process design.
 *
 * Both come from the pinned process design and neither is invented: a process design with
 * no name is read as its slug, a process design with no prose has no summary.
 */

const publishedMock = vi.fn();
const fetchHydratedProcessDesignMock = vi.fn();
vi.mock("@/lib/registries/useProcessDesignRegistry", () => ({
    getProcessDesignLoadError: () => undefined,
    usePublishedProcessDesigns: () => publishedMock(),
    fetchHydratedProcessDesign: (...args: unknown[]) => fetchHydratedProcessDesignMock(...args),
}));

import { useProcessDesignChoices } from "@/lib/registries/processDesignChoices";
import { flushMicrotasks } from "../support/readStates";

/** One row of the published list, in the shape the registry scan builds from
 *  a `Registered` log: the slug derived from the process design hash, and the
 *  transaction that registered it. */
const PROCESS_DESIGN_HASH = `0x${"11".repeat(32)}` as const;
const EVENT = {
    slug: deriveProcessDesignSlug(PROCESS_DESIGN_HASH),
    registeredBy: `0x${"a1".repeat(20)}`,
    processDesignHash: PROCESS_DESIGN_HASH,
    contentURI: "ipfs://tmpl",
    blockNumber: 2n,
    transactionHash: `0x${"7e".repeat(32)}`,
    stakeWithdrawn: false,
};

/** One stable read reference: the hook keys its effects on its identity. */
const PUBLISHED_READ = { status: "present", value: [EVENT] };

/** The hydrated read of a process design whose agreements each bind the agreement
 *  their clauses key to. */
function hydrated(processDesign: Record<string, unknown> & { agreements: { id: string; clauses: Record<string, Record<string, unknown>> }[] }) {
    const agreements: Record<string, { clauses: Record<string, Record<string, unknown>> }> = {};
    const entries = processDesign.agreements.map((entry) => {
        const agreementHash = agreementHashOf({ clauses: entry.clauses as Record<`0x${string}`, Record<string, unknown>> });
        agreements[agreementHash.toLowerCase()] = { clauses: entry.clauses };
        return { id: entry.id, agreementHash, clauses: {} };
    });
    return { processDesign: { ...processDesign, agreements: entries }, agreements };
}

/** Render the projection over one published process design with the given document. */
async function choiceFor(processDesign: (Record<string, unknown> & { agreements: { id: string; clauses: Record<string, Record<string, unknown>> }[] }) | null) {
    fetchHydratedProcessDesignMock.mockResolvedValue(processDesign ? hydrated(processDesign) : null);
    const { result } = renderHook(() => useProcessDesignChoices());
    await flushMicrotasks();
    const r = result.current.read;
    if (r.status !== "present") throw new Error("choices not present");
    return r.value[0];
}

describe("useProcessDesignChoices — the designer's words reach the reader", () => {
    beforeEach(() => {
        publishedMock.mockReturnValue({ read: PUBLISHED_READ, refetch: vi.fn() });
        fetchHydratedProcessDesignMock.mockReset();
    });

    it("carries the process design's name and summary", async () => {
        const choice = await choiceFor({
            name: "Point of sale",
            summary: "One bonded order at the counter: buyer and seller, no process in between.",
            agreements: [{ id: "agreement-0", clauses: {} }],
        });
        expect(choice).toMatchObject({
            state: "loaded",
            name: "Point of sale",
            summary: "One bonded order at the counter: buyer and seller, no process in between.",
        });
    });

    it("falls back to the process design's description when the designer wrote only that", async () => {
        const choice = await choiceFor({
            name: "Equipment hire",
            description: "A single bonded rental, resolved in the studio's own token.",
            agreements: [],
        });
        expect(choice.summary).toBe("A single bonded rental, resolved in the studio's own token.");
    });

    it("carries the designer's image and its words", async () => {
        const choice = await choiceFor({
            name: "Point of sale",
            imageURI: "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
            imageAlt: "A counter at noon",
            agreements: [],
        });
        expect(choice.image).toEqual({
            uri: "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
            alt: "A counter at noon",
        });
    });

    it("has no summary when the process design carries no prose — nothing is invented", async () => {
        const choice = await choiceFor({ name: "Rate-priced haul", agreements: [] });
        expect(choice.image).toBeNull();
        expect(choice.summary).toBeNull();
        expect(choice.name).toBe("Rate-priced haul");
    });

    it("shows the slug when the process design has no name", async () => {
        const choice = await choiceFor({ summary: "Six bonded parties move a container.", agreements: [] });
        expect(choice.name).toBe(EVENT.slug);
        expect(choice.name).toMatch(/^process-design-[0-9a-f]{16}$/);
        expect(choice.summary).toBe("Six bonded parties move a container.");
    });

    it("a process design whose document did not resolve is no choice at all", async () => {
        await expect(choiceFor(null)).resolves.toBeUndefined();
    });
});
