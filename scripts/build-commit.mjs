// The commit a build is made from, and its time, so that two builds of one
// commit write the same bytes. Both Next builds (frontend/, docs-site/) take
// their build id from `commitId`, in place of Next's random one, and the paper
// PDFs take their dates from `commitEpoch` through SOURCE_DATE_EPOCH, the
// variable reproducible builds name for it (reproducible-builds.org).
// Outside a git checkout each returns null and the tool's default stands.
import { execSync } from "node:child_process";

function git(args) {
    try {
        return execSync(`git ${args}`, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null;
    } catch {
        return null;
    }
}

/** The full hash of the commit checked out, or null. */
export function commitId() {
    return git("rev-parse HEAD");
}

/** SOURCE_DATE_EPOCH when set, else the checked-out commit's time in seconds, or null. */
export function commitEpoch() {
    return process.env.SOURCE_DATE_EPOCH || git("log -1 --format=%ct");
}
