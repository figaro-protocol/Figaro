/**
 * `useDeviceLocation` (the discover page's location state): what it holds in
 * each state of the one device read, and after a typed service area.
 *
 * Nothing is asked of the browser until `request()`. A position is kept with
 * its geohash at the asked precision; a refusal, a browser with no
 * Geolocation and any other failure each keep their own status and the
 * browser's message, and no position.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { encodeGeohash } from "@figaro-protocol/sdk/derive";
import { useDeviceLocation } from "@/app/(app)/discover/_components/useDeviceLocation";
import { deferred } from "../support/readStates";

const m = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/shared/deviceLocation", () => ({ readDeviceLocation: m.read }));

const LISBON = { lat: 38.7223, lon: -9.1393, accuracyM: 20 };
const NOTHING = { geohash: null, latitude: null, longitude: null };

/** A read the test answers when it chooses. */
function pendingRead() {
    const inFlight = deferred<unknown>();
    m.read.mockReturnValue(inFlight.promise);
    return (read: unknown) => act(async () => { inFlight.resolve(read); });
}

beforeEach(() => {
    m.read.mockReset();
});

describe("useDeviceLocation", () => {
    it("is idle and asks the browser nothing until request()", () => {
        const { result } = renderHook(() => useDeviceLocation());
        expect(result.current).toMatchObject({ status: "idle", error: null, ...NOTHING });
        expect(m.read).not.toHaveBeenCalled();
    });

    it("is requesting while the browser has not answered", () => {
        pendingRead();
        const { result } = renderHook(() => useDeviceLocation());
        act(() => result.current.request());
        expect(m.read).toHaveBeenCalledTimes(1);
        expect(result.current).toMatchObject({ status: "requesting", error: null, ...NOTHING });
    });

    it("keeps a granted position with its geohash at five characters by default", async () => {
        const answer = pendingRead();
        const { result } = renderHook(() => useDeviceLocation());
        act(() => result.current.request());
        await answer({ ok: true, location: LISBON });
        expect(result.current).toMatchObject({
            status: "granted",
            geohash: encodeGeohash(LISBON.lat, LISBON.lon, 5),
            latitude: LISBON.lat,
            longitude: LISBON.lon,
            error: null,
        });
        expect(result.current.geohash).toHaveLength(5);
    });

    it("encodes the geohash at the precision the caller asks for", async () => {
        const answer = pendingRead();
        const { result } = renderHook(() => useDeviceLocation(7));
        act(() => result.current.request());
        await answer({ ok: true, location: LISBON });
        expect(result.current.geohash).toBe(encodeGeohash(LISBON.lat, LISBON.lon, 7));
        expect(result.current.geohash).toHaveLength(7);
    });

    it.each(["denied", "unsupported", "error"] as const)("a read that comes back %s keeps that status, the browser's message and no position", async (reason) => {
        const answer = pendingRead();
        const { result } = renderHook(() => useDeviceLocation());
        act(() => result.current.request());
        await answer({ ok: false, reason, message: `the browser said ${reason}` });
        expect(result.current).toMatchObject({ status: reason, error: `the browser said ${reason}`, ...NOTHING });
    });

    it("a failed read drops the position an earlier read gave, and a new request clears the error", async () => {
        const { result } = renderHook(() => useDeviceLocation());
        let answer = pendingRead();
        act(() => result.current.request());
        await answer({ ok: true, location: LISBON });
        answer = pendingRead();
        act(() => result.current.request());
        await answer({ ok: false, reason: "denied", message: "refused" });
        expect(result.current).toMatchObject({ status: "denied", error: "refused", ...NOTHING });
        pendingRead();
        act(() => result.current.request());
        expect(result.current).toMatchObject({ status: "requesting", error: null });
    });

    it("a typed geohash is kept trimmed and in lower case, as granted, with no coordinates", () => {
        const { result } = renderHook(() => useDeviceLocation());
        act(() => result.current.setManualGeohash("  EYCS0 "));
        expect(result.current).toMatchObject({ status: "granted", geohash: "eycs0", latitude: null, longitude: null, error: null });
    });

    it("clear returns to idle with no position", async () => {
        const answer = pendingRead();
        const { result } = renderHook(() => useDeviceLocation());
        act(() => result.current.request());
        await answer({ ok: true, location: LISBON });
        act(() => result.current.clear());
        expect(result.current).toMatchObject({ status: "idle", error: null, ...NOTHING });
    });
});
