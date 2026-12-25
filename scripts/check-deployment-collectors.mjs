// What a part of scripts/check-deployment.mjs reports through, gathered in
// lists for that part's test.

export function collectors() {
    const passed = [];
    const failed = [];
    const notes = [];
    return {
        passed,
        failed,
        notes,
        ok: (l) => passed.push(l),
        bad: (l, why) => failed.push(`${l}: ${why}`),
        note: (n) => notes.push(n),
    };
}
