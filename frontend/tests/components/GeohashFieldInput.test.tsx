/**
 * GeohashFieldInput — a typed value lands in lowercase. The device's reading becomes the
 * field's value; a device that gives no position says so; and a read that
 * throws leaves its failure on screen and the button usable again, never a
 * silent nothing.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DEVICE_LOCATION_UNREAD } from "@/lib/shared/deviceLocation";

const readDeviceGeohash = vi.fn<(precision: number) => Promise<string>>();
vi.mock("@/lib/shared/deviceLocation", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/deviceLocation")>()),
    readDeviceGeohash: (precision: number) => readDeviceGeohash(precision),
}));

import { GeohashFieldInput } from "@/components/runtime/GeohashFieldInput";

function renderInput() {
    const onChange = vi.fn();
    render(<GeohashFieldInput value="" onChange={onChange} testId="f-geo" />);
    return onChange;
}

describe("GeohashFieldInput — typing", () => {
    it("hands on a geohash typed in capitals in lowercase", () => {
        const onChange = renderInput();
        fireEvent.change(screen.getByTestId("f-geo"), { target: { value: "DR5REG" } });
        expect(onChange).toHaveBeenLastCalledWith("dr5reg");
    });
});

describe("GeohashFieldInput — Use device location", () => {
    beforeEach(() => { readDeviceGeohash.mockReset(); });

    it("fills the field with the device's geohash", async () => {
        readDeviceGeohash.mockResolvedValue("u0nd9");
        const onChange = renderInput();
        fireEvent.click(screen.getByTestId("f-geo-device"));
        await waitFor(() => expect(onChange).toHaveBeenCalledWith("u0nd9"));
        expect(screen.queryByTestId("f-geo-device-error")).toBeNull();
    });

    it("a device that gives no position says so and fills nothing", async () => {
        readDeviceGeohash.mockRejectedValue(new Error(DEVICE_LOCATION_UNREAD));
        const onChange = renderInput();
        fireEvent.click(screen.getByTestId("f-geo-device"));
        await waitFor(() => expect(screen.getByTestId("f-geo-device-error").textContent).toBe(DEVICE_LOCATION_UNREAD));
        expect(onChange).not.toHaveBeenCalled();
    });

    it("a read that throws shows its failure and gives the button back", async () => {
        readDeviceGeohash.mockRejectedValue(new Error("geolocation is blocked by policy"));
        const onChange = renderInput();
        fireEvent.click(screen.getByTestId("f-geo-device"));
        await waitFor(() => expect(screen.getByTestId("f-geo-device-error").textContent).toBe("geolocation is blocked by policy"));
        expect(onChange).not.toHaveBeenCalled();
        expect((screen.getByTestId("f-geo-device") as HTMLButtonElement).disabled).toBe(false);
    });
});
