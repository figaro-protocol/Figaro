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
import { computeCheckoutHash, publicForm } from "@figaro-protocol/sdk";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { loadAgreementSpecs } from "@/lib/registries/agreementSpecs";
import { activeChain } from "@/lib/shared/chains";
import { agreementTransport, saveAgreementUri, type AgreementFetchOptions, type PinnedAgreement } from "@/lib/core/agreementFetch";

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
    // redacted. The projection is FAIL-CLOSED (a clause whose spec is not
    // loaded is withheld), so the specs are loaded first: without them, the
    // norm on the receiver's re-pin, it would withhold public clauses too.
    await loadAgreementSpecs(agreement, activeChain.id);
    const cid = await t.pinJSON(publicForm(agreement, specSource()));
    const uri = t.buildURI(cid);
    saveAgreementUri(options.holder, checkoutHash, uri);
    return { checkoutHash, cid, uri };
}
