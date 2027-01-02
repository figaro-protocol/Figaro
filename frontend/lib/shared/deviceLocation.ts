"use client";

/**
 * deviceLocation — the ONE Geolocation-API read. Shared-layer because every
 * device-position consumer (the member wizard's geohash assist, the geohash
 * field input, hand-off evidence capture) is a different layer; the device is
 * below them all. Moved from `lib/registries/geocode.ts` (which keeps geocoding —
 * address → coordinates; a service lookup, not a device read).
 */

import { encodeGeohash } from "@figaro-protocol/sdk/derive";

/** What the device reported — position plus its accuracy radius. */
export interface DeviceLocation {
    lat: number;
    lon: number;
    /** Position accuracy radius in meters, as the Geolocation API reports it. */
    accuracyM: number;
}

/** One read of the device's position: the position, or why there is none. A
 *  refusal is told apart from any other failure, so a caller that shows the
 *  party a status can say which. */
export type DeviceLocationRead =
    | { ok: true; location: DeviceLocation }
    | { ok: false; reason: "unsupported" | "denied" | "error"; message: string };

/**
 * Read the device's current position via the Geolocation API, once. Never
 * rejects: no support, a refusal and any other failure each come back as a
 * reason with the browser's message.
 */
export function readDeviceLocation(): Promise<DeviceLocationRead> {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
        return Promise.resolve({ ok: false, reason: "unsupported", message: "Geolocation is not available in this browser." });
    }
    return new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
            (pos) =>
                resolve({
                    ok: true,
                    location: { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracyM: pos.coords.accuracy },
                }),
            (err) =>
                resolve({
                    ok: false,
                    reason: err && err.code === err.PERMISSION_DENIED ? "denied" : "error",
                    message: err?.message ?? "",
                }),
            { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
        );
    });
}

/**
 * Resolve the device's current position via the Geolocation API.
 * Returns null on permission denial, no support, or any error.
 */
export async function getDeviceLocation(): Promise<DeviceLocation | null> {
    const read = await readDeviceLocation();
    return read.ok ? read.location : null;
}

/** What a geohash assist tells the party when the device gave no position. */
export const DEVICE_LOCATION_UNREAD = "Couldn't read device location. Permission denied or unavailable.";

/** The device's position as a geohash of `precision` characters. Rejects with
 *  `DEVICE_LOCATION_UNREAD` when the device gave no position (see
 *  `getDeviceLocation`), so a field that fills from it shows one line for every
 *  failure. The page sees only the geohash, never the coordinates. */
export async function readDeviceGeohash(precision: number): Promise<string> {
    const position = await getDeviceLocation();
    if (!position) throw new Error(DEVICE_LOCATION_UNREAD);
    return encodeGeohash(position.lat, position.lon, precision);
}
