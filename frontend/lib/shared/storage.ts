/**
 * The one web-storage seam. Every read, write, removal and key listing of
 * localStorage ("local") or sessionStorage ("session", cleared when the tab
 * closes — for sensitive data like ephemeral private keys) goes through here.
 * Storage is absent on the server, may be disabled or refused (private mode, a
 * sandboxed frame) and may be full: a read then yields its fallback, a write
 * returns `false`, and nothing throws into the caller.
 */
import { bigintAsDecimal } from "@figaro-protocol/sdk";

export type StorageArea = "local" | "session";

function storageArea(area: StorageArea): Storage | null {
    if (typeof window === "undefined") return null;
    try {
        // Reading the property itself throws where storage is blocked.
        return (area === "local" ? window.localStorage : window.sessionStorage) ?? null;
    } catch {
        return null;
    }
}

/** The stored text under `key`, or null when none is held or storage is unavailable. */
export function readStorage(key: string, area: StorageArea = "local"): string | null {
    try {
        return storageArea(area)?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

/** Store `text` under `key`; false when storage is unavailable or refuses the write (quota). */
export function writeStorage(key: string, text: string, area: StorageArea = "local"): boolean {
    const storage = storageArea(area);
    if (!storage) return false;
    try {
        storage.setItem(key, text);
        return true;
    } catch {
        return false;
    }
}

export function removeStorage(key: string, area: StorageArea = "local"): void {
    try {
        storageArea(area)?.removeItem(key);
    } catch {
        // Nothing to remove where storage is unavailable.
    }
}

/** What a settings card says when a write of its setting was refused. */
export const STORAGE_REFUSED_SETTING = "This browser's storage refused the setting, so nothing was saved.";

/**
 * Keep a setting a visitor typed, under `key`: `text` is parsed, stored and
 * handed to `set`; null clears the key. Returns false, and stores nothing,
 * when `parse` refuses the text or storage refuses the write.
 */
export function writeParsedStorage(key: string, text: string | null, parse: (text: string) => string | null, set: (value: string | null) => void): boolean {
    if (text === null) {
        removeStorage(key);
        set(null);
        return true;
    }
    const parsed = parse(text);
    if (parsed === null) return false;
    if (!writeStorage(key, parsed)) return false;
    set(parsed);
    return true;
}

/** Every key held under `prefix`; empty where storage is unavailable. */
export function listStorageKeys(prefix: string, area: StorageArea = "local"): string[] {
    const storage = storageArea(area);
    if (!storage) return [];
    try {
        const out: string[] = [];
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (key !== null && key.startsWith(prefix)) out.push(key);
        }
        return out;
    } catch {
        return [];
    }
}

export function readJsonStorage<T>(key: string, fallback: T, area: StorageArea = "local"): T {
    const stored = readStorage(key, area);
    if (!stored) return fallback;
    try {
        return JSON.parse(stored) as T;
    } catch {
        return fallback;
    }
}

/** Store `value` as JSON (a bigint as its decimal string); false when the
 *  value cannot be serialized or the write is refused. */
export function writeJsonStorage<T>(key: string, value: T, area: StorageArea = "local"): boolean {
    let text: string;
    try {
        text = JSON.stringify(value, bigintAsDecimal);
    } catch {
        return false;
    }
    return writeStorage(key, text, area);
}

// ── Whether this browser keeps the origin's storage under pressure ──────────
// A browser may clear an origin's storage when it runs short of space, unless
// the origin's storage is persistent (WHATWG Storage Standard, `persist()`).
// Firefox asks the user; Chromium and Safari decide with no prompt. The answer
// is the browser's, read from it, and never assumed.

/** What the browser says of this origin's storage: whether it is persistent,
 *  and the bytes used and the quota it reports. A field is null where the
 *  browser does not offer the call or the call fails. */
export interface StorageStanding {
    persisted: boolean | null;
    usage: number | null;
    quota: number | null;
}

function storageManager(): StorageManager | null {
    return typeof navigator !== "undefined" && navigator.storage ? navigator.storage : null;
}

/** The browser's own account of this origin's storage (`persisted()` and
 *  `estimate()`), or null where it offers neither call. */
export async function readStorageStanding(): Promise<StorageStanding | null> {
    const manager = storageManager();
    const canPersisted = typeof manager?.persisted === "function";
    const canEstimate = typeof manager?.estimate === "function";
    if (!manager || (!canPersisted && !canEstimate)) return null;
    let persisted: boolean | null = null;
    let usage: number | null = null;
    let quota: number | null = null;
    try {
        if (canPersisted) persisted = await manager.persisted();
    } catch {
        persisted = null;
    }
    try {
        if (canEstimate) {
            const estimate = await manager.estimate();
            usage = typeof estimate.usage === "number" ? estimate.usage : null;
            quota = typeof estimate.quota === "number" ? estimate.quota : null;
        }
    } catch {
        usage = null;
        quota = null;
    }
    return { persisted, usage, quota };
}

/** Ask the browser to keep this origin's storage under pressure (`persist()`).
 *  The browser's answer; null where it offers no such call or the call fails. */
export async function askStoragePersistence(): Promise<boolean | null> {
    const manager = storageManager();
    if (!manager || typeof manager.persist !== "function") return null;
    try {
        return await manager.persist();
    } catch {
        return null;
    }
}
