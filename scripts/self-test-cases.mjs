// How a check script's `--self-test` reports its cases, as self_test_case
// (scripts/guard-common.sh) does for the shell guards: one line per case, every
// case is run whether or not an earlier one failed, then a count.

/** `check(label, holds)` reports one case; `finish()` prints the count and
 *  returns the exit status, 0 when every case holds and 1 when one does not. */
export function selfTestCases(tag, log = console.log) {
    let total = 0;
    let failed = 0;
    return {
        check(label, holds) {
            total++;
            if (!holds) failed++;
            log(`[${tag}] self-test: ${label} — ${holds ? "ok" : "FAIL"}`);
        },
        finish() {
            log(failed ? `[${tag}] self-test: ${failed} of ${total} cases failed` : `[${tag}] self-test: ${total} cases hold`);
            return failed ? 1 : 0;
        },
    };
}
