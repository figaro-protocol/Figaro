/**
 * ThemeControl — the theme choice of docs/DESIGN_TOKENS.md §1 "Dark theme":
 * three states (the system's choice, light, dark), each drawn on `<html>`;
 * the choice kept in this browser and drawn again by the layouts' inline
 * script before first paint after a reload; and the theme taken off `<html>`
 * when the control leaves the page.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ThemeControl } from "@/components/ui/ThemeControl";
import { THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from "@/lib/shared/theme";

/** A `matchMedia` whose `prefers-color-scheme: dark` answer the test sets, and can change. */
function systemPrefers(dark: boolean) {
    const listeners = new Set<() => void>();
    const query = {
        matches: dark,
        media: "(prefers-color-scheme: dark)",
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    window.matchMedia = vi.fn(() => query) as unknown as typeof window.matchMedia;
    return {
        change(next: boolean) {
            query.matches = next;
            listeners.forEach((fn) => fn());
        },
    };
}

const html = () => document.documentElement;
const control = () => screen.getByRole("combobox", { name: "Theme" }) as HTMLSelectElement;

/** What a reload does before any bundle runs: a fresh `<html>`, then the layouts' inline script. */
function reloadPage() {
    html().className = "";
    new Function(THEME_INIT_SCRIPT)();
}

beforeEach(() => {
    localStorage.clear();
    html().className = "";
});

afterEach(() => {
    localStorage.clear();
    html().className = "";
});

describe("ThemeControl — three states", () => {
    it("offers the system's choice, light and dark, and starts on the system's choice", () => {
        systemPrefers(false);
        render(<ThemeControl />);
        expect([...control().options].map((o) => o.value)).toEqual(["system", "light", "dark"]);
        expect(control().value).toBe("system");
        expect(html().classList.contains("dark")).toBe(false);
    });

    it("follows the system while the choice is the system's, and its change", () => {
        const system = systemPrefers(true);
        render(<ThemeControl />);
        expect(html().classList.contains("dark")).toBe(true);
        act(() => system.change(false));
        expect(html().classList.contains("dark")).toBe(false);
    });

    it("draws dark when dark is chosen and light when light is chosen, whatever the system prefers", () => {
        systemPrefers(true);
        render(<ThemeControl />);
        fireEvent.change(control(), { target: { value: "light" } });
        expect(html().classList.contains("dark")).toBe(false);
        systemPrefers(false);
        fireEvent.change(control(), { target: { value: "dark" } });
        expect(html().classList.contains("dark")).toBe(true);
    });

    it("takes the theme off <html> when it leaves the page", () => {
        systemPrefers(false);
        const { unmount } = render(<ThemeControl />);
        fireEvent.change(control(), { target: { value: "dark" } });
        expect(html().classList.contains("dark")).toBe(true);
        unmount();
        expect(html().classList.contains("dark")).toBe(false);
    });
});

describe("ThemeControl — the choice survives a reload", () => {
    it("keeps the choice in this browser, draws it before first paint and shows it again", () => {
        systemPrefers(false);
        const { unmount } = render(<ThemeControl />);
        fireEvent.change(control(), { target: { value: "dark" } });
        expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
        unmount();

        reloadPage();
        expect(html().classList.contains("dark")).toBe(true);

        render(<ThemeControl />);
        expect(control().value).toBe("dark");
        expect(html().classList.contains("dark")).toBe(true);
    });

    it("a stored light choice holds against a system that prefers dark", () => {
        systemPrefers(true);
        localStorage.setItem(THEME_STORAGE_KEY, "light");
        reloadPage();
        expect(html().classList.contains("dark")).toBe(false);
        render(<ThemeControl />);
        expect(control().value).toBe("light");
        expect(html().classList.contains("dark")).toBe(false);
    });

    it("the script draws nothing where storage throws", () => {
        systemPrefers(true);
        const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("blocked");
        });
        expect(() => reloadPage()).not.toThrow();
        expect(html().classList.contains("dark")).toBe(false);
        getItem.mockRestore();
    });
});
