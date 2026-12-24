/**
 * /data/explore, wallet layer, over a graph corpus that resolved empty for a
 * typed address (docs/OPEN_WORLD.md § 1 "No fallbacks — absence is the
 * representation"). The page may say the chain answered with nothing; it shows
 * no loading line and no error text. The harness and the error-text pattern
 * are `AppPagesReadStates.test.tsx`'s.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import "../support/noAnalyst";
import "../support/mounted";
import { WALLET } from "../support/parties";
import { render } from "@testing-library/react";
import { ERROR_TEXT, flush } from "../support/readStates";
import { present } from "@/lib/shared/networkRead";
import { emptyCorpus } from "../support/emptyCorpus";

const EMPTY_CORPUS = emptyCorpus();

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/data/explore", () => new URLSearchParams({ view: "wallet", wallet: WALLET })));
vi.mock("@/lib/data/graphCorpus", () => ({ useGraphCorpus: () => present(EMPTY_CORPUS) }));
// No member is registered, so the wallet has no profile: an answer, as the corpus's is.
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => (await import("../support/checkoutPageMock")).catalogsMock());

import { DataExplorer } from "@/components/data/DataExplorer";

/** Words a page may not show in a read's place when the read failed or came back empty. */

/** Let the page's effects run and its read's promise resolve. */

describe("/data/explore (wallet): a corpus that resolved empty", () => {
    it("the read resolves empty: absence, no loading line, no error text", async () => {
        const { container } = render(<DataExplorer />);
        await flush();
        const text = container.textContent ?? "";
        expect(text).toMatch(new RegExp(`No orders for ${WALLET.slice(0, 6)}`));
        expect(text).not.toMatch(/Reading the data and projecting the graphs/);
        expect(text).not.toMatch(ERROR_TEXT);
    });
});
