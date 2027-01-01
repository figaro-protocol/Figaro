// Whether the chain holds every value a registered clause's
// `block.checkout.heldValues` hint names — the part of
// scripts/check-deployment.mjs that reads each clause registered in the list
// of keys under the clause kind, fetches its spec, and reads each hint through
// the reader its standard registers in the SDK (`readHeldValuesOutcome`,
// sdk/src/heldValues.ts). Its own module so
// scripts/test-check-deployment-held-values.mjs can run it against stand-in
// reads; check-deployment.mjs is a command and cannot be imported.
//
// Open world: the clauses are whatever the chain lists under the clause kind,
// and the hints whatever each spec declares. No clause id, no standard and no
// contract is named here.
//
// Per registered clause:
//   - a registration whose stake was withdrawn is passed over (it is not live);
//   - content that cannot be fetched, or whose key is not the registered key,
//     is NOT READ, a failure, never a pass;
//   - a spec that declares no hint is passed over;
//   - a hint entry that is malformed, or whose read fails or names a standard
//     nobody registered, is NOT READ, a failure;
//   - a hint that gives no contracts for this chain says nothing about it, and
//     is passed over;
//   - otherwise every value the hint names must be held on this chain, unless
//     the expectations file states it absent under "heldValuesAbsent" as
//     "<clauseKey>/<field>/<value>" — a stated divergence, never a skip; a
//     value stated absent that the chain holds fails, since the statement is
//     then stale;
//   - a statement under "heldValuesAbsent" that was not read against a live
//     clause fails, and says whether its clause is not registered or declares
//     no such value for this chain.

import { same } from "./same-hex.mjs";
import { errorMessage } from "../sdk/src/errorMessage.ts";

/**
 * `clauses`: `[{ key, uri, withdrawn }]`, one per registered clause key.
 * `fetchSpec(uri)`: the spec document, or null when it cannot be fetched.
 * `clauseKeyOf(spec)`: the list of keys' key of a spec (sdk `computeClauseKey`).
 * `specHeldValues(spec)`: `{ hints, malformed }` (sdk `specHeldValues`).
 * `readOutcome(hint)`: the hint's outcome on this chain (sdk `readHeldValuesOutcome`).
 * `absent`: the expectations file's `heldValuesAbsent` list.
 * `ok(label)`, `bad(label, why)`, `note(text)` record a result.
 */
export async function checkHeldValues({ clauses, fetchSpec, clauseKeyOf, specHeldValues, readOutcome, chainId, absent = [], ok, bad, note }) {
    const stated = new Set(absent.map((a) => String(a).toLowerCase()));
    const used = new Set();
    let undeclared = 0;
    let withdrawn = 0;
    for (const { key, uri, withdrawn: gone } of clauses) {
        const label = `clause ${key}`;
        if (gone) { withdrawn++; continue; }
        let spec = null;
        try {
            spec = await fetchSpec(uri);
        } catch {
            spec = null;
        }
        if (spec === null || spec === undefined) { bad(label, `not read — its content at ${uri} could not be fetched`); continue; }
        let derived;
        try {
            derived = clauseKeyOf(spec);
        } catch (e) {
            bad(label, `not read — the content at ${uri} is no clause spec (${errorMessage(e)})`);
            continue;
        }
        if (!same(derived, key)) {
            bad(label, `not read — the content at ${uri} has key ${derived}, not the registered key`);
            continue;
        }
        const { hints, malformed } = specHeldValues(spec);
        for (const field of malformed) bad(`${label} heldValues.${field}`, "not read — the entry is malformed");
        const entries = Object.entries(hints);
        if (entries.length === 0 && malformed.length === 0) { undeclared++; continue; }
        for (const [field, hint] of entries) {
            const where = `${label} heldValues.${field}`;
            const outcome = await readOutcome(hint);
            if (outcome.kind === "unhinted") { note(`${where}: the hint gives no contracts for chain ${chainId} — passed over`); continue; }
            if (outcome.kind === "unread") { bad(where, `not read — ${outcome.reason}`); continue; }
            for (const value of Object.keys(hint.values)) {
                const id = `${key}/${field}/${value}`.toLowerCase();
                const held = outcome.values.includes(value);
                if (stated.has(id)) {
                    used.add(id);
                    if (held) bad(`${where} ${value}`, "held on this chain, but the expectations state it absent (heldValuesAbsent is stale)");
                    else note(`${where} ${value}: not held on chain ${chainId}, as the expectations state (heldValuesAbsent)`);
                    continue;
                }
                if (held) ok(`${where} ${value} is held on chain ${chainId}`);
                else bad(`${where} ${value}`, `not held on chain ${chainId}: the contracts the hint names hold no such value`);
            }
        }
    }
    const live = new Set(clauses.filter((c) => !c.withdrawn).map((c) => String(c.key).toLowerCase()));
    for (const id of stated) {
        if (used.has(id)) continue;
        bad("heldValuesAbsent", live.has(id.split("/")[0])
            ? `${id} names no value its clause's hints hold for this chain`
            : `${id} names a value of a clause that is not registered, or whose stake was withdrawn`);
    }
    if (undeclared) note(`${undeclared} registered clause(s) declare no held values — passed over`);
    if (withdrawn) note(`${withdrawn} registered clause(s) have their stake withdrawn — passed over`);
}

/** The URL a content URI is read at through `gateway`: `ipfs://<cid…>` and
 *  `/ipfs/<cid…>` through the gateway, `https://` as it stands; null for
 *  anything else, or an IPFS URI with no gateway. */
export function contentUrl(uri, gateway) {
    const g = gateway?.replace(/\/$/, "");
    if (/^ipfs:\/\//.test(uri)) return g ? `${g}/ipfs/${uri.slice("ipfs://".length)}` : null;
    if (/^\/ipfs\//.test(uri)) return g ? `${g}${uri}` : null;
    if (/^https:\/\//.test(uri)) return uri;
    return null;
}

/** The response to a GET of `uri` where `contentUrl` reads it, bounded at 30 s;
 *  null where it reads none. */
export async function fetchContent(uri, gateway) {
    const url = contentUrl(uri, gateway);
    return url ? fetch(url, { signal: AbortSignal.timeout(30_000) }) : null;
}
