"use client";

/**
 * StakeRecipientField — the field for another address to receive a stake,
 * shown only after a claim was refused because the registrant's own wallet
 * would not take the transfer (`STAKE_REFUSED`). A wallet controlled by a key
 * alone always receives the native token; one that carries code (EIP-7702)
 * receives it only if that code accepts it. Both registries let the
 * registrant name the recipient of its stake, so the claim is sent again
 * with the address entered here. Every other claim pays the wallet that
 * posted the stake and never shows this field.
 */

import { useState } from "react";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { isValidAddress } from "@/lib/shared/evm";
import { STAKE_REFUSED } from "@/lib/registries/registryRevertMessages";

/** The state of the field beside one claim, from that claim's failure line. */
export function useStakeRecipient(error: string | null) {
    const [text, setText] = useState("");
    // Once a claim was refused the field stays: the next attempt clears the
    // failure line, and the address entered must outlive it.
    const [offered, setOffered] = useState(false);
    if (error === STAKE_REFUSED && !offered) setOffered(true);
    const entered = text.trim();
    const to = offered && isValidAddress(entered) ? (entered as `0x${string}`) : null;
    return {
        offered,
        text,
        setText,
        /** The address the next claim names, or null: the claim then pays the connected wallet. */
        to,
        /** Something is entered and it is not an address. */
        invalid: offered && entered !== "" && to === null,
        /** The field stands with no address in it: a claim to the same wallet would be refused again. */
        blocksClaim: offered && to === null,
    };
}

export type StakeRecipientState = ReturnType<typeof useStakeRecipient>;

export function StakeRecipientField({ recipient, testId }: { recipient: StakeRecipientState; testId: string }) {
    if (!recipient.offered) return null;
    return (
        <FormField
            label="Another wallet of yours, to receive the stake"
            inputId={testId}
            error={recipient.invalid ? "This is not a wallet address." : null}
        >
            <Input
                id={testId}
                data-testid={testId}
                type="text"
                placeholder="0x…"
                value={recipient.text}
                onChange={(e) => recipient.setText(e.target.value)}
                hasError={recipient.invalid}
                errorId={recipient.invalid ? `${testId}-error` : undefined}
                className="font-mono"
            />
            <p className="text-xs text-ink-muted mt-1">
                The stake is paid to the address you enter, and a transfer to a wrong address cannot be taken back. Check every character.
            </p>
        </FormField>
    );
}
