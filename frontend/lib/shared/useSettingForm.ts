"use client";

/**
 * useSettingForm — the state of a form where a party types one value this
 * browser keeps: the text typed, whether the form is open, and why the last
 * save was refused. A value is refused with the setting's own reason
 * (`refusalOf`), or because this browser's storage refused the write, so
 * nothing is kept or dropped unseen. Changing what was typed removes the
 * refusal, which was about the earlier text.
 */
import { useState } from "react";
import { STORAGE_REFUSED_SETTING } from "@/lib/shared/storage";

export function useSettingForm({ held, write, refusalOf }: {
    /** What this browser keeps now, or null. */
    held: string | null;
    /** Keep a value. False when it was refused. */
    write: (text: string) => boolean;
    /** Why a typed value cannot be this setting, or null when it can. */
    refusalOf?: (text: string) => string | null;
}) {
    const [draft, setDraft] = useState("");
    const [editing, setEditing] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    /** Take what was typed. */
    const type = (text: string) => {
        setDraft(text);
        setRefusal(null);
    };

    /** Open the form on the value held, or on an empty one. */
    const startEditing = () => {
        setDraft(held ?? "");
        setEditing(true);
    };

    /** Close the form; nothing typed is kept. */
    const cancel = () => {
        setEditing(false);
        type("");
    };

    /** Keep `text`, by default what was typed, and close the form; or say why not. */
    const save = (text: string = draft) => {
        const refused = refusalOf?.(text) ?? (write(text) ? null : STORAGE_REFUSED_SETTING);
        if (refused === null) cancel();
        else setRefusal(refused);
    };

    return { draft, type, editing, refusal, startEditing, cancel, save };
}
