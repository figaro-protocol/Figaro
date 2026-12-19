/**
 * The release code file `scripts/emit-release-code.mjs` writes is one the
 * page reads: its hashes are the page's own (lib/shared/runtimeCode.ts) over
 * the same code, and the page's parser accepts its shape.
 */
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { codeDigests } from "@/lib/shared/runtimeCode";
import { parseReleaseCodeFile } from "@/lib/shared/releaseCodeFile";
import { contractEntry } from "../../../scripts/emit-release-code.mjs";
import fixture from "../../../test/fixtures/release-code-artifact.json";

const code = fixture.deployedBytecode.object as Hex;
const refs = fixture.deployedBytecode.immutableReferences;

/** The script's entry for an artifact; a refusal fails the test with its reason. */
function entryOf(artifact: Parameters<typeof contractEntry>[0], declarations: Parameters<typeof contractEntry>[1]) {
    const { entry, problem } = contractEntry(artifact, declarations);
    if (!entry) throw new Error(`the script refused the fixture: ${problem}`);
    return entry;
}

describe("the page reads the code the script wrote the file from", () => {
    it("give the hashes the script writes into the release file", () => {
        const artifact = {
            deployedBytecode: fixture.deployedBytecode,
            metadata: { settings: { compilationTarget: { "src/core/attestation/AttestationCoordinator.sol": "AttestationCoordinator" } } },
            methodIdentifiers: {},
        };
        const entry = entryOf(artifact, new Map());
        const digests = codeDigests(code, entry);
        expect(digests.maskedKeccak).toBe(entry.maskedKeccak);
        expect(digests.executableKeccak).toBe(entry.executableKeccak);
        expect(digests.length).toBe(entry.runtimeLength);
    });
});

describe("parseReleaseCodeFile", () => {
    const artifact = {
        deployedBytecode: fixture.deployedBytecode,
        metadata: { settings: { compilationTarget: { "src/core/attestation/AttestationCoordinator.sol": "AttestationCoordinator" } } },
        methodIdentifiers: { "core()": "f2f4eb26" },
    };
    const declarations = new Map(Object.keys(refs).map((id) => [Number(id), { name: "core", declaredIn: "AttestationCoordinator", source: "src/core/attestation/AttestationCoordinator.sol" }]));
    const file = () => ({
        releaseCommit: "1".repeat(40),
        about: "fixture",
        build: { command: "forge build --via-ir --ast", solc: "0.8.39", evmVersion: "cancun", optimizer: true, runs: 200, viaIR: true, bytecodeHash: "ipfs" },
        guestKey: null,
        contracts: { attestationCoordinator: structuredClone(entryOf(artifact, declarations)) },
    });

    it("accepts the shape the script writes", () => {
        const r = parseReleaseCodeFile(file());
        expect(r.ok ? [] : r.problems).toEqual([]);
    });

    // Fails if the parser ignores what it does not know, or trusts a range.
    it("refuses an unknown key, a short hash and a range past the code", () => {
        const f = file();
        const c = f.contracts.attestationCoordinator;
        c.maskedKeccak = "0x12";
        c.immutables[0].ranges[0].start = c.runtimeLength;
        const r = parseReleaseCodeFile({ ...f, extra: 1 });
        expect(r.ok).toBe(false);
        const problems = r.ok ? [] : r.problems;
        expect(problems.some((p) => p.includes('unknown key "extra"'))).toBe(true);
        expect(problems.some((p) => p.includes("maskedKeccak"))).toBe(true);
        expect(problems.some((p) => p.includes("lies outside"))).toBe(true);
    });

    it("refuses a release commit that is not a full sha", () => {
        const r = parseReleaseCodeFile({ ...file(), releaseCommit: "abc" });
        expect(r.ok).toBe(false);
    });
});
