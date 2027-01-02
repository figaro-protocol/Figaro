/** The sentence that names the required terms still empty, each by its clause
 *  and field, and by its order group where the caller names one. */
export function stillToFill(
    missing: readonly { clauseTitle: string; fieldLabel: string; groupLabel?: string }[],
): string {
    const named = missing.map((m) => `${m.clauseTitle} · ${m.fieldLabel}${m.groupLabel ? ` (${m.groupLabel})` : ""}`);
    return `Still to fill: ${named.join("; ")}`;
}
