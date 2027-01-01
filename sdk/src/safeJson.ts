/**
 * safeJson — prototype-pollution defense for parsed envelopes.
 *
 * Untrusted JSON (a relayed commitment envelope, IPFS content, any network
 * body) may carry `__proto__`, `constructor`, or `prototype` keys. Modern V8
 * does not install these as prototype links during `JSON.parse()`, but the
 * parsed object retains them as own properties — downstream `Object.assign`
 * or spread then triggers the prototype-setter side effect and contaminates
 * `Object.prototype` globally.
 */

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * `JSON.parse` reviver that drops `__proto__`, `constructor`, and
 * `prototype` keys to defuse prototype-pollution:
 *
 *   const data = JSON.parse(json, strippingReviver);
 */
export function strippingReviver(key: string, value: unknown): unknown {
    if (DANGEROUS_KEYS.has(key)) return undefined;
    return value;
}

/**
 * Write a value as an own, enumerable, writable property, whatever its name.
 * An assignment to `__proto__` on a plain object sets its prototype instead,
 * and the value is lost; the object keeps the ordinary prototype, so a caller
 * reads it as it reads any parsed JSON.
 */
export function setOwnField(out: Record<string, unknown>, name: string, value: unknown): void {
    Object.defineProperty(out, name, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * The path of the first `__proto__`, `constructor` or `prototype` key at any
 * depth of `value` (`$.fields[0].constructor`), or `null` when it carries
 * none. A document hashed with such a key hashes bytes no reader parsing with
 * `strippingReviver` reproduces.
 */
export function strippedKeyPath(value: unknown, path = "$"): string | null {
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const found = strippedKeyPath(value[i], `${path}[${i}]`);
            if (found !== null) return found;
        }
        return null;
    }
    if (value === null || typeof value !== "object") return null;
    for (const key of Object.keys(value)) {
        if (DANGEROUS_KEYS.has(key)) return `${path}.${key}`;
        const found = strippedKeyPath((value as Record<string, unknown>)[key], `${path}.${key}`);
        if (found !== null) return found;
    }
    return null;
}

/**
 * Parse a JSON string with prototype-pollution defenses. Returns `null`
 * on parse failure or if the input is not a string.
 */
export function safeJsonParse<T = unknown>(text: unknown): T | null {
    if (typeof text !== "string") return null;
    try {
        return JSON.parse(text, strippingReviver) as T;
    } catch {
        return null;
    }
}

/**
 * Minimal Response duck-type — accepts the standard Fetch `Response` plus
 * any test stub or fetcher abstraction that exposes the same OK/text shape.
 */
export interface SafeJsonResponse {
    ok: boolean;
    text(): Promise<string>;
}

/**
 * Read a response body as text and pipe through `safeJsonParse`. Returns
 * `null` if the response is not OK or the body fails to parse. Use this
 * instead of `await res.json()` for any network-fetched, attacker-influenceable
 * content (IPFS pins, registry endpoints, external APIs, postMessage payloads).
 *
 * Accepts the standard Fetch `Response` plus any duck-typed `{ ok, text }`
 * stub for testing or alternate fetcher abstractions.
 */
export async function safeJsonFromResponse<T = unknown>(res: SafeJsonResponse): Promise<T | null> {
    if (!res.ok) return null;
    try {
        const text = await res.text();
        return safeJsonParse<T>(text);
    } catch {
        return null;
    }
}
