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
import { STORAGE_REFUSED_SETTING } from "@/lib/shared/storage";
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
    const [draft, setDraft] = useState("");
    const [check, setCheck] = useState<A | ContractCheckRefusal | null>(null);
    const [checking, setChecking] = useState(false);
    const [editing, setEditing] = useState(false);
    const [named, setNamed] = useState<`0x${string}` | null>(() => read());
    const publicClient = usePublicClient({ chainId: activeChain.id });

    const runCheck = async () => {
        if (!publicClient) {
            setCheck({ status: "refused", reason: "This page has no reader of the chain open, so the address cannot be checked." });
            return;
        }
        setChecking(true);
        setCheck(null);
        try {
            setCheck(await runRoleCheck(publicClient, draft));
        } finally {
            setChecking(false);
        }
    };

    const accept = () => {
        if (check?.status !== "answers") return;
        if (write(addressOf(check as A))) {
            setNamed(read());
            setEditing(false);
            setDraft("");
            setCheck(null);
        } else {
            setCheck({ status: "refused", reason: STORAGE_REFUSED_SETTING });
        }
    };

    const clear = () => {
        if (write(null)) setNamed(null);
    };

    /** Open the form on the address named, or on an empty one. */
    const startEditing = () => {
        setDraft(named ?? "");
        setEditing(true);
    };

    /** Close the form; nothing typed is kept. */
    const cancel = () => {
        setEditing(false);
        setCheck(null);
    };

    /** Take what was typed; any earlier check no longer applies. */
    const type = (text: string) => {
        setDraft(text);
        setCheck(null);
    };

    return { draft, type, check, checking, editing, named, runCheck, accept, clear, startEditing, cancel };
}
