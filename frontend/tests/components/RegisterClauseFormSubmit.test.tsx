/**
 * RegisterClauseForm, from the pasted text to the registration: the document
 * handed to the register is the one the designer pasted, whole, with its
 * `block`; a text that is no clause spec offers no register; a refused
 * registration shows the refusal and no receipt.
 *
 * The pasted document is a real published spec (`clauses/figaro-commerce.json`),
 * so the form's check is the SDK's over a document it has to accept.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const WALLET = ANVIL_ACCOUNTS[1];
const mocks = vi.hoisted(() => ({ register: vi.fn(), connected: true }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => (mocks.connected ? WALLET : undefined) }, {
    useDisconnect: () => ({ disconnect: () => undefined }),
}));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => () => undefined }));
vi.mock("@/lib/registries/useRegisterClause", () => ({
    useRegisterClause: () => ({ register: (...a: unknown[]) => mocks.register(...a) }),
}));

import { RegisterClauseForm } from "@/app/(tools)/clauses/register/_components/RegisterClauseForm";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

const SPEC_TEXT = readFileSync(resolve(__dirname, "../../../clauses/figaro-commerce.json"), "utf8");
const SPEC = JSON.parse(SPEC_TEXT) as Record<string, unknown>;

function paste(text: string) {
    fireEvent.change(screen.getByTestId("clause-spec-input"), { target: { value: text } });
}

describe("RegisterClauseForm — what the Register click hands over", () => {
    beforeEach(() => { mocks.register.mockReset(); mocks.connected = true; });

    it("the published spec carries a block, so the fixture can show the block survives", () => {
        expect(SPEC.block).toBeTypeOf("object");
    });

    it("registers the pasted document whole, block included, and the receipt names what came back", async () => {
        mocks.register.mockResolvedValue({
            hash: `0x${"5c".repeat(32)}`, clauseId: "returned-clause-id", version: 7,
            clauseKey: `0x${"9d".repeat(32)}`, contentURI: "ipfs://returned-uri",
        });
        const { container } = render(<RegisterClauseForm />);
        paste(SPEC_TEXT);
        expect(screen.getByTestId("clause-validation-ok")).toBeInTheDocument();
        fireEvent.click(screen.getByTestId("clause-register-button"));
        expect((await screen.findByTestId("receipt-clause-id")).textContent).toBe("returned-clause-id");
        expect(mocks.register.mock.calls).toEqual([[SPEC]]);
        expect(container.textContent).toContain(`0x${"9d".repeat(32)}`);
        expect(container.textContent).toContain("version 7");
    });

    it("a document that is no clause spec offers no register and names what is wrong", () => {
        render(<RegisterClauseForm />);
        const { fields: _fields, ...withoutFields } = SPEC;
        paste(JSON.stringify({ ...withoutFields, version: "one" }));
        expect(screen.queryByTestId("clause-register-button")).toBeNull();
        expect(screen.queryByTestId("clause-validation-ok")).toBeNull();
        expect(screen.getAllByTestId("clause-validation-error").length).toBeGreaterThan(0);
    });

    it("text that is not JSON offers no register", () => {
        render(<RegisterClauseForm />);
        paste(SPEC_TEXT.slice(0, -2));
        expect(screen.queryByTestId("clause-register-button")).toBeNull();
        expect(screen.getByTestId("clause-validation-errors")).toBeInTheDocument();
    });

    it("a refused registration shows the refusal, no receipt, and Register again", async () => {
        mocks.register.mockRejectedValue(new Error("AlreadyRegistered"));
        render(<RegisterClauseForm />);
        paste(SPEC_TEXT);
        fireEvent.click(screen.getByTestId("clause-register-button"));
        expect((await screen.findByTestId("clause-register-error")).textContent).toBe("Registration failed: AlreadyRegistered");
        expect(screen.queryByTestId("receipt-clause-id")).toBeNull();
        expect(screen.getByTestId("clause-register-button")).toBeEnabled();
    });

    it("with no wallet, a valid spec still validates and no register is offered", () => {
        mocks.connected = false;
        render(<RegisterClauseForm />);
        paste(SPEC_TEXT);
        expect(screen.getByTestId("clause-validation-ok")).toBeInTheDocument();
        expect(screen.queryByTestId("clause-register-button")).toBeNull();
    });
});
