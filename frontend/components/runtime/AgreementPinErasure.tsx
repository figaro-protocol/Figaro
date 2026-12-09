"use client";

import { useCallback } from "react";
import { unpinAgreement } from "@/lib/core/agreementFetch";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";
import { PinErasureControl } from "@/components/runtime/PinErasureControl";

/**
 * Controller-erasure for a process's committed-agreement pins.
 *
 * The signed agreement is the highest-PII IPFS artifact. Like the member profile,
 * evidence bundle, and device evidence, it has an erasure affordance: a party
 * erases their pinned copies here — deliberately, once the process's data are
 * no longer needed. Never automatic: the committed
 * agreement is the Layer-3 dispute data an off-chain forum receives, so it must
 * outlive `resolveProcess`.
 *
 * Best-effort by construction: content addressing means this erases only THIS
 * wallet's copies; a counterparty node or a gateway may still hold them. It
 * reaches the pins the connected wallet witnessed on this chain, and forgets
 * that wallet's pointers only. Mirrors
 * the evidence-bundle "Unpin from IPFS" affordance it sits beside.
 */
export function AgreementPinErasure({ checkoutHashes }: { checkoutHashes: string[] }) {
    const holder = useWitnessHolder();
    const unpinOne = useCallback((checkoutHash: string) => unpinAgreement(holder, checkoutHash), [holder]);
    return (
        <PinErasureControl
            hashes={checkoutHashes}
            testidPrefix="agreement-pin-erasure"
            unpinOne={unpinOne}
            buttonLabel="Unpin agreement copies from IPFS"
            erasingLabel="Unpinning…"
            doneLabel={
                <>
                    Agreement copies unpinned from your IPFS node. Content addressing means a
                    counterparty node or a gateway may still hold them.
                </>
            }
        />
    );
}
