"use client";

import { useEffect, useId, useSyncExternalStore } from "react";
import { Select } from "@/components/ui/Select";
import {
    PREFERS_DARK,
    THEME_CHOICES,
    applyThemeChoice,
    clearTheme,
    readThemeChoice,
    writeThemeChoice,
    type ThemeChoice,
} from "@/lib/shared/theme";
import { createVersionStore } from "@/lib/shared/versionStore";

const LABELS: Record<ThemeChoice, string> = {
    system: "System theme",
    light: "Light theme",
    dark: "Dark theme",
};

// The choice as an external store over this browser's storage. A choice made
// where storage refuses the write is held for this page's life in `unsaved`.
// Another tab's change arrives as a `storage` event.
let unsaved: ThemeChoice | null = null;
const changes = createVersionStore();

function subscribe(listener: () => void) {
    const unsubscribe = changes.subscribe(listener);
    window.addEventListener("storage", listener);
    return () => {
        unsubscribe();
        window.removeEventListener("storage", listener);
    };
}

function choose(next: ThemeChoice) {
    unsaved = writeThemeChoice(next) ? null : next;
    changes.bump();
}

const storedChoice = (): ThemeChoice => unsaved ?? readThemeChoice();
// Null while the prerendered shell hydrates: nothing is applied then, and the
// inline script's theme stands until the stored choice is read.
const noChoiceYet = (): ThemeChoice | null => null;

/**
 * The one control that chooses the theme: the system's choice (the default),
 * light or dark. It is the §7 `<Select>` shape, so it keeps the 44px target
 * (WCAG 2.5.5) and the focus ring (WCAG 2.4.7) of every other field; its name
 * comes from a visually hidden `<label>` (WCAG 4.1.2).
 *
 * The choice is kept in this browser only (`lib/shared/theme.ts`). While the
 * choice is `system`, a change of the system's preference redraws the page.
 * The layouts' inline script has already put the stored theme on `<html>`
 * before first paint; the control reads the same storage once hydrated, and
 * takes the theme off `<html>` when it unmounts, so a page without the
 * control (a marketing page reached by a client navigation) is drawn light.
 */
export function ThemeControl({ className }: { className?: string }) {
    const id = useId();
    const choice = useSyncExternalStore<ThemeChoice | null>(subscribe, storedChoice, noChoiceYet);

    useEffect(() => {
        if (choice === null) return;
        applyThemeChoice(choice);
        if (choice !== "system" || typeof window.matchMedia !== "function") return;
        const query = window.matchMedia(PREFERS_DARK);
        const follow = () => applyThemeChoice("system");
        query.addEventListener("change", follow);
        return () => query.removeEventListener("change", follow);
    }, [choice]);

    useEffect(() => clearTheme, []);

    return (
        <span className={className}>
            <label htmlFor={id} className="sr-only">
                Theme
            </label>
            <Select
                id={id}
                data-testid="theme-control"
                value={choice ?? "system"}
                onChange={(e) => choose(e.target.value as ThemeChoice)}
                className="w-auto"
            >
                {THEME_CHOICES.map((c) => (
                    <option key={c} value={c}>
                        {LABELS[c]}
                    </option>
                ))}
            </Select>
        </span>
    );
}
