/**
 * readDeviceGeohash — the device's position as a geohash, or null.
 *
 * Proves: a position the device reports is encoded at the asked precision,
 * and a device that gives no position (no Geolocation API, or a refusal)
 * yields null, never a stand-in geohash.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeGeohash } from "@figaro-protocol/sdk/derive";
import { readDeviceGeohash, readDeviceLocation } from "@/lib/shared/deviceLocation";

function stubGeolocation(answer: { lat: number; lon: number } | null) {
    vi.stubGlobal("navigator", {
        geolocation: {
            getCurrentPosition: (ok: (pos: unknown) => void, fail: () => void) => {
                if (answer) ok({ coords: { latitude: answer.lat, longitude: answer.lon, accuracy: 10 } });
                else fail();
            },
        },
    });
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("readDeviceGeohash", () => {
    it("encodes the reported position at the asked precision", async () => {
        stubGeolocation({ lat: 52.3702, lon: 4.8952 });
        const hash = await readDeviceGeohash(6);
        // Amsterdam's center, the geohash cell at precision 6, spelled out.
        expect(hash).toBe("u173zm");
        expect(encodeGeohash(52.3702, 4.8952, 6)).toBe("u173zm");
    });

    it("yields null when the device refuses", async () => {
        stubGeolocation(null);
        expect(await readDeviceGeohash(6)).toBeNull();
    });
});

describe("readDeviceLocation", () => {
    it("tells a refusal apart from another failure, with the browser's message", async () => {
        const answer = (code: number, message: string) => vi.stubGlobal("navigator", {
            geolocation: {
                getCurrentPosition: (_ok: unknown, fail: (err: unknown) => void) => fail({ code, PERMISSION_DENIED: 1, message }),
            },
        });
        answer(1, "User denied Geolocation");
        expect(await readDeviceLocation()).toEqual({ ok: false, reason: "denied", message: "User denied Geolocation" });
        answer(3, "Timeout expired");
        expect(await readDeviceLocation()).toEqual({ ok: false, reason: "error", message: "Timeout expired" });
    });

    it("says so when the browser has no Geolocation API", async () => {
        vi.stubGlobal("navigator", {});
        expect(await readDeviceLocation()).toMatchObject({ ok: false, reason: "unsupported" });
    });
});
