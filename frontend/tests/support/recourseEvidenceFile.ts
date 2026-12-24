/**
 * The evidence file `RecoursePanel` pins, with only its ends stood in: the
 * transport records each blob it is handed (`evidence.blobs`), the renderer
 * writes the data the PDF would print as that blob, the browser holds the
 * witnesses a test puts in `evidence.byRef`, and no member is registered.
 */
import { vi } from "vitest";
import { encodeAbiParameters, keccak256, type Hex } from "viem";

export const evidence = {
    /** Every blob handed to `pinBlob`. */
    blobs: [] as Blob[],
    /** The witnesses this browser holds, by content reference. */
    byRef: new Map<string, { content: Hex; values: Record<string, unknown>; received: boolean }>(),
};

/** A private witness of one reading: its content and the reference the chain holds. */
export const witness = (reading: string, blinding: string) => {
    const content = encodeAbiParameters([{ type: "string" }, { type: "bytes32" }], [reading, blinding as Hex]);
    return { content, contentRef: keccak256(content) };
};

vi.mock("@/lib/data/runtimeServicesContext", () => ({
    useRuntimeServices: () => ({
        evidenceTransport: {
            pinBlob: async (blob: Blob) => { evidence.blobs.push(blob); return "cid"; },
            unpin: async () => undefined,
        },
    }),
}));
vi.mock("@/lib/registries/membersRegistryIndexer", () => ({ getAllMemberRegistered: async () => [], getActiveMembers: async () => [] }));
vi.mock("@/lib/core/witnessContent", () => ({
    heldWitnessReader: () => (place: { contentRef: string }) => evidence.byRef.get(place.contentRef.toLowerCase()) ?? null,
}));
// The renderer writes the data the page would print as the blob.
vi.mock("@/lib/data/audit/pdfBundle", () => ({ AuditBundlePdf: ({ data }: { data: unknown }) => data }));
vi.mock("@react-pdf/renderer", () => ({
    pdf: (data: unknown) => ({
        toBlob: async () => new Blob([JSON.stringify(data, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))]),
    }),
}));
