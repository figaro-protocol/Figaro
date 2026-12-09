/**
 * The visitor's theme: light, dark, or the system's choice (the default),
 * kept in this browser's localStorage through the one storage seam
 * (`storage.ts`) and sent nowhere. The `dark` class on `<html>` turns the
 * palette over (`designTokenValues.ts` `darkColorTokens`, written as custom
 * properties by `tailwind.config.ts`). docs/DESIGN_TOKENS.md §1 "Dark theme".
 */
import { readStorage, writeStorage } from "@/lib/shared/storage";

export type ThemeChoice = "system" | "light" | "dark";

/** The three choices, in the order the control offers them. */
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];

/** The localStorage key the choice is kept under. */
export const THEME_STORAGE_KEY = "figaro.theme";

/** The query the system's choice is read from. */
export const PREFERS_DARK = "(prefers-color-scheme: dark)";

function isThemeChoice(value: unknown): value is ThemeChoice {
    return typeof value === "string" && (THEME_CHOICES as readonly string[]).includes(value);
}

/** The stored choice; `system` when none is stored, storage is unavailable or the value is not a choice. */
export function readThemeChoice(): ThemeChoice {
    const stored = readStorage(THEME_STORAGE_KEY);
    return isThemeChoice(stored) ? stored : "system";
}

/** Keep `choice` in this browser; false when storage refuses it. */
export function writeThemeChoice(choice: ThemeChoice): boolean {
    return writeStorage(THEME_STORAGE_KEY, choice);
}

/** Whether `choice` draws the dark theme, given whether the system prefers dark. */
export function isDarkTheme(choice: ThemeChoice, systemPrefersDark: boolean): boolean {
    return choice === "dark" || (choice === "system" && systemPrefersDark);
}

/** Whether the system prefers dark; false where `matchMedia` is absent. */
export function systemPrefersDark(): boolean {
    return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PREFERS_DARK).matches;
}

/** Put the theme `choice` resolves to on `<html>`. */
export function applyThemeChoice(choice: ThemeChoice): void {
    document.documentElement.classList.toggle("dark", isDarkTheme(choice, systemPrefersDark()));
}

/** Take the theme off `<html>`, back to the canonical light one: a page that
 *  offers no choice (the marketing pages) is drawn light. */
export function clearTheme(): void {
    document.documentElement.classList.remove("dark");
}

/**
 * The inline script the `(app)` and `(tools)` layouts render before their
 * header, so `<html>` carries the stored theme before first paint and the page
 * never flashes the other one. It runs before any bundle loads, so it cannot
 * import `storage.ts`; it reads the same key and applies the same rule as
 * `readThemeChoice` and `isDarkTheme`, and does nothing where storage or
 * `matchMedia` throws. The static export's post-build pass lists its SHA-256
 * in each page's Content-Security-Policy (`scripts/csp-inline-hashes.mjs`).
 */
export const THEME_INIT_SCRIPT =
    `(function(){try{var c=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});` +
    `var d=c==="dark"||(c!=="light"&&window.matchMedia(${JSON.stringify(PREFERS_DARK)}).matches);` +
    `document.documentElement.classList.toggle("dark",d);}catch(e){}})();`;
