"use client";

/**
 * useContractSettingForm — the state of a card on `/endpoints` where a party
 * names a contract for one role of the composition layer in this browser
 * (`contractSetting.ts`): the address typed, the page's check of it on the
 * chain, and the steps to name it, change it and clear it.
 *
 * The role's own module supplies the setting's read and write and the check;
 * the card supplies its words. An address is named only after its check
 * answered, and a write that storage refuses is shown as a refusal, so
 * nothing is saved unseen (`SwapCoordinatorSetting`, `QuoteTokenSetting`).
 */
import { useState } from "react";
import { usePublicClient } from "wagmi";
import { activeChain } from "@/lib/shared/chains";
import { useSettingForm } from "@/lib/shared/useSettingForm";
import type { ContractCheckRefusal } from "@/lib/composability/contractSetting";

/** The client a check reads the chain with. */
type CheckClient = NonNullable<ReturnType<typeof usePublicClient>>;

export interface ContractSettingFormArgs<A extends { status: "answers" }> {
    /** The contract this browser names for the role on the page's chain. */
    read: () => `0x${string}` | null;
    /** Name an address for the role; null clears it. False when refused. */
    write: (address: string | null) => boolean;
    /** The role's check of a typed address on the chain. */
    check: (publicClient: CheckClient, address: string) => Promise<A | ContractCheckRefusal>;
    /** The address an answered check names. */
    addressOf: (answer: A) => `0x${string}`;
}

/** The form's state and its steps, for one role's card. */
export function useContractSettingForm<A extends { status: "answers" }>({ read, write, check: runRoleCheck, addressOf }: ContractSettingFormArgs<A>) {
    const [check, setCheck] = useState<A | ContractCheckRefusal | null>(null);
    const [checking, setChecking] = useState(false);
    const [named, setNamed] = useState<`0x${string}` | null>(() => read());
    const form = useSettingForm({ held: named, write });
    const publicClient = usePublicClient({ chainId: activeChain.id });

    const runCheck = async () => {
        if (!publicClient) {
            setCheck({ status: "refused", reason: "This page has no reader of the chain open, so the address cannot be checked." });
            return;
        }
        setChecking(true);
        setCheck(null);
        try {
            setCheck(await runRoleCheck(publicClient, form.draft));
        } finally {
            setChecking(false);
        }
    };

    const accept = () => {
        if (check?.status !== "answers") return;
        form.save(addressOf(check as A));
        setNamed(read());
        setCheck(null);
    };

    const clear = () => {
        if (write(null)) setNamed(null);
    };

    /** Close the form; nothing typed is kept. */
    const cancel = () => {
        form.cancel();
        setCheck(null);
    };

    /** Take what was typed; any earlier check no longer applies. */
    const type = (text: string) => {
        form.type(text);
        setCheck(null);
    };

    // What a check found stands in place of an earlier refused write.
    const refusal = check?.status === "refused" ? check.reason : check || checking ? null : form.refusal;

    return { ...form, type, check, refusal, checking, named, runCheck, accept, clear, cancel };
}
