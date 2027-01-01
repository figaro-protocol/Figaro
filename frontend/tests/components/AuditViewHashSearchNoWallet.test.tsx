/**
 * The hash search of /audit/view searches the process the page shows, with
 * no wallet connected: the wallet signs, it is never a login.
 *
 * The join under test: the Core's `OrderCommitted` logs → the real
 * `useProcessOrders` that `ProcessAudit` calls → the real `HashVerifier`'s
 * search. The stand-ins are the node's log read, the agreement's transport and
 * the page's other panels, which this test does not read.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
// No wallet is connected: the network module names no address.
import { coreLogs, FIRST_ORDER, firstOrderLog, strangerOrderLog } from "../support/auditCoreLogsNet";
import "../support/auditPageNoPanels";
import { COORDINATOR, PROCESS, SELLER, TWO_NOTE_AGREEMENT } from "../support/parties";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { attestationLog, word } from "../lib/__fixtures__/coreLogs";

const net = vi.hoisted(() => ({ params: new URLSearchParams() }));

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/audit/view", () => net.params));
vi.mock("@/lib/core/agreementFetch", () => ({ fetchAgreement: async () => ({ status: "absent" }) }));
vi.mock("@/app/(app)/audit/_components/ProcessFinancialsView", () => ({ ProcessFinancialsView: () => null }));

import { computeCheckoutHash, withholdClauseContent, type Agreement } from "@figaro-protocol/sdk";
import { ProcessAuditClient } from "@/app/(app)/audit/view/ProcessAuditClient";
import { HashVerifier } from "@/app/(app)/audit/_components/HashVerifier";

const CHECKOUT = word(0xc0c1);
const OTHER_CHECKOUT = word(0xc0c9);

function search(hash: string) {
    fireEvent.click(screen.getByTestId("verify-mode-search"));
    fireEvent.change(screen.getByTestId("verify-search-input"), { target: { value: hash } });
}

describe("/audit/view hash search with no wallet connected", () => {
    beforeEach(() => {
        cleanup();
        net.params = new URLSearchParams({ process: PROCESS });
        coreLogs.logs = { OrderCommitted: [firstOrderLog(CHECKOUT), strangerOrderLog(OTHER_CHECKOUT)] };
    });

    it("finds the shown process's checkoutHash", async () => {
        render(<ProcessAuditClient />);
        search(CHECKOUT);
        const hit = await screen.findByTestId("verify-search-hit-0");
        expect(hit.textContent).toContain("checkoutHash");
        expect(hit.textContent).toContain(FIRST_ORDER);
    });

    it("searches only the shown process: another process's checkoutHash is no match", async () => {
        render(<ProcessAuditClient />);
        search(OTHER_CHECKOUT);
        await screen.findByTestId("verify-search-no-hits");
        expect(screen.queryByTestId("verify-search-hit-0")).toBeNull();
    });

    it("finds an attestation's fingerprint, which the evidence file's appendix lists", async () => {
        const contentRef = word(0xa77e);
        coreLogs.logs.Attestation = [
            attestationLog({ address: COORDINATOR, blockNumber: 5n, orderHash: FIRST_ORDER, processId: PROCESS, attester: SELLER, clauseId: word(0xc1), stage: 1, contentRef }),
        ];
        render(<ProcessAuditClient />);
        search(contentRef);
        const hit = await screen.findByTestId("verify-search-hit-0");
        expect(hit.textContent).toContain("attestation-content-ref");
        expect(hit.textContent).toContain(FIRST_ORDER);
    });
});

describe("the agreement mode over the public form", () => {
    it("rebuilds the root from an agreement whose private clause the public form withheld", () => {
        const signed = TWO_NOTE_AGREEMENT;
        const pinned: Agreement = { ...signed, clauses: [signed.clauses[0], withholdClauseContent(signed.clauses[1])] };
        render(<HashVerifier />);
        fireEvent.change(screen.getByTestId("verify-agreement-input"), { target: { value: JSON.stringify(pinned) } });
        fireEvent.change(screen.getByTestId("verify-agreement-expected"), { target: { value: computeCheckoutHash(signed) } });
        expect(screen.queryByTestId("verify-error")).toBeNull();
        expect(screen.getByTestId("verify-result-status").textContent).toContain("Matches");
    });
});
