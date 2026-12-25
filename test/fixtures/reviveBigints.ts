/**
 * A captured chain answer as JSON holds it, `{"bigint": "1"}` for a big
 * integer, back to the values a viem client answers. It imports nothing.
 */
export const reviveBigints = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(reviveBigints);
    if (v && typeof v === "object") {
        if ("bigint" in v) return BigInt((v as { bigint: string }).bigint);
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, reviveBigints(x)]));
    }
    return v;
};
