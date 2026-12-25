import { describe, expect, it, vi } from "vitest";
import { executeTransactionCapabilityAction, type TransactionCapabilityExecutors } from "@/lib/semantic/executeTransactionCapability";
import { AGREEMENT_HASH, COMPOSITION } from "../support/parties";

describe("executeTransactionCapabilityAction", () => {
    it("dispatches a generic clause attestation, passing the whole action through", async () => {
        const txHash = `0x${"12".repeat(32)}` as const;
        const submitClauseAttestation = vi.fn(async () => txHash);
        const action = {
            executionType: "transaction" as const,
            kind: "submit-clause-attestation" as const,
            orderHash: `0x${"1a".repeat(32)}`,
            clauseKey: `0x${"a1".repeat(32)}`,
            stage: 2,
            eventCode: "handed-off",
            ladderField: "eventType",
            party: "seller" as const,
        };

        await executeTransactionCapabilityAction(action, { submitClauseAttestation });

        // The descriptor is the single source — the executor encodes content from
        // the clause spec and routes to seller/buyer by `party`. A ladder click
        // carries no form input (witness values ride the second argument).
        expect(submitClauseAttestation).toHaveBeenCalledWith(action, undefined);
    });

    it("passes witness form values through to the attestation executor", async () => {
        const submitClauseAttestation = vi.fn(async () => undefined);
        const action = {
            executionType: "transaction" as const,
            kind: "submit-clause-attestation" as const,
            orderHash: `0x${"2b".repeat(32)}`,
            clauseKey: `0x${"a2".repeat(32)}`,
            stage: 1,
            party: "seller" as const,
        };
        const values = { band: "zone-wifi" };

        await executeTransactionCapabilityAction(
            action,
            { submitClauseAttestation },
            { kind: "submit-clause-attestation", values },
        );

        expect(submitClauseAttestation).toHaveBeenCalledWith(action, values);
    });
    it("dispatches the buyer's provenance leaf attestation to its own executor", async () => {
        const attestProvenanceLeaf = vi.fn(async () => undefined);
        const action = {
            executionType: "transaction" as const,
            kind: "attest-provenance-leaf" as const,
            orderHash: `0x${"3c".repeat(32)}`,
            agreementHash: AGREEMENT_HASH,
            processDesignHash: COMPOSITION,
            party: "buyer" as const,
        };
        await executeTransactionCapabilityAction(action, { attestProvenanceLeaf });
        expect(attestProvenanceLeaf).toHaveBeenCalledWith(action);
    });

    describe("the dispatch table: each kind reaches its own executor, with its own arguments, and no other", () => {
        const PROCESS = `0x${"5e".repeat(32)}`;
        const cases: {
            name: string;
            executor: keyof TransactionCapabilityExecutors;
            action: Parameters<typeof executeTransactionCapabilityAction>[0];
            input?: Parameters<typeof executeTransactionCapabilityAction>[2];
            args: unknown[];
        }[] = [
            { name: "resolve-process", executor: "resolveProcess", action: { executionType: "transaction", kind: "resolve-process", processId: PROCESS }, args: [PROCESS] },
            { name: "register-member", executor: "registerMember", action: { executionType: "transaction", kind: "register-member" }, input: { kind: "register-member", metadataURI: "ipfs://new" }, args: ["ipfs://new"] },
            { name: "update-member-profile", executor: "updateMemberProfile", action: { executionType: "transaction", kind: "update-member-profile" }, input: { kind: "update-member-profile", metadataURI: "ipfs://next" }, args: ["ipfs://next"] },
            { name: "withdraw-member-deposit", executor: "withdrawMemberDeposit", action: { executionType: "transaction", kind: "withdraw-member-deposit" }, args: [] },
        ];

        for (const c of cases) {
            it(`${c.name} reaches only its own executor`, async () => {
                const executors = {
                    resolveProcess: vi.fn(async () => undefined),
                    registerMember: vi.fn(async () => undefined),
                    updateMemberProfile: vi.fn(async () => undefined),
                    withdrawMemberDeposit: vi.fn(async () => undefined),
                    submitClauseAttestation: vi.fn(async () => undefined),
                    attestProvenanceLeaf: vi.fn(async () => undefined),
                };
                await executeTransactionCapabilityAction(c.action, executors, c.input);
                const called = Object.entries(executors).filter(([, fn]) => fn.mock.calls.length > 0).map(([name]) => name);
                expect(called).toEqual([c.executor]);
                expect(executors[c.executor as keyof typeof executors]).toHaveBeenCalledExactlyOnceWith(...c.args);
            });

            it(`${c.name} with no executor given is refused in words, never skipped`, async () => {
                await expect(executeTransactionCapabilityAction(c.action, {}, c.input)).rejects.toThrow(/unavailable/);
            });
        }

        it("a prototype action is not a transaction and is refused", async () => {
            await expect(executeTransactionCapabilityAction({ executionType: "prototype", kind: "x" }, {})).rejects.toThrow(/not a transaction action/);
        });
    });
});
