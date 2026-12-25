/**
 * env — how the runtime's command-line tools (figaro-analyst, figaro-fetch,
 * figaro-run-sandboxed) read their environment variables.
 */

/** The value of `name`, or exit with `<tool>: missing env <name>`. */
export function requireEnv(name, tool) {
    const v = process.env[name];
    if (!v) {
        console.error(`${tool}: missing env ${name}`);
        process.exit(1);
    }
    return v;
}

/** The entries of a comma-separated value, trimmed; none when it is unset. */
export function commaList(value) {
    return (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
}
