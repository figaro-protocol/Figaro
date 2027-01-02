"use client";

/**
 * RegisteredClausesReclaim — one address's registered clauses, each with a
 * stake-reclaim affordance when the connected wallet registered it.
 *
 * The address is the connected wallet's or the one `?wallet=0x…` names
 * (`OneAddressList`); with neither, the list's place says so and reads
 * nothing. Derived from chain events only: `useRegisteredClausesByWallet`
 * filters `Registered` to `registeredBy == subject` and folds
 * `WithdrawalRequested` in as `stakeWithdrawn` (the wallet-scoped read KEEPS
 * withdrawn rows, flagged). The article is read from the warm clause-spec cache
 * (`block.design.article`) — never a stored field. Each row is the shared
 * `ReclaimStakeRow` under `ReclaimStakeList` (the registered agreements' too), which owns its own
 * `useWithdrawGate({ kind: "clause", clauseKey })`, so the reclaim disables while
 * VERIFIED in-flight trades compose the clause and surfaces the party-private
 * caveat otherwise — the same pattern as ViewProcessDesignClient's reclaim.
 *
 * `/clauses/register` and the designer's landing both show this list. The
 * designer's landing switches the act off (`offersReclaim`): each row there
 * tells its stake state and offers no reclaim.
 *
 * States are `RegistryListState`'s: loading, failed (nothing), empty, list.
 */

import { useEffect, useRef } from "react";
import Link from "@/components/shared/Link";
import { OneAddressList, type ListedAddress } from "@/components/shared/RegistryListState";
import { useRegistryWriteVersion } from "@/lib/registries/registryWrites";
import type { RegisteredClauseEvent } from "@/lib/registries/useClauseRegistry";
import { useRegisteredClausesByWallet } from "@/lib/registries/useRegisterClause";
import { useWithdrawClause } from "@/lib/registries/useWithdrawStake";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { ReclaimStakeList } from "@/components/registries/ReclaimStakeList";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { truncateHex } from "@/lib/shared/formatHex";

export function RegisteredClausesReclaim({ offersReclaim = true }: { offersReclaim?: boolean }) {
    return (
        <OneAddressList testId="clauses-reclaim" what="registered clauses" publicHref="/registries?family=clauses">
            {(listed) => <ClauseReclaimRows {...listed} offersReclaim={offersReclaim} />}
        </OneAddressList>
    );
}

function ClauseReclaimRows({ subject, signer, offersReclaim }: ListedAddress & { offersReclaim: boolean }) {
    // The connected wallet's own list is what it reclaims from: a disagreement
    // with the wallet's service never fails it (`HistoryReadOptions`).
    const { read, refetch } = useRegisteredClausesByWallet(subject, { ownAct: !!signer });
    const { requestWithdrawal } = useWithdrawClause();
    // A registration confirmed by the form above is a write this scan ran
    // before: read the events again when the write signal changes.
    const writeVersion = useRegistryWriteVersion();
    const seenWriteVersion = useRef(writeVersion);
    useEffect(() => {
        if (seenWriteVersion.current === writeVersion) return;
        seenWriteVersion.current = writeVersion;
        void refetch();
    }, [writeVersion, refetch]);
    // Warm the spec cache so each row can read its `block.design.article`. The returned
    // state changes as specs resolve, re-rendering the rows against the cache.
    useClauseSpecs();

    return (
        <ReclaimStakeList
            family="clause"
            read={read}
            signer={signer}
            withdraw={requestWithdrawal}
            refetch={refetch}
            describe={clauseRow}
            offersReclaim={offersReclaim}
            empty={!signer ? "This address has registered no clauses." : (
                <>
                    You haven&apos;t registered any clauses yet.{" "}
                    <Link href="/clauses/register" className="underline">Register a clause</Link>{" "}
                    by pasting its spec, or browse the{" "}
                    <Link href="/clauses" className="underline">protocol-tier clauses</Link>{" "}
                    to see what&apos;s in force.
                </>
            )}
        />
    );
}

// The row's labels are the spec's own: a spec that declares no article
// shows none, and a spec not resolved names nothing — never a placeholder.
function clauseRow({ clauseKey }: RegisteredClauseEvent) {
    const spec = getClauseSpec(clauseKey);
    const article = spec?.hints?.article;
    return {
        registrationKey: clauseKey,
        target: { kind: "clause" as const, clauseKey },
        title: spec?.clauseId ?? truncateHex(clauseKey, { head: 10, tail: 6 }),
        meta: <>{article && <>article {article}</>}{article && spec && " · "}{spec && <>version {spec.version}</>}</>,
    };
}
