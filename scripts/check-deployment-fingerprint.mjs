// The fingerprint part of scripts/check-deployment.mjs, apart so that
// scripts/test-check-deployment-fingerprint.mjs runs it with no node.
//
// The checkout's deployment fingerprint (frontend/lib/shared/deploymentFingerprint.ts)
// hashes the record's address fields listed between its `fingerprint-fields`
// markers. When the record the page reads lacks any of them, the checkout shows
// no fingerprint at all (its `canonicalSerialization` returns null), since a hash
// over a partial set would match no record a reader can extract from.
//
// So the rule has two halves:
//   - a field the record HOLDS must be a 40-hex address, always: a record that
//     writes something there claims an address, and a reader following the
//     documented recipe (docs-site/site/protocol/contracts.mdx) would extract it;
//   - a field the record does NOT hold (absent, or the empty string a deploy
//     writes for a contract it did not deploy) fails, unless the expectations
//     file, written before the deployment, names it under "fingerprintAbsent".
//     A named field is reported: the checkout shows no fingerprint for that
//     deployment. An expectations file with no such list requires the whole set,
//     so a public network's record that loses a field fails here.
// Which deployment may lack a field is said by that deployment's own expectations
// file, never by a rule about kinds of network. The commit-time guard
// holds only that the helper and the
// recipe name the same fields.

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** The record keys the helper hashes, sorted: the quoted names between its
 *  `fingerprint-fields:start` and `fingerprint-fields:end` markers. */
export function fingerprintFields(helperSource) {
    const start = helperSource.indexOf("fingerprint-fields:start");
    const end = helperSource.indexOf("fingerprint-fields:end");
    const block = start >= 0 && end > start ? helperSource.slice(start, end) : "";
    const fields = [...block.matchAll(/^ +"([a-zA-Z0-9]+)",$/gm)].map((m) => m[1]);
    if (fields.length === 0) throw new Error("no fields between the fingerprint-fields markers of the helper");
    return fields.sort();
}

/** Whether a record holds something under a field: present and not the empty
 *  string a deploy writes for a contract it did not deploy. */
const isHeld = (raw) => raw !== undefined && raw !== null && raw !== "";

/** What the expectations file says under "fingerprintAbsent", unchecked. */
const namedAbsent = (expected) => expected?.fingerprintAbsent ?? [];

/** The fingerprinted fields read against one record and its expectations.
 *  `failures`: each field held as something other than an address, and each
 *  field not held that the expectations do not name, with what the record
 *  holds there ("" when nothing). `withheld`: each field not held that the
 *  expectations name under "fingerprintAbsent" — the checkout shows no
 *  fingerprint for this deployment. */
export function fingerprintCheck(helperSource, record, expected) {
    const fields = fingerprintFields(helperSource);
    const named = namedAbsent(expected);
    if (!Array.isArray(named)) throw new Error("expectations: fingerprintAbsent must be a list of record keys");
    for (const f of named) {
        if (!fields.includes(f)) throw new Error(`expectations: fingerprintAbsent names ${f}, which the fingerprint does not hash`);
    }
    const failures = [];
    const withheld = [];
    for (const field of fields) {
        const raw = record[field];
        if (isHeld(raw)) {
            if (typeof raw !== "string" || !ADDRESS_RE.test(raw)) failures.push({ field, value: String(raw) });
        } else if (named.includes(field)) {
            withheld.push(field);
        } else {
            failures.push({ field, value: "" });
        }
    }
    return { failures, withheld };
}

/** Whether the record's `key` is a contract this deployment does not hold, as
 *  its expectations state: the record holds nothing there (absent, or the empty
 *  string) and "fingerprintAbsent" names it. script/DeployBase.s.sol deploys the
 *  swap coordinator only where SWAP_ROUTER is set; a deployment with none names
 *  `witnessSwapAndCommitCoordinator` there, and
 *  scripts/check-deployment.mjs then reads no code and no link of it. A key the
 *  record holds is never stated absent, whatever the list says. */
export function statedAbsent(record, expected, key) {
    const raw = record[key];
    const named = namedAbsent(expected);
    return !isHeld(raw) && Array.isArray(named) && named.includes(key);
}
