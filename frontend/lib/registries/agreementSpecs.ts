/**
 * agreementSpecs — the clause specs an agreement names, loaded from the list
 * of keys before anything is decided by them: the sign gate, which refuses a
 * clause whose spec is not loaded, and the public pin, which withholds one.
 */
import type { Agreement } from "@figaro-protocol/sdk";
import { parseClauseRegistryLogs } from "@figaro-protocol/sdk";
import { cachedGetContractEvents, historyRead } from "@/lib/core/eventCache";
import { KEY_REGISTRY_ABI, getKeyRegistry } from "@/lib/registries/contracts";
import { getClauseSpec, loadClauseSpec } from "@/lib/shared/clauseSpecSource";
import { hexEqual } from "@/lib/shared/evm";

/**
 * Load the spec of every clause of `agreement` the cache does not hold: one
 * read of the registrations (a withdrawn stake included, since an agreement
 * keeps its clauses), and none when nothing is missing. It never rejects: a
 * read that fails loads nothing and leaves its caller to refuse or withhold.
 * It is the party's own act, so a disagreement with a second reading does not
 * fail it (`HistoryReadOptions`); each spec is checked against its key.
 */
export async function loadAgreementSpecs(agreement: Agreement, chainId: number): Promise<void> {
    const missing = agreement.clauses.map((c) => c.clause).filter((key) => getClauseSpec(key) === undefined);
    if (missing.length === 0) return;
    const registry = getKeyRegistry();
    if (!registry) return;
    let registered;
    try {
        const logs = await cachedGetContractEvents(chainId, {
            address: registry, abi: KEY_REGISTRY_ABI, eventName: "Registered",
        }, await historyRead({ ownAct: true }));
        registered = parseClauseRegistryLogs(logs as Parameters<typeof parseClauseRegistryLogs>[0]).registered;
    } catch {
        return;
    }
    await Promise.allSettled(missing.map(async (key) => {
        const event = registered.find((r) => hexEqual(r.clauseKey, key));
        if (event) await loadClauseSpec(event.clauseKey, event.contentURI);
    }));
}
