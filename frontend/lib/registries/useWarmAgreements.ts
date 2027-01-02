import { useEffect } from "react";
import { useRegisteredAgreementsVersion, warmRegisteredAgreement } from "@/lib/registries/useAgreementRegistry";

/** Read registered agreements into this tab's cache, and render again as each
 *  document is read and verified, for a surface that reads them back through
 *  `getRegisteredAgreement`. `rows` are registrations with the address each
 *  was filed under, `bound` the keys a design binds, by order. Each is read
 *  again when a new value of it arrives, so a caller that builds one in its
 *  render memoizes it. Returns the cache's version, which a memo over the
 *  documents takes as a dependency. */
export function useWarmAgreements(
    rows: readonly { agreementHash: `0x${string}`; contentURI?: string }[] | null | undefined,
    bound?: Readonly<Record<string, `0x${string}`>>,
): number {
    useEffect(() => {
        for (const row of rows ?? []) warmRegisteredAgreement(row.agreementHash, row.contentURI);
    }, [rows]);
    useEffect(() => {
        for (const agreementHash of Object.values(bound ?? {})) warmRegisteredAgreement(agreementHash);
    }, [bound]);
    return useRegisteredAgreementsVersion();
}
