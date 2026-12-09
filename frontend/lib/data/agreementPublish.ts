/**
 * agreementPublish.ts — pin a committed agreement's public form to IPFS.
 *
 * Every `private`-disposition clause is withheld from the pin, and the specs
 * the agreement names are first warmed from the list of keys (KeyRegistry's
 * `Registered` events), so the fail-closed projection withholds exactly the
 * private clauses. It sits in the data area because it reads the list of keys,
 * which the Core's tier (`lib/core/`, where the fetch side lives) may not.
 */
import type { Agreement } from "@figaro-protocol/sdk";
import { computeCheckoutHash, parseClauseRegistryLogs, publicForm } from "@figaro-protocol/sdk";
import { getClauseSpec, loadClauseSpec, specSource } from "@/lib/shared/clauseSpecSource";
import { KEY_REGISTRY_ABI, getKeyRegistry } from "@/lib/registries/contracts";
import { activeChain } from "@/lib/shared/chains";
import { cachedGetContractEvents, historyRead } from "@/lib/core/eventCache";
import { hexEqual } from "@/lib/shared/evm";
import { agreementTransport, saveAgreementUri, type AgreementFetchOptions, type PinnedAgreement } from "@/lib/core/agreementFetch";

/** Warm the clause specs the agreement's clauses reference into the module
 *  cache before `publicForm` decides what to withhold. `publicForm` is
 *  FAIL-CLOSED (an unknown clause is withheld), so a COLD private spec at pin
 *  time would over-redact a PUBLIC clause — and, without this warm step on the
 *  RECEIVER re-pin leg (a wallet that never composed the agreement, so never
 *  loaded the clause through a disposition-aware input), a cold spec is the norm.
 *  Reads the registry once and loads only the specs actually missing (the common
 *  warm path short-circuits with zero I/O). Best-effort: if the registry read or
 *  a spec load fails, the fail-closed projection over-redacts rather than leaking
 *  — the correct privacy-first direction, never a plaintext-private pin. */
async function warmAgreementSpecs(agreement: Agreement): Promise<void> {
    const missing = agreement.clauses.filter(
        (s) => getClauseSpec(s.clause) === undefined,
    );
    if (missing.length === 0) return;
    const addr = getKeyRegistry();
    if (!addr) return;
    let registered;
    try {
        // Minimal Registered read through the event cache + SDK log
        // parser, not the registries' reader. The withdraw fold is
        // irrelevant here: a committed agreement resolves its clauses regardless
        // of whether the registration stake was later reclaimed.
        const logs = await cachedGetContractEvents(activeChain.id, {
            address: addr,
            abi: KEY_REGISTRY_ABI,
            eventName: "Registered",
        }, await historyRead());
        registered = parseClauseRegistryLogs(logs as Parameters<typeof parseClauseRegistryLogs>[0]).registered;
    } catch {
        return; // can't warm → publicForm withholds the unknown specs (safe)
    }
    await Promise.allSettled(
        missing.map((s) => {
            const event = registered.find((r) => hexEqual(r.clauseKey, s.clause));
            return event ? loadClauseSpec(event.clauseKey, event.contentURI) : Promise.resolve(undefined);
        }),
    );
}

/** Pin an agreement to IPFS (network SSoT) and remember its URI locally for
 *  `options.holder`, the wallet that witnessed it; with no holder the pin is
 *  made and no pointer is kept. */
export async function publishAgreement(
    agreement: Agreement,
    options: AgreementFetchOptions = {},
): Promise<PinnedAgreement> {
    const checkoutHash = computeCheckoutHash(agreement);
    const t = agreementTransport(options);
    // Withhold every `private`-disposition clause from the PUBLIC pin — a paid-
    // edge value's plaintext never lands on public IPFS or in a shareable audit
    // bundle. The withheld leaf is identical, so `checkoutHash` is unchanged and
    // any reader still verifies the root + every public clause. The signed and
    // counterparty-relayed forms keep plaintext; only this standalone pin is
    // redacted. Warm the specs first so the FAIL-CLOSED projection is exact —
    // otherwise a cold private spec (common on the receiver re-pin) would leak.
    await warmAgreementSpecs(agreement);
    const cid = await t.pinJSON(publicForm(agreement, specSource()));
    const uri = t.buildURI(cid);
    saveAgreementUri(options.holder, checkoutHash, uri);
    return { checkoutHash, cid, uri };
}
