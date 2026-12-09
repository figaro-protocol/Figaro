/**
 * A private field's value never reaches a public pin, whatever editor or tool
 * put it in the document.
 *
 * The process design, each registered agreement, the member catalog and the
 * member profile are pinned in public. Each publish checks the document's
 * clause values against the clause specs (`assertPublicClauseValues`) before
 * its pin: a value of a field whose spec marks it `private`, or of a clause
 * whose spec is not loaded, is refused, and the pin function is never called.
 * A field with no disposition is public, and its value is pinned.
 *
 * Stood in for: the wallet and the public client, the list of keys' address,
 * the pin service, the registry write of a profile update, and, for the
 * process design publish, the build of the design (so a value that bypassed
 * the SDK's composer reaches the publish).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ZERO_ADDRESS } from "@/lib/shared/evm";
import { act, renderHook } from "@testing-library/react";
import { agreementHashOf, type Hex, type ProcessDesign, type RegisteredAgreement } from "@figaro-protocol/sdk";
import { pinSpec } from "./primeClauseSpecs";

const WALLET = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
const UNREAD = `0x${"ab".repeat(32)}` as Hex;

const BLINDING = { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };
/** A spec that names its private field in every fill list (the sign gate
 *  refuses it on its own; the editors offer no field for it). */
const PRIVATE = pinSpec({
    clauseId: "test-publish-private",
    version: 1,
    title: "Private grade",
    description: "A private field every fill list names.",
    fields: [{ name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" }, BLINDING],
    block: {
        design: { article: "terms", nestsUnder: null, fills: ["grade"], composes: null },
        checkout: { catalogueFills: ["grade"], profileFills: ["grade"] },
        runtime: { interaction: null },
    },
});
/** The same shape with no disposition on its field: public. */
const PUBLIC = pinSpec({
    clauseId: "test-publish-public",
    version: 1,
    title: "Public grade",
    description: "A field with no disposition every fill list names.",
    fields: [{ name: "grade", type: "enum", values: ["a", "b", "c"], required: true }],
    block: {
        design: { article: "terms", nestsUnder: null, fills: ["grade"], composes: null },
        checkout: { catalogueFills: ["grade"], profileFills: ["grade"] },
        runtime: { interaction: null },
    },
});

const s = vi.hoisted(() => ({
    pins: [] as unknown[],
    client: {} as Record<string, unknown>,
    write: undefined as unknown as ReturnType<typeof import("vitest").vi.fn>,
    updateProfile: undefined as unknown as ReturnType<typeof import("vitest").vi.fn>,
    built: null as unknown,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", client: () => s.client }, {
    useWriteContract: () => ({ writeContractAsync: s.write, data: undefined, isPending: false, error: null }),
    useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false, data: undefined }),
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getKeyRegistry: () => "0x00000000000000000000000000000000000a5501",
    getMembersRegistry: () => "0x00000000000000000000000000000000000e3b01",
}));
vi.mock("@/lib/registries/useMembersRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useMembersRegistry")>()),
    useUpdateProfile: () => ({ updateProfile: s.updateProfile, isPending: false, isConfirming: false, isSuccess: false, error: null }),
}));
vi.mock("@/lib/registries/profileErasure", () => ({ unpinSupersededProfileArtifacts: async () => undefined }));
vi.mock("@/lib/designer/draftToAssembly", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/designer/draftToAssembly")>()),
    snapshotToAssembly: () => s.built,
}));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        DEFAULT_IPFS_SERVICE: {
            ...actual.DEFAULT_IPFS_SERVICE,
            publishJSON: async (doc: unknown) => { s.pins.push(doc); return { uri: `ipfs://pin-${s.pins.length}`, cid: `pin-${s.pins.length}` }; },
            pinJSON: async (doc: unknown) => { s.pins.push(doc); return `pin-${s.pins.length}`; },
            buildURI: (cid: string) => `ipfs://${cid}`,
        },
    };
});

import { loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { registerAgreement, usePublishAssembly } from "@/lib/designer/publishAssembly";
import { publishMemberCatalog } from "@/lib/registries/catalogPublisher";
import { usePublishMemberProfile } from "@/lib/registries/usePublishMemberProfile";
import { useUpdateMemberProfile } from "@/lib/registries/useUpdateMemberProfile";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";

beforeAll(async () => {
    const bytes = new Map([[PRIVATE.clauseKey, PRIVATE.bytes], [PUBLIC.clauseKey, PUBLIC.bytes]]);
    setClauseSpecFetcher(async (uri) => bytes.get(uri as Hex)!);
    await loadClauseSpec(PRIVATE.clauseKey, PRIVATE.clauseKey);
    await loadClauseSpec(PUBLIC.clauseKey, PUBLIC.clauseKey);
});

beforeEach(() => {
    s.pins = [];
    s.client = {
        getBlock: vi.fn(async () => ({ gasLimit: 30_000_000n })),
        readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
            if (functionName === "bindings") return [ZERO_ADDRESS, 0n, false, ""];
            if (functionName === "registered") return false;
            return 10n ** 16n;
        }),
        simulateContract: vi.fn(async () => ({ request: {} })),
        waitForTransactionReceipt: vi.fn(async () => ({ status: "success" })),
    };
    s.write = vi.fn(async () => `0x${"77".repeat(32)}`);
    s.updateProfile = vi.fn(async () => undefined);
});

async function caught(run: () => Promise<unknown>): Promise<Error | undefined> {
    let out: Error | undefined;
    await act(async () => { try { await run(); } catch (e) { out = e as Error; } });
    return out;
}

const values = (key: Hex) => ({ [key]: { grade: "a" } });

describe("the designer's publish", () => {
    function register(doc: RegisteredAgreement) {
        return registerAgreement({
            client: s.client as never, writeContractAsync: s.write as never, address: WALLET,
            doc, agreementHash: agreementHashOf(doc), readBinding: async () => null,
        });
    }

    it("registerAgreement refuses a private value and a value of an unread spec, and pins nothing", async () => {
        expect((await caught(() => register({ clauses: values(PRIVATE.clauseKey) })))?.message).toMatch(/the agreement is pinned in public.*private field grade/);
        expect((await caught(() => register({ clauses: values(UNREAD) })))?.message).toMatch(/spec could not be read/);
        expect(s.pins).toEqual([]);
        expect(s.write).not.toHaveBeenCalled();
    });

    it("registerAgreement pins a value of a field with no disposition", async () => {
        expect(await caught(() => register({ clauses: values(PUBLIC.clauseKey) }))).toBeUndefined();
        expect(s.pins).toEqual([{ clauses: values(PUBLIC.clauseKey) }]);
    });

    function builtWith(clauses: Record<Hex, Record<string, unknown>>) {
        const doc: RegisteredAgreement = { clauses };
        const agreementHash = agreementHashOf(doc);
        const assembly: ProcessDesign = { agreements: [{ id: "agreement-0", agreementHash, clauses: {}, follows: [] }] };
        return { assembly, agreements: { [agreementHash]: doc } };
    }
    const snapshot = { orders: [] } as unknown as DesignSnapshot;

    it("usePublishAssembly refuses a private value that reached the build, before any pin", async () => {
        s.built = builtWith(values(PRIVATE.clauseKey));
        const { result } = renderHook(() => usePublishAssembly());
        expect((await caught(() => result.current.publish(snapshot)))?.message).toMatch(/private field grade/);
        expect(s.pins).toEqual([]);
        expect(s.write).not.toHaveBeenCalled();
    });

    it("usePublishAssembly refuses a private value in the process design's own clause data", async () => {
        const built = builtWith(values(PUBLIC.clauseKey));
        s.built = { ...built, assembly: { ...built.assembly, assemblyClauses: values(PRIVATE.clauseKey) } };
        const { result } = renderHook(() => usePublishAssembly());
        expect((await caught(() => result.current.publish(snapshot)))?.message).toMatch(/the process design is pinned in public/);
        expect(s.pins).toEqual([]);
    });

    it("usePublishAssembly pins a value of a field with no disposition", async () => {
        s.built = builtWith(values(PUBLIC.clauseKey));
        const { result } = renderHook(() => usePublishAssembly());
        expect(await caught(() => result.current.publish(snapshot))).toBeUndefined();
        expect(s.pins).toContainEqual(expect.objectContaining({ clauses: values(PUBLIC.clauseKey) }));
    });
});

describe("the catalog publish", () => {
    const catalog = (key: Hex) => ({
        subjectAddress: WALLET, version: "1.0.0",
        items: [{ id: "i", name: "Item", description: "", price: "1", available: true, clauseValues: values(key) }],
    });

    it("refuses an item's private value and a value of an unread spec, and pins nothing", async () => {
        await expect(publishMemberCatalog(catalog(PRIVATE.clauseKey))).rejects.toThrow(/the catalog \(item Item\) is pinned in public.*private field grade/);
        await expect(publishMemberCatalog(catalog(UNREAD))).rejects.toThrow(/spec could not be read/);
        expect(s.pins).toEqual([]);
    });

    it("pins an item's value of a field with no disposition", async () => {
        await publishMemberCatalog(catalog(PUBLIC.clauseKey));
        expect(s.pins).toHaveLength(1);
    });
});

describe("the profile publish", () => {
    function publish(key: Hex) {
        const { result } = renderHook(() => usePublishMemberProfile());
        return caught(() => result.current.publish({
            profileMetadata: { subjectAddress: WALLET, name: "Member", profileClauseValues: values(key) },
            items: [], wallet: WALLET,
        }));
    }

    it("refuses a private value and a value of an unread spec, and pins nothing", async () => {
        expect((await publish(PRIVATE.clauseKey))?.message).toMatch(/the member profile is pinned in public.*private field grade/);
        expect((await publish(UNREAD))?.message).toMatch(/spec could not be read/);
        expect(s.pins).toEqual([]);
        expect(s.write).not.toHaveBeenCalled();
    });

    it("pins a value of a field with no disposition", async () => {
        expect(await publish(PUBLIC.clauseKey)).toBeUndefined();
        expect(s.pins).toEqual([expect.objectContaining({ profileClauseValues: values(PUBLIC.clauseKey) })]);
    });
});

describe("the profile update", () => {
    const existing: MemberProfileMetadata = { subjectAddress: WALLET, name: "Member" };
    function save(key: Hex) {
        const { result } = renderHook(() => useUpdateMemberProfile(existing));
        return caught(() => result.current.save({ profileClauseValues: values(key) }));
    }

    it("refuses a private value and a value of an unread spec, and pins nothing", async () => {
        expect((await save(PRIVATE.clauseKey))?.message).toMatch(/the member profile is pinned in public.*private field grade/);
        expect((await save(UNREAD))?.message).toMatch(/spec could not be read/);
        expect(s.pins).toEqual([]);
        expect(s.updateProfile).not.toHaveBeenCalled();
    });

    it("pins a value of a field with no disposition", async () => {
        expect(await save(PUBLIC.clauseKey)).toBeUndefined();
        expect(s.pins).toEqual([expect.objectContaining({ profileClauseValues: values(PUBLIC.clauseKey) })]);
        expect(s.updateProfile).toHaveBeenCalledWith("ipfs://pin-1");
    });
});
