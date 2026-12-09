/**
 * formatTimestamp — the one shared moment-renderer. A page shows a chain
 * moment (unix seconds) and a draft's age (wall-clock milliseconds); a reader
 * must read the same instant back from the label. Each label is read back by
 * the locale's own parser, so a unit slip (seconds read as milliseconds), an
 * hour's shift or a dropped second fails here, whatever the year.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatBlockTimestamp, formatRelative } from "@/lib/shared/formatTimestamp";

/** 2026-07-04T12:00:07Z: a moment with seconds, so a label that drops them is caught. */
const NOW_MS = Date.UTC(2026, 6, 4, 12, 0, 7);
const NOW_S = NOW_MS / 1000;

/** The instant a full date-time label names, read by the locale's parser. */
const instantOf = (label: string): number => new Date(label).getTime();

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);
});
afterEach(() => {
    vi.useRealTimers();
});

describe("formatRelative (wall-clock ms domain)", () => {
    it.each([
        [0, "just now"],
        [4_999, "just now"],
        [5_000, "5s ago"],
        [42_000, "42s ago"],
        [59_999, "59s ago"],
        [60_000, "1m ago"],
        [5 * 60_000, "5m ago"],
        [3_599_999, "59m ago"],
        [3_600_000, "1h ago"],
        [3 * 3_600_000, "3h ago"],
        [24 * 3_600_000 - 1, "23h ago"],
    ])("%i ms ago reads as %s", (age, label) => {
        expect(formatRelative(NOW_MS - age)).toBe(label);
    });

    it.each([24 * 3_600_000, 40 * 24 * 3_600_000])("%i ms ago reads as the full date-time of that moment", (age) => {
        const label = formatRelative(NOW_MS - age);
        expect(label).not.toMatch(/ago|just now/);
        expect(instantOf(label)).toBe(NOW_MS - age);
    });
});

describe("formatBlockTimestamp (chain seconds domain)", () => {
    it("reads its input as unix SECONDS: the label names that instant, to the second", () => {
        expect(instantOf(formatBlockTimestamp(NOW_S))).toBe(NOW_MS);
    });

    it("a bigint (a commitment deadline, a block timestamp) names the same instant as its number", () => {
        expect(formatBlockTimestamp(BigInt(NOW_S))).toBe(formatBlockTimestamp(NOW_S));
        expect(instantOf(formatBlockTimestamp(BigInt(NOW_S)))).toBe(NOW_MS);
    });

    it("one second later is a different label", () => {
        expect(formatBlockTimestamp(NOW_S + 1)).not.toBe(formatBlockTimestamp(NOW_S));
        expect(instantOf(formatBlockTimestamp(NOW_S + 1))).toBe(NOW_MS + 1000);
    });

    it("honors Intl options: a month-year label carries the month and year and no time of day", () => {
        const label = formatBlockTimestamp(NOW_S, { year: "numeric", month: "short" });
        expect(label).toMatch(/Jul/);
        expect(label).toMatch(/2026/);
        expect(label).not.toMatch(/:/);
    });
});
