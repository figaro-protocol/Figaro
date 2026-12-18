import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { CapabilityRail } from "@/components/runtime/CapabilityRail";
import type { CapabilityModel } from "@/lib/semantic/models";
import type { ContractCall } from "@/lib/shared/contractWrite";

// The page's public client, one object as wagmi's is: it prices a call at
// 90,000 gas at 1 gwei, and records each call it was asked to estimate. An
// estimate of a call whose function is named in `refused` fails, as the
// chain's does for a call that would revert.
const gas = vi.hoisted(() => {
    const g = {
        estimated: [] as unknown[],
        refused: new Set<string>(),
        client: {
            chain: { id: 31337 },
            estimateContractGas: async (call: { functionName: string }) => {
                g.estimated.push(call);
                if (g.refused.has(call.functionName)) throw new Error("execution reverted");
                return 90_000n;
            },
            getGasPrice: async () => 1_000_000_000n,
        },
    };
    return g;
});
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => gas.client }));

// The rail renders only id/label/actionKind/eventCode/inputFields; cast a
// minimal object (preconditions and the nested action/source aren't read for
// rendering).
const cap = (over: Partial<CapabilityModel> = {}): CapabilityModel => ({
    id: "p:o:figaro-merchant-process-seller-prep-started",
    label: "Preparation started",
    eventCode: "prep-started",
    actionKind: "submit-clause-attestation",
    preconditions: ["seller-of-active-order"],
    ...over,
} as unknown as CapabilityModel);

// Audit workstream B (finding 11): runtime buttons must show humanized labels
// and expose a STABLE event-code for targeting (not the label). The rail reads
// no precondition, so no test of one stands here.
describe("CapabilityRail — humanized label + stable event-code", () => {
    it("renders the humanized label and exposes the raw code as data-event-code", () => {
        const c = cap();
        render(<CapabilityRail capabilities={[c]} executableCapabilityIds={new Set([c.id])} onExecute={() => {}} />);
        const btn = screen.getByTestId("capability-execute-submit-clause-attestation");
        expect(btn).toHaveTextContent("Preparation started");
        expect(btn).toHaveAttribute("data-event-code", "prep-started");
    });
});

// One re-assert card per party per order opens a chooser; each choice submits
// its own single-section capability, and the chooser goes with the card.
describe("CapabilityRail — a choice card opens a chooser", () => {
    const choice = (clauseId: string, title: string): CapabilityModel => ({
        id: `p:o:${clauseId}-seller-reassert`,
        label: title,
        actionKind: "reassert-committed-clause",
        action: { executionType: "transaction", kind: "submit-clause-attestation", orderHash: "o", clauseKey: clauseId, stage: 0, party: "seller", reasserts: true },
        preconditions: [],
    } as unknown as CapabilityModel);
    const card = (choices: CapabilityModel[]): CapabilityModel => ({
        id: "p:o:seller-reassert-committed-clauses",
        label: `Re-assert committed clauses (${choices.length})`,
        actionKind: "reassert-committed-clauses",
        action: { executionType: "choice", kind: "choose-capability", choices },
        preconditions: [],
    } as unknown as CapabilityModel);

    it("lists each choice by its title, and a submit executes that choice alone", () => {
        const choices = [choice("never-seen-a", "Section A"), choice("never-seen-b", "Section B")];
        const c = card(choices);
        const executed: CapabilityModel[] = [];
        render(<CapabilityRail capabilities={[c]} executableCapabilityIds={new Set([c.id])} onExecute={(x) => { executed.push(x); }} />);
        expect(screen.getByTestId("capability-reassert-committed-clauses")).toBeInTheDocument();
        expect(screen.queryByTestId("capability-chooser-reassert-committed-clauses")).not.toBeInTheDocument();

        fireEvent.click(screen.getByTestId("capability-execute-reassert-committed-clauses"));
        expect(executed).toHaveLength(0);
        const rows = screen.getAllByTestId("capability-choice-reassert-committed-clause");
        expect(rows.map((r) => r.getAttribute("data-clause-key"))).toEqual(["never-seen-a", "never-seen-b"]);
        expect(screen.getByText("Section A")).toBeInTheDocument();

        const submit = screen.getAllByTestId("capability-execute-reassert-committed-clause")
            .find((b) => b.getAttribute("data-clause-key") === "never-seen-b")!;
        fireEvent.click(submit);
        expect(executed).toEqual([choices[1]]);
    });

    it("renders each card's order under its label, on the card and in its chooser", () => {
        const a = { ...card([choice("never-seen-a", "Section A")]), id: "p:a:buyer-reassert-committed-clauses", orderLabel: "Order 1 of 2 · seller 0x2222…2222" };
        const b = { ...card([choice("never-seen-a", "Section A")]), id: "p:b:buyer-reassert-committed-clauses", orderLabel: "Order 2 of 2 · seller 0x5555…5555" };
        render(<CapabilityRail capabilities={[a, b]} executableCapabilityIds={new Set([a.id, b.id])} onExecute={() => {}} />);
        expect(screen.getAllByTestId("capability-order-label").map((p) => p.textContent))
            .toEqual(["Order 1 of 2 · seller 0x2222…2222", "Order 2 of 2 · seller 0x5555…5555"]);
        fireEvent.click(screen.getAllByTestId("capability-execute-reassert-committed-clauses")[1]);
        expect(screen.getByTestId("capability-chooser-reassert-committed-clauses"))
            .toHaveTextContent("Order 2 of 2 · seller 0x5555…5555");
    });

    it("renders no order line for a card without one", () => {
        const c = card([choice("never-seen-a", "Section A")]);
        render(<CapabilityRail capabilities={[c]} executableCapabilityIds={new Set([c.id])} onExecute={() => {}} />);
        expect(screen.queryByTestId("capability-order-label")).not.toBeInTheDocument();
    });

    it("a choice in an open chooser stops executing when the card's permission goes", () => {
        const choices = [choice("never-seen-a", "Section A")];
        const c = card(choices);
        const executed: CapabilityModel[] = [];
        const onExecute = (x: CapabilityModel) => { executed.push(x); };
        const { rerender } = render(<CapabilityRail capabilities={[c]} executableCapabilityIds={new Set([c.id])} onExecute={onExecute} />);
        fireEvent.click(screen.getByTestId("capability-execute-reassert-committed-clauses"));
        expect((screen.getByTestId("capability-execute-reassert-committed-clause") as HTMLButtonElement).disabled).toBe(false);
        rerender(<CapabilityRail capabilities={[c]} executableCapabilityIds={new Set()} onExecute={onExecute} />);
        const submit = screen.getByTestId("capability-execute-reassert-committed-clause") as HTMLButtonElement;
        expect(submit.disabled).toBe(true);
        fireEvent.click(submit);
        expect(executed).toEqual([]);
    });

    it("closes when the card is no longer derived", () => {
        const c = card([choice("never-seen-a", "Section A")]);
        const { rerender } = render(<CapabilityRail capabilities={[c]} executableCapabilityIds={new Set([c.id])} onExecute={() => {}} />);
        fireEvent.click(screen.getByTestId("capability-execute-reassert-committed-clauses"));
        expect(screen.getByTestId("capability-chooser-reassert-committed-clauses")).toBeInTheDocument();
        rerender(<CapabilityRail capabilities={[]} executableCapabilityIds={new Set()} onExecute={() => {}} />);
        expect(screen.queryByTestId("capability-chooser-reassert-committed-clauses")).not.toBeInTheDocument();
    });
});

// Who may act is derived outside the rail (`executableCapabilityIds`); the
// rail's buttons obey it. Two cards with two ids, so one card's permission is
// never read as the other's.
describe("CapabilityRail — only a capability the wallet may execute has a live button", () => {
    const allowed = cap({ id: "p:o1:allowed", label: "Allowed act", eventCode: "allowed-act" });
    const refused = cap({ id: "p:o2:refused", label: "Refused act", eventCode: "refused-act" });
    const buttonOf = (code: string) => screen.getAllByTestId("capability-execute-submit-clause-attestation")
        .find((b) => b.getAttribute("data-event-code") === code)! as HTMLButtonElement;

    it("the capability in the set executes; the one outside it is disabled and executes nothing", () => {
        const executed: string[] = [];
        render(<CapabilityRail capabilities={[allowed, refused]} executableCapabilityIds={new Set([allowed.id])} onExecute={(c) => { executed.push(c.id); }} />);
        expect(buttonOf("allowed-act").disabled).toBe(false);
        expect(buttonOf("refused-act").disabled).toBe(true);
        fireEvent.click(buttonOf("refused-act"));
        expect(executed).toEqual([]);
        fireEvent.click(buttonOf("allowed-act"));
        expect(executed).toEqual([allowed.id]);
    });

    it("a required choice ticked and then unticked holds the act", () => {
        const onExecute = vi.fn();
        const c = cap({ id: "p:o:multi", inputFields: [{ name: "bands", type: "array", required: true, items: { name: "band", type: "enum", required: true, values: ["near", "far"] } }] as unknown as CapabilityModel["inputFields"] });
        render(<CapabilityRail capabilities={[c]} executableCapabilityIds={new Set([c.id])} onExecute={onExecute} />);
        const act = screen.getByTestId("capability-execute-submit-clause-attestation");
        const near = screen.getAllByRole("checkbox")[0]!;
        fireEvent.click(near);
        expect(act).toBeEnabled();
        fireEvent.click(near);
        expect(act).toBeDisabled();
    });

    it("with no set handed in, no capability executes", () => {
        const executed: string[] = [];
        render(<CapabilityRail capabilities={[allowed, refused]} onExecute={(c) => { executed.push(c.id); }} />);
        expect(buttonOf("allowed-act").disabled).toBe(true);
        expect(buttonOf("refused-act").disabled).toBe(true);
        fireEvent.click(buttonOf("allowed-act"));
        expect(executed).toEqual([]);
    });
});

// The gas cost of a capability's transaction is read for the call the page
// hands in (`gasCallFor`): the rail names no act, and shows the line only
// beside a capability the wallet may execute.
describe("CapabilityRail — the gas cost beside an act that sends a transaction", () => {
    const resolve = cap({ id: "p:resolve", label: "Resolve process", eventCode: undefined, actionKind: "resolve-process" });
    const report = cap({ id: "p:o:report", label: "Report", eventCode: "report" });
    const CALL = {
        address: "0x00000000000000000000000000000000000c0e01", abi: [], functionName: "resolveProcess",
        args: [`0x${"ab".repeat(32)}`, []], account: "0x1111111111111111111111111111111111111111",
    } as unknown as ContractCall;
    const gasCallFor = (c: CapabilityModel) => (c.id === resolve.id ? CALL : null);
    const flushReads = () => new Promise((r) => setTimeout(r, 0));

    it("shows the figure for the call handed in, beside that capability alone", async () => {
        gas.estimated = [];
        render(<CapabilityRail capabilities={[resolve, report]} executableCapabilityIds={new Set([resolve.id, report.id])} onExecute={() => {}} gasCallFor={gasCallFor} />);
        // 90,000 gas at 1 gwei: 0.00009 tokens of the native token.
        expect((await screen.findByTestId("capability-gas-cost-resolve-process-figure")).textContent).toBe("0.00009");
        expect(gas.estimated).toHaveLength(1);
        expect(gas.estimated[0]).toMatchObject({ functionName: "resolveProcess" });
        expect(screen.queryByTestId("capability-gas-cost-submit-clause-attestation")).toBeNull();
    });

    it("shows nothing beside a capability the wallet may not execute", async () => {
        gas.estimated = [];
        render(<CapabilityRail capabilities={[resolve]} executableCapabilityIds={new Set()} onExecute={() => {}} gasCallFor={gasCallFor} />);
        await flushReads();
        expect(screen.queryByTestId("capability-gas-cost-resolve-process")).toBeNull();
        expect(screen.queryByTestId("capability-gas-cost-resolve-process-reading")).toBeNull();
        expect(gas.estimated).toEqual([]);
    });

    it("shows nothing while another capability executes", async () => {
        gas.estimated = [];
        render(<CapabilityRail capabilities={[resolve, report]} executableCapabilityIds={new Set([resolve.id, report.id])} executingCapabilityId={report.id} onExecute={() => {}} gasCallFor={gasCallFor} />);
        await flushReads();
        expect(screen.queryByTestId("capability-gas-cost-resolve-process")).toBeNull();
        expect(gas.estimated).toEqual([]);
    });
});

// A re-assert is its own transaction, one per clause, sent from the chooser:
// its gas cost shows beside its own button there, for the call the page hands
// in, and a failed estimate shows nothing.
describe("CapabilityRail — the gas cost beside each re-assert in the chooser", () => {
    const choice = (clauseId: string): CapabilityModel => ({
        id: `p:o:${clauseId}-buyer-reassert`,
        label: clauseId,
        actionKind: "reassert-committed-clause",
        action: { executionType: "transaction", kind: "submit-clause-attestation", orderHash: "o", clauseKey: clauseId, stage: 0, party: "buyer", reasserts: true },
        preconditions: [],
    } as unknown as CapabilityModel);
    const a = choice("never-seen-a");
    const b = choice("never-seen-b");
    const card = {
        id: "p:o:buyer-reassert-committed-clauses",
        label: "Re-assert committed clauses (2)",
        actionKind: "reassert-committed-clauses",
        action: { executionType: "choice", kind: "choose-capability", choices: [a, b] },
        preconditions: [],
    } as unknown as CapabilityModel;
    const callOf = (clauseId: string) => ({
        address: "0x00000000000000000000000000000000000a7701", abi: [], functionName: "attestAsBuyer",
        args: [{}, clauseId, 0, `0x${"cd".repeat(32)}`, [], `0x${"cd".repeat(32)}`], account: "0x1111111111111111111111111111111111111111",
    } as unknown as ContractCall);
    const flushReads = () => new Promise((r) => setTimeout(r, 0));

    it("shows the figure beside the choice whose call was handed in, and nothing beside the card", async () => {
        gas.estimated = [];
        gas.refused = new Set();
        const gasCallFor = (c: CapabilityModel) => (c.id === a.id ? callOf("never-seen-a") : null);
        render(<CapabilityRail capabilities={[card]} executableCapabilityIds={new Set([card.id])} onExecute={() => {}} gasCallFor={gasCallFor} />);
        fireEvent.click(screen.getByTestId("capability-execute-reassert-committed-clauses"));
        expect((await screen.findByTestId("capability-choice-gas-cost-never-seen-a-figure")).textContent).toBe("0.00009");
        expect(gas.estimated).toEqual([expect.objectContaining({ functionName: "attestAsBuyer", args: expect.arrayContaining(["never-seen-a"]) })]);
        expect(screen.queryByTestId("capability-choice-gas-cost-never-seen-b")).toBeNull();
        expect(screen.queryByTestId("capability-gas-cost-reassert-committed-clauses")).toBeNull();
    });

    it("shows nothing beside a choice whose estimate fails", async () => {
        gas.estimated = [];
        gas.refused = new Set(["attestAsBuyer"]);
        const gasCallFor = (c: CapabilityModel) => (c.id === b.id ? callOf("never-seen-b") : null);
        render(<CapabilityRail capabilities={[card]} executableCapabilityIds={new Set([card.id])} onExecute={() => {}} gasCallFor={gasCallFor} />);
        fireEvent.click(screen.getByTestId("capability-execute-reassert-committed-clauses"));
        await flushReads();
        await flushReads();
        expect(gas.estimated).toHaveLength(1);
        expect(screen.queryByTestId("capability-choice-gas-cost-never-seen-b")).toBeNull();
        expect(screen.queryByTestId("capability-choice-gas-cost-never-seen-b-reading")).toBeNull();
        gas.refused = new Set();
    });
});
