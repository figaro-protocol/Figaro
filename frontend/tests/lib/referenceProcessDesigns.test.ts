/**
 * referenceProcessDesigns.test.ts — conformance for the user-onboarding set
 * (`agreements/*.json` and `process-designs/*.json`, the siblings of `clauses/`).
 * Each authored agreement is written by clause name and composed at seed
 * time (`composeAuthoredAgreement` over `clauses/`: names resolved to keys,
 * keyed); each reference process design names the
 * agreements its agreements bind and is built over them (`composeAuthoredProcessDesign`:
 * the entry binds the agreement's hash and carries its own parents). Built, it
 * must parse, hash, resolve its topology, compose only clauses that exist,
 * carry on every order exactly the clauses its authored agreement names, and
 * carry the editorial
 * identity a stranger reads first; every authored agreement must be bound
 * by at least one process design and carry its own words. Affixed documents must
 * reproduce their committed keccak from the shipped bytes.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { keccak256 } from "viem";
import { canonicalize, planProcessOrders, agreementClauses, processDesignHashOf, type HydratedProcessDesign } from "@figaro-protocol/sdk";
import { parseProcessDesignJson } from "@/lib/designer/processDesignToDraft";
import { authoredAgreements, authoredSpecSet, primeClauseSpecs, referenceProcessDesign, resolveAuthored } from "./primeClauseSpecs";

const PROCESS_DESIGNS_DIR = path.resolve(process.cwd(), "../process-designs");
const AGREEMENTS_DIR = path.resolve(process.cwd(), "../agreements");
const DOCUMENTS_DIR = path.join(PROCESS_DESIGNS_DIR, "documents");

const referenceFiles = readdirSync(PROCESS_DESIGNS_DIR).filter((f) => f.endsWith(".json")).sort();
const agreementFiles = readdirSync(AGREEMENTS_DIR).filter((f) => f.endsWith(".json")).sort();
const authored = authoredSpecSet().list();
const registeredClauseKeys = new Set<string>(authored.map((a) => a.clauseKey));
const consentKey = authored.find((a) => a.clauseId === "figaro-consent")?.clauseKey;

describe("reference process designs — the onboarding set", () => {
    beforeAll(async () => { await primeClauseSpecs(); });

    it("the set exists and carries at least the four ruled scenarios", () => {
        expect(referenceFiles.length).toBeGreaterThanOrEqual(4);
        for (const name of ["pos.json", "local-commerce.json", "freelancer.json", "tradelens.json"]) {
            expect(referenceFiles, `${name} is part of the onboarding set`).toContain(name);
        }
    });

    it("every authored agreement carries its own words and is bound by at least one reference process design", () => {
        const bound = new Set<string>();
        for (const file of referenceFiles) {
            const authored = JSON.parse(readFileSync(path.join(PROCESS_DESIGNS_DIR, file), "utf8")) as { agreements: { agreement: string }[] };
            for (const entry of authored.agreements) bound.add(entry.agreement);
        }
        expect(agreementFiles.length).toBeGreaterThan(0);
        for (const file of agreementFiles) {
            const doc = JSON.parse(readFileSync(path.join(AGREEMENTS_DIR, file), "utf8")) as { name?: string; summary?: string; clauses?: object };
            expect((doc.name ?? "").trim().length, `${file} names itself`).toBeGreaterThan(0);
            expect((doc.summary ?? "").trim().length, `${file} says what it is`).toBeGreaterThan(0);
            expect(doc.clauses, `${file} composes clauses`).toBeTypeOf("object");
            expect(bound.has(file.replace(/\.json$/, "")), `${file} is bound by a reference process design`).toBe(true);
        }
        // The shared ones are shared: a name bound by two process designs keys once.
        const keys = new Map(Object.entries(authoredAgreements()).map(([name, doc]) => [name, doc.clauses]));
        expect(keys.size).toBe(agreementFiles.length);
    });

    for (const file of referenceFiles) {
        describe(file, () => {
            // The seeding's build: the authored agreements composed by name over clauses/, the agreements keyed.
            const hydrated = (): HydratedProcessDesign => referenceProcessDesign(file);

            it("parses as a sound Process design and its process design hashes", () => {
                const { processDesign, agreements } = hydrated();
                const parsed = parseProcessDesignJson(canonicalize({ processDesign, agreements }));
                expect(parsed.ok, !parsed.ok ? (parsed as { error: string }).error : "").toBe(true);
                expect(processDesignHashOf(processDesign)).toMatch(/^0x[0-9a-f]{64}$/);
            });

            it("resolves its topology in commit order", () => {
                const processDesign = hydrated();
                expect(planProcessOrders(processDesign).length).toBe(processDesign.processDesign.agreements.length);
            });

            it("composes only clauses that exist, each order exactly the clauses its authored agreement names", () => {
                const hydratedProcessDesign = hydrated();
                const processDesign = hydratedProcessDesign.processDesign;
                const written = JSON.parse(readFileSync(path.join(PROCESS_DESIGNS_DIR, file), "utf8")) as { agreements: { agreement: string }[] };
                processDesign.agreements.forEach((entry, i) => {
                    const order = { id: entry.id, clauses: agreementClauses(hydratedProcessDesign, entry) };
                    for (const clauseKey of Object.keys(order.clauses)) {
                        expect(registeredClauseKeys.has(clauseKey), `${order.id} composes unknown clause ${clauseKey}`).toBe(true);
                    }
                    const named = resolveAuthored(JSON.parse(readFileSync(path.join(AGREEMENTS_DIR, `${written.agreements[i].agreement}.json`), "utf8")) as { clauses: object });
                    expect(Object.keys(order.clauses).sort(), `${order.id} carries what ${written.agreements[i].agreement} names`).toEqual(Object.keys(named.clauses).sort());
                });
            });

            it("carries the editorial identity a stranger reads first", () => {
                const processDesign = hydrated().processDesign as { name?: string; summary?: string; description?: string };
                for (const field of ["name", "summary", "description"] as const) {
                    expect((processDesign[field] ?? "").trim().length, `${field} is onboarding prose, not blank`).toBeGreaterThan(0);
                }
            });

            it("every affixed document reproduces its committed hash from the shipped bytes", () => {
                const processDesign = hydrated();
                for (const entry of processDesign.processDesign.agreements) {
                    const order = { clauses: agreementClauses(processDesign, entry) };
                    const documents = (consentKey ? order.clauses[consentKey as `0x${string}`] : undefined) as { documents?: Array<{ documentHash?: string; documentUri?: string }> } | undefined;
                    const consented = documents?.documents ?? [];
                    for (const doc of consented) {
                        // The affixed bytes ship beside the set so the pin —
                        // and therefore the composition — reproduces on any
                        // network.
                        expect(existsSync(DOCUMENTS_DIR), "process-designs/documents/ ships the affixed bytes").toBe(true);
                        const match = readdirSync(DOCUMENTS_DIR).some((f) =>
                            keccak256(new Uint8Array(readFileSync(path.join(DOCUMENTS_DIR, f)))) === doc.documentHash,
                        );
                        expect(match, `a shipped document reproduces ${doc.documentHash}`).toBe(true);
                    }
                }
            });
        });
    }
});
