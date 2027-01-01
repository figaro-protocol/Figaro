/**
 * `useMemberListings` is a projection of the one member read
 * (`useRegisteredMembers`): the rows stand in for that read, and the
 * projection, with its check of each claimed binding against the list of
 * keys, runs for real.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { NetworkRead } from "@/lib/shared/networkRead";
import type { RegisteredMemberRow } from "@/lib/registries/useRegisteredMembers";

const m = vi.hoisted(() => ({
    members: { status: "pending" } as NetworkRead<RegisteredMemberRow[]>,
    published: { status: "pending" } as NetworkRead<{ processDesignHash: string }[]>,
}));
vi.mock("@/lib/registries/useRegisteredMembers", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useRegisteredMembers")>()),
    useRegisteredMembers: () => ({ read: m.members, refetch: () => undefined }),
}));
vi.mock("@/lib/registries/useProcessDesignRegistry", () => ({ usePublishedProcessDesigns: () => ({ read: m.published, refetch: () => undefined }) }));

import { useMemberListings } from "@/lib/registries/useMemberListings";
import { processDesignBindingsOf } from "../support/memberLandingReads";

const PROCESS_DESIGN = `0x${"aa".repeat(32)}`;
const UNPUBLISHED = `0x${"bb".repeat(32)}`;
const HOLDS_PROCESS_DESIGN: NetworkRead<{ processDesignHash: string }[]> = { status: "present", value: [{ processDesignHash: PROCESS_DESIGN }] };
const profileOf = (name: string, ...hashes: string[]) => ({ name, processDesignBindings: processDesignBindingsOf("0xabc", hashes) });

function row(address: string, profile: Record<string, unknown> | null, more: Partial<RegisteredMemberRow> = {}): RegisteredMemberRow {
    return {
        address: address as `0x${string}`,
        metadataURI: `ipfs://${address}`,
        blockNumber: 1n,
        transactionHash: null,
        stakeWithdrawn: false,
        profile: profile as RegisteredMemberRow["profile"],
        profilePending: false,
        catalog: { status: "absent" },
        ...more,
    };
}

function listings(members: NetworkRead<RegisteredMemberRow[]>, published: NetworkRead<{ processDesignHash: string }[]> = HOLDS_PROCESS_DESIGN) {
    m.members = members;
    m.published = published;
    return renderHook(() => useMemberListings()).result.current.read;
}

describe("useMemberListings — a projection of the one member read", () => {
    afterEach(() => { vi.clearAllMocks(); });

    it("a member with an anchored binding lists, under its lowercased address", () => {
        const r = listings({ status: "present", value: [row("0xABC", profileOf("Mara", PROCESS_DESIGN))] });
        expect(r.status === "present" && r.value).toEqual([
            expect.objectContaining({ address: "0xabc", name: "Mara", bindings: [{ processDesignHash: PROCESS_DESIGN }] }),
        ]);
    });

    it("a member whose profile claims only a binding the list of keys does not hold lists, with no binding", () => {
        const r = listings({ status: "present", value: [row("0xabc", profileOf("Claimant", UNPUBLISHED))] });
        expect(r.status === "present" && r.value).toEqual([
            expect.objectContaining({ address: "0xabc", name: "Claimant", bindings: [] }),
        ]);
    });

    it("a member whose profile has only a buyer side lists", () => {
        const r = listings({ status: "present", value: [row("0xabc", { name: "Buyer Only", buyerProcessDesigns: [{ processDesignHash: PROCESS_DESIGN }] })] });
        expect(r.status === "present" && r.value.map((l) => l.name)).toEqual(["Buyer Only"]);
    });

    it("a member with one anchored and one claimed-only binding lists with the anchored one alone", () => {
        const r = listings({ status: "present", value: [row("0xabc", profileOf("Mixed", UNPUBLISHED, PROCESS_DESIGN))] });
        expect(r.status === "present" && r.value.map((l) => l.bindings)).toEqual([[{ processDesignHash: PROCESS_DESIGN }]]);
    });

    it("the members registry read failed: failed", () => {
        expect(listings({ status: "failed" })).toEqual({ status: "failed" });
    });

    it("no members registry configured: absent", () => {
        expect(listings({ status: "absent" })).toEqual({ status: "absent" });
    });

    it("the list of keys (process design kind) read failed: failed — the cross-check never rejects every member against an empty set", () => {
        expect(listings({ status: "present", value: [row("0xabc", profileOf("Mara", PROCESS_DESIGN))] }, { status: "failed" })).toEqual({ status: "failed" });
    });

    it("a member's first profile read in flight holds the list: pending, never a list without it", () => {
        const r = listings({ status: "present", value: [row("0xabc", null, { profilePending: true }), row("0xdef", profileOf("Dee", PROCESS_DESIGN))] });
        expect(r).toEqual({ status: "pending" });
    });

    it("a member whose profile could not be read is left out, and the others list", () => {
        const r = listings({ status: "present", value: [row("0xabc", null), row("0xdef", profileOf("Dee", PROCESS_DESIGN))] });
        expect(r.status === "present" && r.value.map((l) => l.address)).toEqual(["0xdef"]);
    });

    it("a member whose stake was withdrawn is not listed", () => {
        const r = listings({ status: "present", value: [row("0xabc", profileOf("Gone", PROCESS_DESIGN), { stakeWithdrawn: true }), row("0xdef", profileOf("Dee", PROCESS_DESIGN))] });
        expect(r.status === "present" && r.value.map((l) => l.name)).toEqual(["Dee"]);
    });
});
