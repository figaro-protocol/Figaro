/** What a test puts in, reads from, or clears of the browser's own state: the clipboard, the device's position, localStorage, the session's ECDH keys and the page's agreement stores. */
import { vi } from "vitest";

type WriteText = (text: string) => Promise<void>;
const recordingWrite = () => vi.fn(async (_t: string) => {});

/** A clipboard that records each write; or the one whose `writeText` a test
 *  gives (one that refuses, say); or, for `null`, a browser with no Clipboard
 *  API. Answers the `writeText` in place. */
export function clipboard(): ReturnType<typeof recordingWrite>;
export function clipboard<W extends WriteText | null>(writeText: W): W;
export function clipboard(writeText: WriteText | null = recordingWrite()) {
    Object.defineProperty(navigator, "clipboard", { value: writeText ? { writeText } : undefined, configurable: true });
    return writeText;
}

/** The browser's Geolocation API reports the position given, to within 10
 *  metres, or refuses for `null`. `vi.unstubAllGlobals()` undoes it. */
export function deviceAt(position: { lat: number; lon: number } | null) {
    vi.stubGlobal("navigator", {
        ...navigator,
        geolocation: {
            getCurrentPosition: (ok: PositionCallback, fail?: () => void) => {
                if (position) ok({ coords: { latitude: position.lat, longitude: position.lon, accuracy: 10 } } as GeolocationPosition);
                else fail?.();
            },
        },
    });
}

/** localStorage refuses every write, as a browser out of room does. Answers
 *  the spy; its `mockRestore()` lets writes through again. */
export const storageRefusesWrites = () => vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });

/** Every localStorage entry whose key starts with `prefix`: the key and its bytes. */
export function storageEntries(prefix: string): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i)!;
        if (key.startsWith(prefix)) out.push([key, window.localStorage.getItem(key)!]);
    }
    return out;
}

/** Every designer key in localStorage, with its bytes. */
export function designerStorage(): Record<string, string | null> {
    return Object.fromEntries(storageEntries("figaro:designer:"));
}

/** The key the visitor's own endpoint settings are stored under. */
export const USER_ENDPOINTS_KEY = "figaro.user-endpoints";

/** The visitor's own endpoint settings, as `/endpoints` stores them. */
export function setUserEndpoints(settings: Record<string, unknown>): void {
    window.localStorage.setItem(USER_ENDPOINTS_KEY, JSON.stringify(settings));
}

/** Takes the visitor's endpoint settings away. */
export function clearUserEndpoints(): void {
    window.localStorage.removeItem(USER_ENDPOINTS_KEY);
}

/** The session's key for the ECDH keys of a ceremony. */
export const ECDH_KEYS_STORAGE_KEY = "figaro-ecdh-keys";

/** Writes a keypair of `wallet` for `orderId`, stamped `createdAt`, straight
 *  into the session's store of ECDH keys beside what it holds: a key an
 *  earlier ceremony left. */
export function leftEcdhKeypair(wallet: string, orderId: string, createdAt: number): void {
    const store = JSON.parse(window.sessionStorage.getItem(ECDH_KEYS_STORAGE_KEY) ?? "{}");
    store[`${wallet.toLowerCase()}:${orderId}`] = { publicKeyHex: "0xpub", privateKeyHex: "0xpriv", createdAt };
    window.sessionStorage.setItem(ECDH_KEYS_STORAGE_KEY, JSON.stringify(store));
}

/** Drops the agreement stores the page keeps on `window`, one per wallet, so the next read starts with none. */
export function freshAgreementStores() {
    delete (window as unknown as { __FIGARO_AGREEMENT_STORES__?: unknown }).__FIGARO_AGREEMENT_STORES__;
}
