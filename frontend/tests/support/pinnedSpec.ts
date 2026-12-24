/**
 * A clause spec of a test's own in the spec cache, as the registry read puts
 * it there: the fetcher answers the spec's pinned bytes and the spec is
 * loaded under its clause key.
 */
import { loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "../lib/primeClauseSpecs";

type Pinned = ReturnType<typeof pinSpec>;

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
