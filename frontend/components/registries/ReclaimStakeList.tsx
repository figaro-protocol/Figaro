"use client";

/**
 * ReclaimStakeList — one address's registrations of one staked-intent family,
 * each a `ReclaimStakeRow`, under the read's own states (`RegistryListState`:
 * loading, failed, empty, list).
 *
 * `RegisteredClausesReclaim` lists the registered clauses with it and
 * `RegisteredAgreementsReclaim` the registered agreements. The caller reads its registry and says,
 * in `describe`, what one of its rows is: the registration's key, the gate's
 * target and the row's labels. A row offers its reclaim only to the wallet
 * that registered it, and none where the caller switches the act off
 * (`offersReclaim`).
 *
 * Test ids are `${family}s-reclaim-list` and `RegistryListState`'s own under
 * `${family}s-reclaim`.
 */

import type { ComponentProps, ReactNode } from "react";
import { RegistryListState } from "@/components/shared/RegistryListState";
import { ReclaimStakeRow } from "@/components/registries/ReclaimStakeRow";
import { hexEqual } from "@/lib/shared/evm";
import type { NetworkRead } from "@/lib/shared/networkRead";

type RowProps = ComponentProps<typeof ReclaimStakeRow>;

export function ReclaimStakeList<Row extends { registeredBy: string; blockNumber: bigint; stakeWithdrawn: boolean }>({
    family,
    read,
    rows,
    empty,
    signer,
    withdraw,
    refetch,
    describe,
    offersReclaim = true,
}: {
    family: RowProps["family"];
    read: NetworkRead<Row[]>;
    /** A narrowing of the read's rows, when the list shows a part of them. */
    rows?: Row[];
    empty: ReactNode;
    /** The connected wallet, when it is the address listed. */
    signer: `0x${string}` | undefined;
    withdraw: RowProps["withdraw"];
    refetch: RowProps["onReclaimed"];
    describe: (row: Row) => Pick<RowProps, "registrationKey" | "target" | "title" | "meta">;
    /** False where the list shows each row's stake state and offers no reclaim. */
    offersReclaim?: boolean;
}) {
    return (
        <RegistryListState
            read={read}
            rows={rows}
            testId={`${family}s-reclaim`}
            what={`the registered ${family}s`}
            loading={`Loading the registered ${family}s…`}
            empty={empty}
        >
            {(shown) => (
                <ul className="space-y-3" data-testid={`${family}s-reclaim-list`}>
                    {shown.map((row) => {
                        const described = describe(row);
                        return (
                            <ReclaimStakeRow
                                key={`${described.registrationKey}-${row.blockNumber.toString()}`}
                                family={family}
                                {...described}
                                stakeWithdrawn={row.stakeWithdrawn}
                                withdraw={withdraw}
                                onReclaimed={refetch}
                                signerIsRegistrant={offersReclaim && hexEqual(row.registeredBy, signer)}
                            />
                        );
                    })}
                </ul>
            )}
        </RegistryListState>
    );
}
