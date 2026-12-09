/**
 * registerAgreement — the one registration path for a composed
 * agreement, whether the drawer registers it on its own or an assembly's
 * publish registers an agreement's new agreement: a key the registry
 * already binds is skipped with nothing sent (first write wins); otherwise
 * the document is pinned, the registration simulated with the registry's
 * stake, written, and held to a `success` receipt.
 */
import { describe, expect, it, vi } from "vitest";
import { AGREEMENT_KIND, KEY_REGISTRY_ABI, agreementHashOf, type RegisteredAgreement } from "@figaro-protocol/sdk";
import { revertOf } from "../support/contractRevert";

vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/contracts")>();
    return { ...actual, REGISTRY_CONTRACTS: { ...actual.REGISTRY_CONTRACTS, keyRegistry: "0x00000000000000000000000000000000000a9e01" }, getKeyRegistry: () => "0x00000000000000000000000000000000000a9e01" };
});
vi.mock("@/lib/shared/publicClient", () => ({
    publicClient: {},
}));

import { registerAgreement } from "@/lib/designer/publishAssembly";
import { activeChain } from "@/lib/shared/chains";

const DESIGNER = "0x1111111111111111111111111111111111111111" as const;
const DOC: RegisteredAgreement = {
    name: "Probe",
    clauses: { [`0x${"ab".repeat(32)}`]: {}, [`0x${"cd".repeat(32)}`]: { regime: "open" } },
};
const KEY = agreementHashOf(DOC);
// The spec of the one clause that carries a value, read as the registry would give it: a public field.
const SPECS = { get: (key: string) => (key === `0x${"cd".repeat(32)}` ? { clauseId: "probe-regime", fields: [{ name: "regime", type: "string" }] } : undefined) } as never;
const STAKE = 50_000_000_000_000_000n;

function fakes(receiptStatus = "success") {
    const calls: string[] = [];
    const client = {
        readContract: vi.fn(async () => { calls.push("readContract"); return STAKE; }),
        simulateContract: vi.fn(async () => { calls.push("simulate"); return {}; }),
        waitForTransactionReceipt: vi.fn(async () => { calls.push("receipt"); return { status: receiptStatus }; }),
    };
    type WriteConfig = { functionName: string; args: readonly unknown[]; value?: bigint; chainId?: number };
    const writeContractAsync = vi.fn(async (_config: WriteConfig) => { calls.push("write"); return `0x${"77".repeat(32)}` as const; });
    const ipfs = { publishJSON: vi.fn(async (_data: unknown) => { calls.push("pin"); return { cid: "bafy", uri: "ipfs://bafy", path: "/ipfs/bafy", gatewayUrl: "http://127.0.0.1:8080/ipfs/bafy" }; }) };
    return { calls, client, writeContractAsync, ipfs };
}

describe("registerAgreement", () => {
    it("pins, simulates with the registry's stake, writes and waits for a success receipt", async () => {
        const { calls, client, writeContractAsync, ipfs } = fakes();
        const out = await registerAgreement({
            client: client as never, writeContractAsync, address: DESIGNER, doc: DOC, agreementHash: KEY, specs: SPECS,
            ipfs, readBinding: async () => null,
        });
        expect(out).toEqual({ agreementHash: KEY, hash: `0x${"77".repeat(32)}`, ipfsURI: "ipfs://bafy" });
        expect(calls).toEqual(["readContract", "pin", "simulate", "write", "receipt"]);
        const write = writeContractAsync.mock.calls[0][0];
        expect(write.functionName).toBe("register");
        expect(write.args).toEqual([AGREEMENT_KIND, KEY, "ipfs://bafy"]);
        expect(write.value).toBe(STAKE);
        expect(write.chainId).toBe(activeChain.id);
        // The pinned document is the canonical form of the designer's document,
        // its words included — the key is over the clauses alone.
        expect(ipfs.publishJSON.mock.calls[0][0]).toEqual(DOC);
    });

    it("skips a key the registry already binds — nothing is pinned or sent", async () => {
        const { calls, client, writeContractAsync, ipfs } = fakes();
        const out = await registerAgreement({
            client: client as never, writeContractAsync, address: DESIGNER, doc: DOC, agreementHash: KEY, specs: SPECS,
            ipfs, readBinding: async () => ({ registeredBy: DESIGNER, registeredAt: 1n, stakeWithdrawn: false, contentURI: "ipfs://old" }),
        });
        expect(out).toEqual({ agreementHash: KEY, hash: null, ipfsURI: null });
        expect(calls).toEqual([]);
    });

    it("a mined-but-reverted registration throws and is never reported as registered", async () => {
        const { client, writeContractAsync, ipfs } = fakes("reverted");
        await expect(registerAgreement({
            client: client as never, writeContractAsync, address: DESIGNER, doc: DOC, agreementHash: KEY, specs: SPECS,
            ipfs, readBinding: async () => null,
        })).rejects.toThrow(/registration was not created/);
    });

    it("reports a registry revert by its error name, and sends nothing", async () => {
        const { client, writeContractAsync, ipfs } = fakes();
        client.simulateContract.mockRejectedValue(revertOf(KEY_REGISTRY_ABI, "AlreadyRegistered", [AGREEMENT_KIND, KEY], "register"));
        await expect(registerAgreement({
            client: client as never, writeContractAsync, address: DESIGNER, doc: DOC, agreementHash: KEY, specs: SPECS,
            ipfs, readBinding: async () => null,
        })).rejects.toThrow(/is already registered/);
        expect(writeContractAsync).not.toHaveBeenCalled();
    });
});
