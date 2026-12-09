import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clausesPlannedForOthers, loadAuthoredSpecs } from "@/scripts/populate-clauses.mjs";

// A Ledger run of populate-clauses.mjs leaves out the clauses the chain's
// registration plan gives another wallet, and stops before any transaction
// when the chain has no plan: a first registration is permanent
// (src/registries/KeyRegistry.sol, AlreadyRegistered).
const SPECS = [
    { clauseId: "figaro-commerce", clauseKey: "0x01", version: "1.0.0" },
    { clauseId: "figaro-schedule", clauseKey: "0x02", version: "1.0.0" },
];
const FILE = "deployments/11155111.expected.json";

describe("clausesPlannedForOthers", () => {
    it("stops when the chain has no expectations file", () => {
        expect(() => clausesPlannedForOthers(undefined, SPECS, FILE)).toThrow(/no registration plan/);
    });

    it("stops when the expectations file has no registrations", () => {
        expect(() => clausesPlannedForOthers({ chainId: 11155111 }, SPECS, FILE)).toThrow(/no registration plan/);
    });

    it("leaves out nothing when the plan names no clause", () => {
        expect(clausesPlannedForOthers({ registrations: { default: "founder" } }, SPECS, FILE)).toEqual([]);
        expect(clausesPlannedForOthers({ registrations: { default: "founder", byClause: {} } }, SPECS, FILE)).toEqual([]);
    });

    it("leaves out the clause the plan gives another wallet", () => {
        const plan = { registrations: { default: "founder", byClause: { "figaro-commerce": "daoVault" } } };
        expect(clausesPlannedForOthers(plan, SPECS, FILE).map((s: { clauseId: string }) => s.clauseId)).toEqual(["figaro-commerce"]);
    });

    it("reads each expectations file in deployments/ and, as none names a clause for another wallet, leaves out none of the authored clauses", () => {
        const dir = path.resolve(__dirname, "../../../deployments");
        const files = fs.readdirSync(dir).filter((f) => f.endsWith(".expected.json"));
        expect(files.length).toBeGreaterThan(0);
        const { specs } = loadAuthoredSpecs();
        expect(specs.length).toBeGreaterThan(0);
        for (const file of files) {
            const expected = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
            expect(clausesPlannedForOthers(expected, specs, `deployments/${file}`), file).toEqual([]);
        }
    });

    it("keeps a clause the plan names for the default wallet", () => {
        const plan = { registrations: { default: "founder", byClause: { "figaro-commerce": "founder" } } };
        expect(clausesPlannedForOthers(plan, SPECS, FILE)).toEqual([]);
    });
});
