/**
 * The audit page's clause evidence shows an attestation made in a batch, and
 * names the path that emitted each attestation.
 *
 * The rows are the real reader's (`getAttestationsByOrder`), over one encoded
 * `Attestation` log at the coordinator's address and one at the batch
 * verifier's: the emitting address alone says which path a row came by.
 *
 * Proves: an `Attestation` the batch verifier emitted renders in the clause
 * evidence of `/audit/view` beside one the coordinator emitted, each with its
 * own path line, and an attestation of another order is left out.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import "../support/auditPageQuiet";
import { render, screen } from "@testing-library/react";

import type { Hex } from "viem";
import { attestationLog } from "../lib/__fixtures__/coreLogs";

const { logs, COORD, VERIFIER } = vi.hoisted(() => ({
    logs: { read: (async () => []) as (address: string) => Promise<unknown[]> },
    COORD: "0x1111111111111111111111111111111111111111",
    VERIFIER: "0x2222222222222222222222222222222222222222",
}));
const ORDER = `0x${"0a".repeat(32)}`;
const PROCESS = `0x${"ab".repeat(32)}`;
const orderOf = (orderHash: string) => ({ orderHash, processId: PROCESS, checkoutHash: `0x${"cd".repeat(32)}`, buyer: "0x1", seller: "0x2" });
/** The process's orders as the page reads them; a test may change them between renders. */
const read = vi.hoisted(() => ({ orders: { status: "present", value: [] as unknown[] } }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/hooks/useProcessOrders", () => ({ useProcessOrders: () => read.orders }));
vi.mock("@/hooks/useProcessAgreements", () => ({ useProcessAgreementReads: () => new Map() }));
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetLogs: async (_chainId: number, opts: { address: string }) => logs.read(opts.address),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: "0x3333333333333333333333333333333333333333", batchVerifier: VERIFIER }, coordinator: () => COORD, batchVerifier: () => VERIFIER }));
// The signatures answer (auditPageQuiet), so the only read that may fail here is the attestations'.

import { ProcessClauseEvidence } from "@/app/(app)/audit/_components/ProcessClauseEvidence";
import { pinSpec } from "../lib/primeClauseSpecs";
import { loadPinned } from "../support/pinnedSpec";

const spec = pinSpec({
    clauseId: "figaro-test-evidence-stage",
    version: 1,
    title: "Evidence stage",
    description: "A made-up clause for this test.",
    fields: [{ name: "designNote", type: "string", required: true, minLength: 1, maxLength: 140, label: "Design note" }],
    stages: { "1": [{ name: "note", type: "string", required: true, minLength: 1, maxLength: 140, label: "Note" }] },
    block: {
        design: { article: "test-article", scope: "process", nestsUnder: null, fills: ["designNote"], composes: null },
        checkout: { catalogueFills: [], profileFills: [] },
        runtime: { interaction: null },
    },
});

beforeAll(async () => {
    await loadPinned(spec, "mem://spec");
});

const ATTESTER = "0x00000000000000000000000000000000000000a1" as const;
const DIRECT_REF = `0x${"d1".repeat(32)}` as Hex;
const BATCH_REF = `0x${"ba".repeat(32)}` as Hex;
const emitted = (address: string, blockNumber: bigint, orderHash: string, contentRef: Hex) =>
    attestationLog({ address, blockNumber, orderHash: orderHash as Hex, processId: PROCESS as Hex, attester: ATTESTER, clauseId: spec.clauseKey as Hex, stage: 1, contentRef });

beforeEach(() => { read.orders = { status: "present", value: [orderOf(ORDER)] }; });

describe("ProcessClauseEvidence on both paths", () => {
    it("renders the batched attestation beside the direct one, each naming its path", async () => {
        // The verifier also emitted an attestation of another order: it is no evidence of this one.
        logs.read = async (address) => address === COORD
            ? [emitted(COORD, 5n, ORDER, DIRECT_REF)]
            : [emitted(VERIFIER, 6n, `0x${"0b".repeat(32)}`, `0x${"ee".repeat(32)}` as Hex), emitted(VERIFIER, 7n, ORDER, BATCH_REF)];
        render(<ProcessClauseEvidence processId={PROCESS} />);
        const refs = await screen.findAllByTestId(`audit-content-ref-${spec.clauseKey}-1`);
        expect(refs).toHaveLength(2);
        expect(refs[0].textContent).toContain(DIRECT_REF);
        expect(refs[1].textContent).toContain(BATCH_REF);
        const paths = screen.getAllByTestId(`audit-attestation-path-${spec.clauseKey}-1`);
        expect(paths.map((p) => p.getAttribute("data-universe"))).toEqual(["direct", "batch"]);
        expect(paths[1].textContent).toBe("Batch path — emitted by the batch verifier");
    });

    it("when the orders change, shows the loading line until their own attestations are read, never the earlier orders' answer", async () => {
        logs.read = async () => [];
        const view = render(<ProcessClauseEvidence processId={PROCESS} />);
        await screen.findByText("No clause evidence recorded for this process yet.");

        // Another order is read into the process; its attestations are in flight.
        let release = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        const LATER = `0x${"0c".repeat(32)}`;
        logs.read = async (address) => {
            await held;
            return address === COORD ? [emitted(COORD, 9n, LATER, DIRECT_REF)] : [];
        };
        read.orders = { status: "present", value: [orderOf(ORDER), orderOf(LATER)] };
        view.rerender(<ProcessClauseEvidence processId={PROCESS} />);
        expect(screen.getByText("Loading…")).toBeTruthy();
        expect(screen.queryByText("No clause evidence recorded for this process yet.")).toBeNull();
        release();
        expect((await screen.findByTestId(`audit-content-ref-${spec.clauseKey}-1`)).textContent).toContain(DIRECT_REF);
    });

    it("names the attestations as missing when their read fails, and nothing when it succeeds", async () => {
        logs.read = async () => [];
        const ok = render(<ProcessClauseEvidence processId={PROCESS} />);
        await screen.findByText("No clause evidence recorded for this process yet.");
        expect(screen.queryByTestId("audit-missing-parts")).toBeNull();
        ok.unmount();
        logs.read = async () => { throw new Error("rpc down"); };
        render(<ProcessClauseEvidence processId={PROCESS} />);
        const block = await screen.findByTestId("audit-missing-parts");
        expect(block.textContent).toContain("Attestations of this process");
    });
});
