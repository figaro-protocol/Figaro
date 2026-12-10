/**
 * MessageTransportSetting — on /endpoints, the visitor names the message
 * transport this browser asks first, among the roles registered with the
 * channel factory, and the name is kept in this browser.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));

import { MessageTransportSetting } from "@/components/runtime/MessageTransportSetting";
import { registerHandoffTransport } from "@/lib/data/handoff/channel";
import { readChosenTransport, writeChosenTransport } from "@/lib/data/handoff/chosenTransport";

registerHandoffTransport("test-builder-mailbox", { serves: () => false, open: async () => { throw new Error("never opened"); } });

beforeEach(() => {
    window.localStorage.clear();
    writeChosenTransport(null);
});

describe("MessageTransportSetting", () => {
    it("offers every registered role, a builder's own among them, and keeps the one named in this browser", () => {
        render(<MessageTransportSetting />);
        expect(screen.getByTestId("message-transport-current").textContent).toMatch(/names no transport/);
        for (const role of ["e2e-message-bus", "wallet-inbox", "test-builder-mailbox"]) {
            expect(screen.getByTestId(`message-transport-${role}`)).toBeTruthy();
        }
        fireEvent.click(screen.getByTestId("message-transport-test-builder-mailbox"));
        expect(readChosenTransport()).toBe("test-builder-mailbox");
        expect(screen.getByTestId("message-transport-current").textContent).toBe("This browser asks test-builder-mailbox first.");
        fireEvent.click(screen.getByTestId("message-transport-none"));
        expect(readChosenTransport()).toBeNull();
    });

    it("a name kept from before that no transport is registered under is said to change nothing", () => {
        writeChosenTransport("a-role-gone");
        render(<MessageTransportSetting />);
        expect(screen.getByTestId("message-transport-current").textContent).toMatch(/no transport here is registered under/);
    });
});
