/**
 * A clause spec of a test's own in the spec cache, as the registry read puts
 * it there: the fetcher answers the spec's pinned bytes and the spec is
 * loaded under its clause key. `pinMinimalSpec` pins the least a spec holds.
 * One spec: `loadPinned` or `serveSpec`. Several:
 * `loadPinnedSpecs`. Beside the authored files of `clauses/`:
 * `loadPinnedBesideFiles`. None of them empties the cache: a test that wants
 * it empty first calls `_resetClauseSpecCache_TESTING_ONLY()` itself.
 */
import { loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { authoredSpec, canonicalFileBytes, pinSpec } from "../lib/primeClauseSpecs";

type Pinned = ReturnType<typeof pinSpec>;

/** The least a clause spec holds, pinned: version 1, one required string field `x`, and its design article when one is given. */
export function pinMinimalSpec(clauseId: string, title: string, article?: string): Pinned {
    return pinSpec({
        clauseId, version: 1, title, description: "d", fields: [{ name: "x", type: "string", required: true }],
        ...(article ? { block: { design: { article } } } : {}),
    });
}

/** The authored utility-token clause, pinned: it declares `token` as the
 *  designer's fill, which a design pins. */
export const utilityTokenPin = () => pinSpec(authoredSpec("figaro-utility-token"));

/** Load `pinned` (`pinSpec`'s answer) from `uri`. The fetcher stays set to its bytes. */
export async function loadPinned(pinned: Pinned, uri: string): Promise<void> {
    setClauseSpecFetcher(async () => pinned.bytes);
    await loadClauseSpec(pinned.clauseKey, uri);
}

/** Pin `spec` and load it; answers its clause key. */
export async function serveSpec(spec: Record<string, unknown>): Promise<Pinned["clauseKey"]> {
    const pinned = pinSpec(spec);
    await loadPinned(pinned, `mem://${String(spec.clauseId)}`);
    return pinned.clauseKey;
}

/** Load each of `pins` from its own address, `mem://<clause key>`. The fetcher
 *  stays set to answer each spec's bytes at its address and none at any other. */
export async function loadPinnedSpecs(...pins: Pinned[]): Promise<void> {
    const byUri = new Map(pins.map((p) => [`mem://${p.clauseKey}`, p.bytes]));
    setClauseSpecFetcher(async (uri) => byUri.get(uri) ?? "");
    for (const p of pins) await loadClauseSpec(p.clauseKey, `mem://${p.clauseKey}`);
}

/** Load each pinned spec of `at` from the address it stands under, beside the
 *  authored files. The fetcher stays set to answer each spec's bytes at its
 *  address and, at any other, the canonical bytes of the file the address
 *  names (`canonicalFileBytes`), as `primeClauseSpecs` leaves it. */
export async function loadPinnedBesideFiles(at: Readonly<Record<string, Pinned>>): Promise<void> {
    const byUri = new Map(Object.entries(at).map(([uri, p]) => [uri, p.bytes]));
    setClauseSpecFetcher(async (uri) => byUri.get(uri) ?? canonicalFileBytes(uri));
    for (const [uri, p] of Object.entries(at)) await loadClauseSpec(p.clauseKey, uri);
}
