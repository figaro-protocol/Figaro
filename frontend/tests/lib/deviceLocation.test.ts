/**
 * readDeviceGeohash — the device's position as a geohash, or a refusal.
 *
 * Proves: a position the device reports is encoded at the asked precision,
 * and a device that gives no position (no Geolocation API, or a refusal)
 * is refused, never given a stand-in geohash.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeGeohash } from "@figaro-protocol/sdk/derive";
import { DEVICE_LOCATION_UNREAD, readDeviceGeohash, readDeviceLocation } from "@/lib/shared/deviceLocation";

import { deviceAt } from "../support/browserState";

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("readDeviceGeohash", () => {
    it("encodes the reported position at the asked precision", async () => {
        deviceAt({ lat: 52.3702, lon: 4.8952 });
        const hash = await readDeviceGeohash(6);
        // Amsterdam's center, the geohash cell at precision 6, spelled out.
        expect(hash).toBe("u173zm");
        expect(encodeGeohash(52.3702, 4.8952, 6)).toBe("u173zm");
    });

    it("gives no geohash when the device refuses, and says why", async () => {
        deviceAt(null);
        await expect(readDeviceGeohash(6)).rejects.toThrow(DEVICE_LOCATION_UNREAD);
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
