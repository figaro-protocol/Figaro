/** What a test puts in, reads from, or clears of the browser's own state: the clipboard, localStorage and the page's agreement stores. */
import { vi } from "vitest";

/** A clipboard that records each write. */
export function clipboard() {
    const writeText = vi.fn(async (_t: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    return writeText;
}

/** Every designer key in localStorage, with its bytes. */
export function designerStorage(): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i)!;
        if (key.startsWith("figaro:designer:")) out[key] = window.localStorage.getItem(key);
    }
    return out;
}

/** Drops the agreement stores the page keeps on `window`, one per wallet, so the next read starts with none. */
export function freshAgreementStores() {
    delete (window as unknown as { __FIGARO_AGREEMENT_STORES__?: unknown }).__FIGARO_AGREEMENT_STORES__;
}
