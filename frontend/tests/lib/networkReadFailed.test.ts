/**
 * A failed read is a state of its own.
 *
 * Proves: a read whose load throws, and a query that errored, are `failed`,
 * never `absent` (a read that answered with nothing) nor `pending`; a failed
 * read has no value; `mapRead` carries it through; `unreadOf` folds the
 * non-present reads of several, so one failed read among them is `failed`,
 * an absent one with none failed is `absent`, and otherwise `pending`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    ABSENT,
    FAILED,
    PENDING,
    mapRead,
    present,
    presentValue,
    queryRead,
    readNetwork,
    readNetworkDocument,
    unreadOf,
} from "@/lib/shared/networkRead";

afterEach(() => vi.restoreAllMocks());

describe("the failed read", () => {
    it("is what a read whose load throws comes back as", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(await readNetwork("t", async () => { throw new Error("down"); })).toEqual({ status: "failed" });
    });

    it("is what an errored query comes back as, apart from a pending one", () => {
        expect(queryRead({ status: "error", data: undefined })).toBe(FAILED);
        expect(queryRead({ status: "pending", data: undefined })).toBe(PENDING);
        expect(queryRead({ status: "success", data: 1 })).toEqual(present(1));
    });

    it("has no value, and passes through mapRead unchanged", () => {
        expect(presentValue(FAILED)).toBeNull();
        expect(mapRead(FAILED, (v: number) => v + 1)).toBe(FAILED);
    });

    it("is told apart from absent and pending", () => {
        expect(FAILED.status).not.toBe(ABSENT.status);
        expect(FAILED.status).not.toBe(PENDING.status);
    });
});

describe("unreadOf", () => {
    it("is failed when any one read failed", () => {
        expect(unreadOf([PENDING, ABSENT, FAILED])).toBe(FAILED);
    });

    it("is absent when one answered with nothing and none failed", () => {
        expect(unreadOf([PENDING, ABSENT, present(1)])).toBe(ABSENT);
    });

    it("is pending otherwise", () => {
        expect(unreadOf([PENDING, present(1)])).toBe(PENDING);
    });
});

describe("readNetworkDocument", () => {
    it("a document read: present; no document: absent; no answer: failed", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(await readNetworkDocument("test", async () => ({ name: "doc" }))).toEqual({ status: "present", value: { name: "doc" } });
        expect(await readNetworkDocument("test", async () => null)).toEqual(ABSENT);
        expect(await readNetworkDocument("test", async () => { throw new Error("no gateway answered"); })).toEqual(FAILED);
    });
});
