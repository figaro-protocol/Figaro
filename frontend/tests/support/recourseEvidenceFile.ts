/**
 * The evidence file `RecoursePanel` pins, with only its ends stood in: the
 * transport records each blob it is handed (`evidence.blobs`), the renderer
 * writes the data the PDF would print as that blob, the browser holds the
 * witnesses a test puts in `evidence.byRef`, and no member is registered.
 * Beside it, what each such test builds around its one order: the two
 * witnesses this browser holds, the order itself, and the check that a pinned
 * text holds nothing private.
 */
import { expect, vi } from "vitest";
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { bigintAsDecimal } from "@figaro-protocol/sdk";
import type { Order } from "@/lib/core/store";
import { BUYER, ORDER, PROCESS, SELLER } from "./parties";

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

type Reading = { reading: string; blinding: string };

/** This browser holds two witnesses, one it kept and one it received.
 *  Answers the two, each with its content reference. */
export function holdWitnesses(kept: Reading, received: Reading) {
    const hold = ({ reading, blinding }: Reading, wasReceived: boolean) => {
        const held = witness(reading, blinding);
        evidence.byRef.set(held.contentRef, { content: held.content, values: { reading, blinding }, received: wasReceived });
        return held;
    };
    return { kept: hold(kept, false), received: hold(received, true) };
}

/** The checkout hash of the one order. */
export const CHECKOUT = `0x${"cd".repeat(32)}` as const;

/** The one order of `PROCESS`, between `BUYER` and `SELLER` under `CHECKOUT`, with the figures a test gives. */
export const oneOrder = (figures: Record<string, unknown>) =>
    [{ orderHash: ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, checkoutHash: CHECKOUT, ...figures }] as unknown as Order[];

/** A pinned text holds none of `secrets` and the content of no held witness, in either case of hex. */
export function expectNothingPrivateIn(text: string, secrets: readonly string[]) {
    for (const secret of secrets) {
        expect(text.toLowerCase()).not.toContain(secret.toLowerCase().replace(/^0x/, ""));
    }
    for (const { content } of evidence.byRef.values()) {
        expect(text.toLowerCase()).not.toContain(content.toLowerCase().replace(/^0x/, ""));
    }
}

vi.mock("@/lib/data/runtimeServicesContext", () => ({
    useRuntimeServices: () => ({
        evidenceTransport: {
            pinBlob: async (blob: Blob) => { evidence.blobs.push(blob); return "cid"; },
            unpin: async () => undefined,
        },
    }),
}));
vi.mock("@/lib/registries/membersRegistryIndexer", () => ({ getMemberRegistrations: async () => ({ rows: [], members: [] }), latestRows: () => new Map() }));
vi.mock("@/lib/core/witnessContent", async (importOriginal) => ({
    encodedSetPrivacy: (await importOriginal<typeof import("@/lib/core/witnessContent")>()).encodedSetPrivacy,
    heldWitnessReader: () => (place: { contentRef: string }) => evidence.byRef.get(place.contentRef.toLowerCase()) ?? null,
}));
// The renderer writes the data the page would print as the blob.
vi.mock("@/lib/data/audit/pdfBundle", () => ({ AuditBundlePdf: ({ data }: { data: unknown }) => data }));
vi.mock("@react-pdf/renderer", () => ({
    pdf: (data: unknown) => ({
        toBlob: async () => new Blob([JSON.stringify(data, bigintAsDecimal)]),
    }),
}));
