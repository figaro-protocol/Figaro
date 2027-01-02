/**
 * A reader that only displays events, and has already rendered them, reads
 * again when a disagreement is found later, by any read of the page, and that
 * read fails, so rows a later comparison put in doubt leave the screen. A
 * reader whose rows a party acts on keeps them.
 *
 * Proves: `useWalletProcessIds` shows the wallet's process; a read made later
 * for a party's own act, which never fails, finds in the background that the
 * wallet's service holds an `OrderCommitted` the page's endpoint lacks; the
 * display list then reads as failed, not empty; the same hook marked for a party's own act keeps
 * its list. Does not prove: the failed-read line each page draws for its own
 * reader.
 */
import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

import { dropped, kept, second, state } from "../support/disagreementNet";
vi.mock("wagmi", () => ({ useChainId: () => state.chain }));
// The live watcher is `orderEventWatch.test.tsx`'s; here only the history read runs.
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));

import { useWalletProcessIds } from "@/hooks/useWalletProcessIds";
import { getCoreEvents } from "@/lib/core/indexer";
import { setSecondHistoryReader } from "@/lib/core/eventCache";
import { activeChain } from "@/lib/shared/chains";
import { presentValue } from "@/lib/shared/networkRead";
import { BUYER } from "../support/parties";

describe("a display reader already rendered, when a disagreement is found later", () => {
    it("reads again and fails; the same reader marked for a party's own act keeps its rows", async () => {
        state.page = [kept];
        state.second = [dropped, kept];
        const display = renderHook(() => useWalletProcessIds(BUYER));
        const act = renderHook(() => useWalletProcessIds(BUYER, { ownAct: true }));
        await waitFor(() => expect(presentValue(display.result.current)).toHaveLength(1));
        await waitFor(() => expect(presentValue(act.result.current)).toHaveLength(1));

        // The wallet connects; a read for a party's own act runs the comparison
        // in the background and never fails.
        setSecondHistoryReader({ id: "wallet", client: second() });
        await expect(getCoreEvents(activeChain.id, { ownAct: true })).resolves.toBeTruthy();

        // The display read is failed, never an empty list.
        await waitFor(() => expect(display.result.current.status).toBe("failed"));
        expect(presentValue(act.result.current)).toHaveLength(1);
    });
});
