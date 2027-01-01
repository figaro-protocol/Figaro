/**
 * The text shown for a contract's refusal (`FIGARO_ERROR_MESSAGES` in
 * `lib/shared/errors.ts`) matches the errors the contracts can raise:
 * every custom error in the ABIs the app decodes with has a text, and no
 * text names an error that no ABI holds. The ABIs are the SDK's lists (the
 * ones every write and simulation passes to viem) and the compiled
 * `abi/*.json` files, so a contract that gains or loses an error fails here
 * until the map follows.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    KEY_REGISTRY_ABI, ATTESTATION_COORDINATOR_ABI, BATCH_VERIFIER_ABI,
    CORE_ABI, MEMBERS_REGISTRY_ABI,
    WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI,
} from "@figaro-protocol/sdk";
import { FIGARO_ERROR_MESSAGES, contractRevertMessage } from "@/lib/shared/errors";
import { withdrawRevertMessage } from "@/lib/registries/registryRevertMessages";
import { membersRegistryRevertMessage } from "@/lib/registries/useMembersRegistry";

type AbiItem = { type: string; name?: string };
const sdkAbis: readonly (readonly AbiItem[])[] = [
    KEY_REGISTRY_ABI, ATTESTATION_COORDINATOR_ABI, BATCH_VERIFIER_ABI,
    CORE_ABI, MEMBERS_REGISTRY_ABI,
    WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI,
];
const errorsOf = (abi: readonly AbiItem[]) => abi.filter((x) => x.type === "error").map((x) => x.name!);

const sdkErrors = new Set(sdkAbis.flatMap(errorsOf));
const abiDir = path.resolve(__dirname, "../../../abi");
const compiledErrors = new Set(
    readdirSync(abiDir).filter((f) => f.endsWith(".json")).flatMap((f) => {
        const j = JSON.parse(readFileSync(path.join(abiDir, f), "utf8"));
        return errorsOf(Array.isArray(j) ? j : j.abi);
    }),
);
const mapped = Object.keys(FIGARO_ERROR_MESSAGES);

describe("the refusal texts match the contracts' errors", () => {
    it("every custom error in the SDK's ABIs has a text", () => {
        expect([...sdkErrors].filter((e) => !(e in FIGARO_ERROR_MESSAGES)).sort()).toEqual([]);
    });

    it("every custom error in the compiled abi/*.json files has a text", () => {
        expect([...compiledErrors].filter((e) => !(e in FIGARO_ERROR_MESSAGES)).sort()).toEqual([]);
    });

    it("no text names an error that no ABI holds", () => {
        const held = new Set([...sdkErrors, ...compiledErrors]);
        expect(mapped.filter((e) => !held.has(e)).sort()).toEqual([]);
    });

    it("every text is a plain sentence without a placeholder", () => {
        for (const [name, text] of Object.entries(FIGARO_ERROR_MESSAGES)) {
            expect(text.length, name).toBeGreaterThan(10);
            expect(text, name).toMatch(/[.]$/);
            expect(text, name).not.toMatch(/[{}$%<>]|\bTODO\b|\bTBD\b|\bxxx\b/i);
        }
    });

    it("NotProcessBuyer fits both places FigaroCore raises it: adding an order and resolving", () => {
        const text = FIGARO_ERROR_MESSAGES.NotProcessBuyer;
        expect(text).toMatch(/add an order/);
        expect(text).toMatch(/resolve/);
        expect(contractRevertMessage("NotProcessBuyer")).toBe(text);
    });

    it.each(["CooldownActive", "ZeroRecipient", "TransferFailed"])("a refused stake claim (%s) reads the same on every page: no registry words it again", (name) => {
        const tables = [membersRegistryRevertMessage, ...(["clause", "agreement", "process design"] as const).map(withdrawRevertMessage)];
        expect(tables.map((table) => table(name, []) ?? contractRevertMessage(name))).toEqual(tables.map(() => FIGARO_ERROR_MESSAGES[name]));
    });

    it("a stake not yet released is said to be locked, and a stake refused where it was sent says by whom and what the wallet can do", () => {
        expect(FIGARO_ERROR_MESSAGES.CooldownActive).toMatch(/still locked/);
        const refused = FIGARO_ERROR_MESSAGES.TransferFailed;
        expect(refused).toMatch(/refused by the code your wallet carries/);
        expect(refused).toMatch(/Sent to an address you entered, it was refused by that address/);
        expect(refused).toMatch(/Nothing changed/);
        expect(refused).toMatch(/enter another wallet of yours/);
    });

    it("an error name the map lacks falls back to the name itself", () => {
        expect(contractRevertMessage("SomethingNew")).toBe("SomethingNew");
    });
});
