"use client";

import { useCallback, useState } from "react";
import { encodeGeohash } from "@figaro-protocol/sdk/derive";
import { readDeviceLocation } from "@/lib/shared/deviceLocation";

type DeviceLocationStatus = "idle" | "requesting" | "granted" | "denied" | "unsupported" | "error";

interface DeviceLocationState {
    status: DeviceLocationStatus;
    geohash: string | null;
    latitude: number | null;
    longitude: number | null;
    error: string | null;
}

export interface UseDeviceLocationResult extends DeviceLocationState {
    /** Prompt the browser for location and encode it as a geohash. */
    request: () => void;
    /** Manually set a geohash (for users who want to type / paste a service area). */
    setManualGeohash: (geohash: string) => void;
    /** Clear current location. */
    clear: () => void;
}

/**
 * Hook that keeps the React state of one device read (`readDeviceLocation`,
 * the shared Geolocation read) and projects the position into a geohash at
 * the requested precision. Caller drives the
 * permission prompt explicitly via `request()` — the hook does not
 * auto-request on mount.
 */
export function useDeviceLocation(precision = 5): UseDeviceLocationResult {
    const [state, setState] = useState<DeviceLocationState>({
        status: "idle",
        geohash: null,
        latitude: null,
        longitude: null,
        error: null,
    });

    const request = useCallback(() => {
        setState((prev) => ({ ...prev, status: "requesting", error: null }));
        void readDeviceLocation().then((read) => {
            if (read.ok) {
                const { lat, lon } = read.location;
                setState({ status: "granted", geohash: encodeGeohash(lat, lon, precision), latitude: lat, longitude: lon, error: null });
            } else {
                setState({ status: read.reason, geohash: null, latitude: null, longitude: null, error: read.message });
            }
        });
    }, [precision]);

    const setManualGeohash = useCallback((geohash: string) => {
        setState({
            status: "granted",
            geohash: geohash.trim().toLowerCase(),
            latitude: null,
            longitude: null,
            error: null,
        });
    }, []);

    const clear = useCallback(() => {
        setState({
            status: "idle",
            geohash: null,
            latitude: null,
            longitude: null,
            error: null,
        });
    }, []);

    return { ...state, request, setManualGeohash, clear };
}
