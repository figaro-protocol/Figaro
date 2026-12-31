/**
 * The revert messages of the clause register and reclaim write hooks. The
 * viem extraction (`err.walk` → `errorName`) is thin glue; these assert the human-readable messages the affordance shows for each
 * on-chain revert the list of keys (clause kind) can produce. Pure functions — no wagmi
 * mock, no contract-call mock (mock-contracts-not-React).
 */
import { describe, expect, it } from "vitest";
import {
    clauseRegisterRevertMessage,
    clauseWithdrawRevertMessage,
} from "@/lib/registries/useClauseRegistry";

describe("clauseRegisterRevertMessage", () => {
    it("AlreadyRegistered names the clause and the first-write-wins rule over the spec's key", () => {
        const msg = clauseRegisterRevertMessage("AlreadyRegistered", undefined, "figaro-my-clause@1");
        expect(msg).toMatch(/figaro-my-clause@1/);
        expect(msg).toMatch(/first-write-wins/i);
        expect(msg).toMatch(/hash of its spec/i);
    });

    it("WrongDeposit names the provided and required wei from the decoded args", () => {
        const msg = clauseRegisterRevertMessage("WrongDeposit", [123n, 456n], "figaro-x");
        expect(msg).toMatch(/123 wei/);
        expect(msg).toMatch(/456 wei/);
    });

    it("WrongDeposit degrades to '?' when args are absent", () => {
        const msg = clauseRegisterRevertMessage("WrongDeposit", undefined, "figaro-x");
        expect(msg).toMatch(/provided \? wei/);
        expect(msg).toMatch(/required \? wei/);
    });

    it("maps the field-guard reverts", () => {
        expect(clauseRegisterRevertMessage("ZeroKey", undefined, "x")).toMatch(/zero clause key/i);
        expect(clauseRegisterRevertMessage("EmptyContentURI", undefined, "x")).toMatch(/empty URI/i);
    });

    it("returns null for an unrecognized or absent error name (falls through to the raw error)", () => {
        expect(clauseRegisterRevertMessage("SomethingElse", undefined, "x")).toBeNull();
        expect(clauseRegisterRevertMessage(undefined, undefined, "x")).toBeNull();
    });
});

describe("clauseWithdrawRevertMessage", () => {
    it("AlreadyWithdrawn", () => {
        expect(clauseWithdrawRevertMessage("AlreadyWithdrawn")).toMatch(/already been withdrawn/i);
    });

    it("NothingPending says no stake is held, never requested or already paid", () => {
        expect(clauseWithdrawRevertMessage("NothingPending")).toBe("No stake is held for this clause: it was never requested, or it has already been paid.");
    });

    it("CooldownActive says the stake is still locked", () => {
        expect(clauseWithdrawRevertMessage("CooldownActive")).toMatch(/still locked/i);
    });

    it("ZeroRecipient", () => {
        expect(clauseWithdrawRevertMessage("ZeroRecipient")).toMatch(/zero address/i);
    });

    it("NotRegisteredBy names that only the registeredBy can reclaim", () => {
        expect(clauseWithdrawRevertMessage("NotRegisteredBy")).toMatch(/only the wallet that registered/i);
    });

    it("NotRegistered", () => {
        expect(clauseWithdrawRevertMessage("NotRegistered")).toMatch(/no registration binding/i);
    });

    it("TransferFailed says the stake was refused where it was sent, by the wallet's own code or by the address entered, that nothing changed, and what the wallet can do", () => {
        const msg = clauseWithdrawRevertMessage("TransferFailed");
        expect(msg).toMatch(/refused by the code your wallet carries/i);
        expect(msg).toMatch(/sent to an address you entered, it was refused by that address/i);
        expect(msg).toMatch(/nothing changed/i);
        expect(msg).toMatch(/enter another wallet of yours/i);
    });

    it("returns null for an unrecognized or absent error name", () => {
        expect(clauseWithdrawRevertMessage("Nope")).toBeNull();
        expect(clauseWithdrawRevertMessage(undefined)).toBeNull();
    });
});
