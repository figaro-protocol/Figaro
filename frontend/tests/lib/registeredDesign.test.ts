/**
 * `readRegisteredDesign` reads one process design by kind and key and keeps
 * three outcomes apart: the list could not be read (failed), it holds nothing
 * under the key (absent), or it holds an entry whose document could or could
 * not be read (present, `hydrated` null for the second). `matchDesignSlug`
 * resolves a slug to a key only when one registered key carries it.
 *
 * Stood in for: the list's address, the chain client's `readContract`, and the
 * document read (`fetchHydratedProcessDesign`). No chain, no browser.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";

const m = vi.hoisted(() => ({
    registry: "0x1111111111111111111111111111111111111111" as `0x${string}` | null,
    fetch: (async () => null) as (uri: string, key: `0x${string}`) => Promise<unknown>,
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getKeyRegistry: () => m.registry,
}));
vi.mock("@/lib/registries/useProcessDesignRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessDesignRegistry")>()),
    fetchHydratedProcessDesign: (uri: string, key: `0x${string}`) => m.fetch(uri, key),
}));

import { PROCESS_DESIGN_KIND } from "@/lib/registries/contracts";
import { matchDesignSlug, readRegisteredDesign } from "@/lib/checkout/registeredDesign";

const KEY = `0x${"ab".repeat(32)}` as const;
const WALLET = `0x${"22".repeat(20)}` as const;
const HYDRATED = { processDesign: { agreements: [] }, agreements: {} } as unknown as HydratedProcessDesign;

const client = (answer: () => unknown) => ({ readContract: vi.fn(async () => answer()) }) as never;

describe("readRegisteredDesign", () => {
    afterEach(() => {
        m.registry = "0x1111111111111111111111111111111111111111";
        m.fetch = async () => null;
        vi.restoreAllMocks();
    });

    it("reads the binding by the process design kind and the key, and the document at its pin", async () => {
        const c = client(() => [WALLET, 7n, false, "ipfs://design"]);
        const seen: unknown[] = [];
        m.fetch = async (uri, key) => { seen.push([uri, key]); return HYDRATED; };
        const read = await readRegisteredDesign(KEY, c);
        expect((c as unknown as { readContract: ReturnType<typeof vi.fn> }).readContract.mock.calls[0][0]).toMatchObject({
            functionName: "bindings", args: [PROCESS_DESIGN_KIND, KEY],
        });
        expect(seen).toEqual([["ipfs://design", KEY]]);
        expect(read).toEqual({ status: "present", value: { processDesignHash: KEY, registeredBy: WALLET, stakeWithdrawn: false, hydrated: HYDRATED } });
    });

    it("a failed read of the list is failed, never absent", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const read = await readRegisteredDesign(KEY, client(() => { throw new Error("endpoint down"); }));
        expect(read.status).toBe("failed");
    });

    it("no list named for the network is failed", async () => {
        m.registry = null;
        expect((await readRegisteredDesign(KEY, client(() => [WALLET, 7n, false, "ipfs://x"]))).status).toBe("failed");
    });

    it("an unbound key is absent", async () => {
        expect((await readRegisteredDesign(KEY, client(() => [WALLET, 0n, false, ""]))).status).toBe("absent");
    });

    it("a registered design whose document no gateway served, or that is not its key's, is present with no document", async () => {
        m.fetch = async () => { throw new Error("no gateway answered"); };
        const missed = await readRegisteredDesign(KEY, client(() => [WALLET, 7n, true, "ipfs://design"]));
        expect(missed).toMatchObject({ status: "present", value: { hydrated: null, stakeWithdrawn: true } });
        m.fetch = async () => null;
        const mismatched = await readRegisteredDesign(KEY, client(() => [WALLET, 7n, false, "ipfs://design"]));
        expect(mismatched).toMatchObject({ status: "present", value: { hydrated: null } });
    });
});

describe("matchDesignSlug", () => {
    const slug = `process-design-${"ab".repeat(8)}`;
    const twin = `0x${"ab".repeat(8)}${"cd".repeat(24)}` as const;

    it("one key for a slug one registration carries, the same key twice counted once", () => {
        expect(matchDesignSlug([{ slug, processDesignHash: KEY }, { slug, processDesignHash: KEY }], slug))
            .toEqual({ kind: "one", processDesignHash: KEY });
    });

    it("none for a slug no registration carries", () => {
        expect(matchDesignSlug([{ slug: "process-design-0000000000000000", processDesignHash: twin }], slug)).toEqual({ kind: "none" });
    });

    it("many for a slug two keys share", () => {
        expect(matchDesignSlug([{ slug, processDesignHash: KEY }, { slug, processDesignHash: twin }], slug)).toEqual({ kind: "many" });
    });
});
