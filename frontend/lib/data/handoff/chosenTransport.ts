/**
 * chosenTransport — the message transport a visitor names for this browser,
 * by its role name (`registerHandoffTransport`, `channel.ts`).
 *
 * The channel factory asks the named role first, then the others in their
 * order; a name no transport is registered under changes nothing. The name
 * is kept in this browser alone (device configuration, like
 * `walletConnectSetting.ts`): never pinned, never published. It is held in one
 * small store, so the card on `/endpoints` and the factory read one value.
 */
import { create } from "zustand";
import { readStorage, writeParsedStorage } from "@/lib/shared/storage";

/** The storage key of the named role. */
const CHOSEN_TRANSPORT_KEY = "figaro.message-transport";

/** The role name as stored, when `text` is one: non-empty once trimmed. */
function parseRole(text: string): string | null {
    const trimmed = text.trim();
    return trimmed === "" ? null : trimmed;
}

/** The role this browser names, read from storage; null when it names none. */
export function readChosenTransport(): string | null {
    const stored = readStorage(CHOSEN_TRANSPORT_KEY);
    return stored === null ? null : parseRole(stored);
}

/** The named role, as a store; read from storage when first used. */
export const useChosenTransport = create<{ role: string | null }>(() => ({
    role: readChosenTransport(),
}));

/** Name `role` for this browser; null clears it. Returns false, and stores
 *  nothing, when the name is empty or storage refuses the write. */
export function writeChosenTransport(role: string | null): boolean {
    return writeParsedStorage(CHOSEN_TRANSPORT_KEY, role, parseRole, (value) => useChosenTransport.setState({ role: value }));
}
