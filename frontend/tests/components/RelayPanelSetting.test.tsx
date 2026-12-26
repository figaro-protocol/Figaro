/**
 * RelayPanel — the wallet's own relay setting. A write this browser's
 * storage refuses says so in the words every settings card uses
 * (`STORAGE_REFUSED_SETTING`); a write that is kept says nothing.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RelayPanel } from "@/components/runtime/RelayPanel";
import { present } from "@/lib/shared/networkRead";
import { STORAGE_REFUSED_SETTING } from "@/lib/shared/storage";

const NO_RELAYS = present({ relay: null, passing: [], checks: [] });

function saveSetting(kept: boolean) {
    const onSetting = vi.fn(() => kept);
    render(<RelayPanel relays={{ read: NO_RELAYS, relay: null, setting: null, setSetting: onSetting, choose: () => {} }} testIdPrefix="order" />);
    fireEvent.change(screen.getByTestId("order-relay-setting-input"), { target: { value: "https://relay.example" } });
    fireEvent.click(screen.getByTestId("order-relay-setting-save"));
    return onSetting;
}

describe("RelayPanel — the relay setting", () => {
    it("a write storage refuses says the storage refused the setting", () => {
        const onSetting = saveSetting(false);
        expect(onSetting).toHaveBeenCalledWith("https://relay.example");
        expect(screen.getByTestId("order-relay-setting-refused").textContent).toBe(STORAGE_REFUSED_SETTING);
    });

    it("a write that is kept shows no refusal", () => {
        saveSetting(true);
        expect(screen.queryByTestId("order-relay-setting-refused")).toBeNull();
    });
});
