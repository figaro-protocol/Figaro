import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The one clipboard write. The browser may refuse it (permission denied, the
 * document not focused, an insecure context with no Clipboard API), so the
 * write resolves to whether it happened and never rejects: a caller shows
 * "Copied" only on `true`.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

/** How long a surface says "Copied" after a write that happened. */
const COPIED_SHOWN_MS = 2000;

/**
 * The one "copy, then say so for two seconds" state. `copy(text)` resolves to
 * whether the write happened; `copied` is true for `COPIED_SHOWN_MS` after a
 * write that did, and never after one the browser refused. The timer is
 * cleared when the component unmounts and restarted by a second copy.
 */
export function useCopied(): { copied: boolean; copy: (text: string) => Promise<boolean> } {
    const [copied, setCopied] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            if (timer.current !== null) clearTimeout(timer.current);
        };
    }, []);
    const copy = useCallback(async (text: string) => {
        const ok = await copyToClipboard(text);
        if (!ok || !mounted.current) return ok;
        setCopied(true);
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), COPIED_SHOWN_MS);
        return ok;
    }, []);
    return { copied, copy };
}
