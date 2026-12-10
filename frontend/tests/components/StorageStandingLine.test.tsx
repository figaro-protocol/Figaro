/**
 * StorageStandingLine — the browser's own answer about the storage that holds
 * a wallet's private content. With entries kept, the line asks the browser to
 * keep the storage (`persist()`) and shows what the browser then says; where
 * the browser offers no such call, it says so and shows no value.
 *
 * Mutations caught: showing a persistence the browser did not grant; showing
 * a number where the browser reports none; never asking the browser to keep
 * the storage when the holder keeps entries; asking when it keeps none.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { StorageStandingLine } from "@/components/runtime/StorageStandingLine";

const original = Object.getOwnPropertyDescriptor(navigator, "storage");

function setStorage(value: unknown) {
    Object.defineProperty(navigator, "storage", { value, configurable: true });
}

afterEach(() => {
    if (original) Object.defineProperty(navigator, "storage", original);
    else delete (navigator as unknown as { storage?: unknown }).storage;
});

describe("StorageStandingLine", () => {
    it("asks the browser to keep the storage, and shows the browser's answer and its estimate", async () => {
        let granted = false;
        const persist = vi.fn(async () => { granted = true; return true; });
        setStorage({ persist, persisted: async () => granted, estimate: async () => ({ usage: 2048, quota: 1024 * 1024 * 1024 }) });
        render(<StorageStandingLine count={3} />);
        await waitFor(() => expect(screen.getByTestId("storage-standing")).toBeTruthy());
        expect(persist).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId("storage-standing-persisted").textContent).toContain("says it keeps this storage");
        expect(screen.getByTestId("storage-standing-estimate").textContent).toContain("2.0 KiB used");
        expect(screen.getByTestId("storage-standing-estimate").textContent).toContain("1.0 GiB");
    });

    it("shows a refusal as the browser gave it", async () => {
        setStorage({ persist: async () => false, persisted: async () => false, estimate: async () => ({}) });
        render(<StorageStandingLine count={1} />);
        await waitFor(() => expect(screen.getByTestId("storage-standing")).toBeTruthy());
        expect(screen.getByTestId("storage-standing-persisted").textContent).toContain("may clear this storage");
        expect(screen.queryByTestId("storage-standing-estimate")).toBeNull();
    });

    it("does not ask while the holder keeps nothing", async () => {
        const persist = vi.fn(async () => true);
        setStorage({ persist, persisted: async () => false, estimate: async () => ({ usage: 0, quota: 10 }) });
        render(<StorageStandingLine count={0} />);
        await waitFor(() => expect(screen.getByTestId("storage-standing")).toBeTruthy());
        expect(persist).not.toHaveBeenCalled();
    });

    it("shows no value where the browser offers no storage manager", async () => {
        setStorage(undefined);
        render(<StorageStandingLine count={2} />);
        await waitFor(() => expect(screen.getByTestId("storage-standing-unanswered")).toBeTruthy());
        expect(screen.queryByTestId("storage-standing-estimate")).toBeNull();
        expect(screen.getByTestId("storage-standing-unanswered").textContent).not.toMatch(/\d/);
    });
});
