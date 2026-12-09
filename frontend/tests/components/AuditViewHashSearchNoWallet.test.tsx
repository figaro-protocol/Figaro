/**
 * The hash search of /audit/view searches the process the page shows, with
 * no wallet connected (docs/FRONTEND.md § "Wallet-provider scope per route":
 * the wallet signs, it is never a login).
 *
 * The join under test: the Core's `OrderCommitted` logs → the real
 * `useProcessOrders` that `ProcessAudit` calls → the real `HashVerifier`'s
 * search. The stand-ins are the node's log read, the agreement's transport and
 * the page's other panels, which this test does not read.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { orderCommittedLog, word } from "../lib/__fixtures__/coreLogs";

const { net, CORE, CLIENT } = vi.hoisted(() => ({
    net: { logs: {} as Record<string, unknown[]>, params: new URLSearchParams() },
    CORE: "0x1111111111111111111111111111111111111111",
    CLIENT: { chain: { id: 31337 } },
}));

// No `address`: no wallet is connected.
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => CLIENT }, {
    useWatchContractEvent: () => undefined,
}));
vi.mock("next/navigation", () => ({
    useSearchParams: () => net.params,
    useRouter: () => ({ push: () => undefined, replace: () => undefined }),
    usePathname: () => "/audit/view",
}));
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetLogs: async (_chainId: number, opts: { address: string; eventName: string }) =>
        (opts.address.toLowerCase() === CORE ? (net.logs[opts.eventName] ?? []) : []),
    cachedGetReceiptLogs: vi.fn(),
    // No new head arrives: the order watcher scans once, at mount.
    watchScanHead: () => () => undefined,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: CORE, batchVerifier: "" }, batchVerifier: () => null, coordinator: () => "0x3333333333333333333333333333333333333333",
    }));
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: CLIENT }));
vi.mock("@/lib/core/agreementFetch", () => ({ fetchAgreement: async () => ({ status: "absent" }) }));
vi.mock("@/app/(app)/audit/_components/ProcessFinancialsView", () => ({ ProcessFinancialsView: () => null }));
vi.mock("@/app/(app)/audit/_components/ProcessClauseEvidence", () => ({ ProcessClauseEvidence: () => null }));
vi.mock("@/components/runtime/RecoursePanel", () => ({ RecoursePanel: () => null }));
vi.mock("@/components/runtime/AgreementPinErasure", () => ({ AgreementPinErasure: () => null }));

import { computeCheckoutHash, withholdClauseContent, type Agreement } from "@figaro-protocol/sdk";
import { ProcessAuditClient } from "@/app/(app)/audit/view/ProcessAuditClient";
import { HashVerifier } from "@/app/(app)/audit/_components/HashVerifier";

const PROCESS = word(0xba7c);
const OTHER_PROCESS = word(0xba7d);
const ORDER = word(0x0bd1);
const OTHER_ORDER = word(0x0bd9);
const CHECKOUT = word(0xc0c1);
const OTHER_CHECKOUT = word(0xc0c9);
const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER = "0x00000000000000000000000000000000000000a1" as const;

function search(hash: string) {
    fireEvent.click(screen.getByTestId("verify-mode-search"));
    fireEvent.change(screen.getByTestId("verify-search-input"), { target: { value: hash } });
}

describe("/audit/view hash search with no wallet connected", () => {
    beforeEach(() => {
        cleanup();
        net.params = new URLSearchParams({ process: PROCESS });
        net.logs = {
            OrderCommitted: [
                orderCommittedLog({ address: CORE, blockNumber: 4n, orderHash: ORDER, processId: PROCESS, buyer: BUYER, seller: SELLER, payment: 300n, checkoutHash: CHECKOUT }),
                orderCommittedLog({ address: CORE, blockNumber: 6n, orderHash: OTHER_ORDER, processId: OTHER_PROCESS, buyer: BUYER, seller: SELLER, payment: 7n, checkoutHash: OTHER_CHECKOUT }),
            ],
        };
    });

    it("finds the shown process's checkoutHash", async () => {
        render(<ProcessAuditClient />);
        search(CHECKOUT);
        const hit = await screen.findByTestId("verify-search-hit-0");
        expect(hit.textContent).toContain("checkoutHash");
        expect(hit.textContent).toContain(ORDER);
    });

    it("searches only the shown process: another process's checkoutHash is no match", async () => {
        render(<ProcessAuditClient />);
        search(OTHER_CHECKOUT);
        await screen.findByTestId("verify-search-no-hits");
        expect(screen.queryByTestId("verify-search-hit-0")).toBeNull();
    });
});

describe("the agreement mode over the public form", () => {
    it("rebuilds the root from an agreement whose private clause the public form withheld", () => {
        const signed: Agreement = {
            version: "a1", buyer: BUYER, seller: SELLER,
            clauses: [
                { clause: `0x${"0a".repeat(32)}`, data: { note: "a" } },
                { clause: `0x${"0b".repeat(32)}`, data: { note: "b" } },
            ],
        };
        const pinned: Agreement = { ...signed, clauses: [signed.clauses[0], withholdClauseContent(signed.clauses[1])] };
        render(<HashVerifier />);
        fireEvent.change(screen.getByTestId("verify-agreement-input"), { target: { value: JSON.stringify(pinned) } });
        fireEvent.change(screen.getByTestId("verify-agreement-expected"), { target: { value: computeCheckoutHash(signed) } });
        expect(screen.queryByTestId("verify-error")).toBeNull();
        expect(screen.getByTestId("verify-result-status").textContent).toContain("Matches");
    });
});
