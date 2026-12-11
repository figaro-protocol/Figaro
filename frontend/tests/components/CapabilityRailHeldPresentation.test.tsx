/**
 * The attestation rail offers the presentation the party sent with its order.
 *
 * Proves: on an attestation whose stage field declares the presentation
 * format, the rail's field offers the presentation this browser keeps for
 * the order, clause and stage (`heldPresentationPresets`) as a one-click
 * fill, and files nothing until the party executes; the value the party then
 * files is exactly the kept presentation; where none is kept, nothing is
 * offered, and a pasted presentation is still filed.
 *
 * Does not prove: the attestation's encoding and sending (the executor is
 * stood in and records the input it is handed).
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { computeOrderHash, type Commitment, type Hex } from "@figaro-protocol/sdk";
import { PRESENTATION_FORMAT, encodePresentation, type FieldSpec } from "@figaro-protocol/sdk/clauses";

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({}));

import { CapabilityRail } from "@/components/runtime/CapabilityRail";
import { keepOwnPresentations } from "@/lib/core/witnessContent";
import { heldPresentationPresets } from "@/lib/checkout/presentationCheck";
import type { CapabilityExecutionInput, CapabilityModel } from "@/lib/semantic/models";

const CORE = "0x00000000000000000000000000000000000000c0" as Hex;
const SELLER = "0x1111111111111111111111111111111111111111";
const CHAIN = 31337;
const HOLDER = { address: SELLER, chainId: CHAIN };
const CLAUSE = `0x${"c1".repeat(32)}` as Hex;
const FIELD = "shown";
const commitment: Commitment = {
    processId: `0x${"00".repeat(32)}` as Hex,
    buyer: "0x2222222222222222222222222222222222222222",
    seller: SELLER,
    token: `0x${"44".repeat(20)}` as Hex,
    payment: 3n,
    runningTotal: 3n,
    checkoutHash: `0x${"ab".repeat(32)}` as Hex,
    salt: 1n,
    commitDeadline: 4_000_000_000n,
};
const orderHash = computeOrderHash(commitment, CHAIN, CORE);
const held = encodePresentation({ standard: "a-standard", presentation: { challenge: "c", audience: "a" } });
const field = { name: FIELD, type: "string", format: PRESENTATION_FORMAT, required: true, disposition: "private" } as FieldSpec;

const capability = {
    id: `p:${orderHash}:witness-1`,
    label: "File the presentation",
    actionKind: "submit-clause-attestation",
    action: { executionType: "transaction", kind: "submit-clause-attestation", orderHash, clauseKey: CLAUSE, stage: 1, party: "seller" },
    inputFields: [field],
    preconditions: [],
} as unknown as CapabilityModel;

function renderRail(executed: Array<CapabilityExecutionInput | undefined>) {
    render(
        <CapabilityRail
            capabilities={[capability]}
            executableCapabilityIds={new Set([capability.id])}
            onExecute={(_c, input) => { executed.push(input); }}
            presetsFor={(c, f) => c.action?.executionType === "transaction" && c.action.kind === "submit-clause-attestation"
                ? heldPresentationPresets(HOLDER, c.action, f)
                : undefined}
        />,
    );
}

const inputId = `capability-input-${CLAUSE}-${FIELD}`;

beforeEach(() => { localStorage.clear(); });

describe("CapabilityRail — the presentation the party sent with its order", () => {
    it("offers the kept presentation with one act, files nothing before the party executes, and files exactly the kept value", async () => {
        expect(keepOwnPresentations(HOLDER, { commitment, chainId: CHAIN, contract: CORE, attachments: [{ clause: CLAUSE, stage: 1, content: { [FIELD]: held } }] })).toBe("kept");
        const executed: Array<CapabilityExecutionInput | undefined> = [];
        renderRail(executed);
        const offer = screen.getByTestId(`${inputId}-preset`);
        expect(offer).toHaveTextContent("a-standard");
        expect(screen.getByTestId("capability-execute-submit-clause-attestation")).toBeDisabled();
        await act(async () => { fireEvent.click(offer); });
        expect(executed).toEqual([]);
        await act(async () => { fireEvent.click(screen.getByTestId("capability-execute-submit-clause-attestation")); });
        expect(executed).toHaveLength(1);
        expect(executed[0]).toEqual({ kind: "submit-clause-attestation", values: { [FIELD]: held } });
    });

    it("offers nothing where no presentation is kept, and files a pasted one", async () => {
        const executed: Array<CapabilityExecutionInput | undefined> = [];
        renderRail(executed);
        expect(screen.queryByTestId(`${inputId}-preset`)).toBeNull();
        const pasted = encodePresentation({ standard: "another-standard", presentation: { p: 1 } });
        await act(async () => { fireEvent.change(screen.getByTestId(inputId), { target: { value: pasted } }); });
        await act(async () => { fireEvent.click(screen.getByTestId("capability-execute-submit-clause-attestation")); });
        expect(executed[0]).toEqual({ kind: "submit-clause-attestation", values: { [FIELD]: pasted } });
    });
});
