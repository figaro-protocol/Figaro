/**
 * The one "read it again" signal (`createVersionStore`): a listener hears each
 * bump until it unsubscribes, and nothing after.
 */
import { describe, expect, it, vi } from "vitest";
import { createVersionStore } from "@/lib/shared/versionStore";

describe("createVersionStore", () => {
    it("a listener hears each bump until it unsubscribes", () => {
        const store = createVersionStore();
        const gone = vi.fn();
        const stays = vi.fn();
        const unsubscribe = store.subscribe(gone);
        store.subscribe(stays);
        store.bump();
        unsubscribe();
        store.bump();
        expect(gone).toHaveBeenCalledTimes(1);
        expect(stays).toHaveBeenCalledTimes(2);
    });
});
