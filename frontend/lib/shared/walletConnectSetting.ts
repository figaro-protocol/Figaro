/**
 * walletConnectSetting — the WalletConnect project id a visitor enters for
 * this browser, so a wallet on a phone can connect by QR code.
 *
 * The build carries no project id. The visitor enters the id of its own
 * project, the page keeps it in this browser alone (never pinned, never
 * published: device configuration, like `userEndpoints.ts`), and the wallet
 * picker offers the QR connection only while an id is set
 * (`qrWalletConnector.ts`). An id is 32 hexadecimal characters; any other
 * text is refused and nothing is stored.
 *
 * The id is held in one small store, so the card that sets it on `/endpoints`
 * and the wallet picker of the same page read the same value.
 */
import { create } from "zustand";
import { readStorage, removeStorage, writeStorage } from "@/lib/shared/storage";

/** The storage key of the id. The marketing-bundle check
 *  (`scripts/check-marketing-bundle-no-wallet.mjs`) searches for it: the QR
 *  connector's loader reads it, so a marketing page that carries it carries
 *  the loader. */
export const WALLETCONNECT_PROJECT_ID_KEY = "figaro.walletconnect-project-id";

/** The id as stored, lowercased, when `text` is one (32 hexadecimal
 *  characters, surrounding spaces ignored); null for an empty or malformed
 *  value. */
export function parseWalletConnectProjectId(text: string): string | null {
    const trimmed = text.trim();
    return /^[0-9a-fA-F]{32}$/.test(trimmed) ? trimmed.toLowerCase() : null;
}

function readStored(): string | null {
    const stored = readStorage(WALLETCONNECT_PROJECT_ID_KEY);
    return stored === null ? null : parseWalletConnectProjectId(stored);
}

interface WalletConnectSettingState {
    /** The id this browser holds, or null when it holds none. */
    projectId: string | null;
}

/** The id this browser holds, as a store; read from storage when first used. */
export const useWalletConnectProjectId = create<WalletConnectSettingState>(() => ({
    projectId: readStored(),
}));

/** Keep `text` as this browser's id; null clears it. Returns false, and
 *  stores nothing, when the text is no id or storage refuses the write. */
export function writeWalletConnectProjectId(text: string | null): boolean {
    if (text === null) {
        removeStorage(WALLETCONNECT_PROJECT_ID_KEY);
        useWalletConnectProjectId.setState({ projectId: null });
        return true;
    }
    const projectId = parseWalletConnectProjectId(text);
    if (projectId === null) return false;
    if (!writeStorage(WALLETCONNECT_PROJECT_ID_KEY, projectId)) return false;
    useWalletConnectProjectId.setState({ projectId });
    return true;
}
