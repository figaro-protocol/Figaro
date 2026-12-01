// The fingerprint part of scripts/check-deployment.mjs, apart so that
// scripts/test-check-deployment-fingerprint.mjs runs it with no node.
//
// The checkout's deployment fingerprint (frontend/lib/shared/deploymentFingerprint.ts)
// hashes the record's address fields listed between its `fingerprint-fields`
// markers. A deployment record is a fact about the chain: every one of those
// fields must stand in it as a 40-hex address, or a reader following the
// documented recipe (docs-site/site/protocol/contracts.mdx) extracts nothing for
// it and reproduces another hash. This is checked against a deployment, where
// the record is read; the commit-time guard (scripts/lint-deployment-fingerprint.sh)
// holds only that the helper and the recipe name the same fields.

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

/** Each fingerprinted field the record does not hold as a 40-hex address,
 *  with what the record holds there ("" when nothing). */
export function fingerprintFieldsNotInRecord(helperSource, record) {
    return fingerprintFields(helperSource)
        .map((field) => ({ field, value: typeof record[field] === "string" ? record[field] : "" }))
        .filter(({ value }) => !/^0x[0-9a-fA-F]{40}$/.test(value));
}
