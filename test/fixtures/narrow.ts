/** The members of the union `T` whose `key` can hold `V`, each with `key` fixed to `V`. */
type Narrowed<T, K extends keyof T, V> = T extends unknown ? (V extends T[K] ? T & Record<K, V> : never) : never;

/**
 * Narrows a tagged union to the variant whose `key` holds `expected`, and
 * throws, naming what came back, when it holds anything else. A test that
 * asserts a field of one variant reads it through this, so the assertion
 * always runs and fails on the wrong variant instead of being skipped:
 *
 *     expect(narrow(result, "ok", false).errors[0].path).toBe("$.x");
 */
export function narrow<T, K extends keyof T, const V extends T[K]>(value: T, key: K, expected: V): Narrowed<T, K, V> {
    if (value[key] !== expected) {
        const shown = JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? `${v}n` : v));
        throw new Error(`expected ${String(key)} to be ${String(expected)}, got ${shown}`);
    }
    return value as Narrowed<T, K, V>;
}
