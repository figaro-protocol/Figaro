/**
 * The page's reading of runtime code (lib/shared/runtimeCode.ts) and the
 * scripts' (scripts/release-code-lib.mjs, scripts/emit-release-code.mjs) give
 * the same bytes and the same hashes on one build's code, and the file the
 * script writes is one the page's parser accepts.
 *
 * Fails if either copy of the masking or of the metadata split diverges.
 */
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { codeDigests, maskImmutables, splitMetadata } from "@/lib/shared/runtimeCode";
import { parseReleaseCodeFile } from "@/lib/shared/releaseCodeFile";
import { masked, splitMetadata as scriptSplitMetadata } from "../../../scripts/release-code-lib.mjs";
import { contractEntry } from "../../../scripts/emit-release-code.mjs";
import fixture from "./__fixtures__/releaseCodeArtifact.json";

const code = fixture.deployedBytecode.object as Hex;
const refs = fixture.deployedBytecode.immutableReferences;
const ranges = Object.values(refs).flat();

/** The script's entry for an artifact; a refusal fails the test with its reason. */
function entryOf(artifact: Parameters<typeof contractEntry>[0], declarations: Parameters<typeof contractEntry>[1]) {
    const { entry, problem } = contractEntry(artifact, declarations);
    if (!entry) throw new Error(`the script refused the fixture: ${problem}`);
    return entry;
}

/** Variants of the code the two copies must treat alike. */
const tailAt = (code.length - 2) / 2 - 2 - 51;
const at = (i: number, v: string): Hex => `0x${code.slice(2, 2 + i * 2)}${v}${code.slice(4 + i * 2)}`;
const variants: Record<string, Hex> = {
    "the build's code": code,
    "a map of three entries": at(tailAt, "a3"),
    "a length read the other way round": `0x${code.slice(2, -4)}3300`,
    "no tail": `0x${code.slice(2, -106)}`,
    "uppercase hex": `0x${code.slice(2).toUpperCase()}`,
};

describe("the page and the scripts read runtime code alike", () => {
    it("mask the same bytes", () => {
        expect(maskImmutables(code, ranges)).toBe(`0x${masked(code, refs)}`);
    });

    for (const [label, variant] of Object.entries(variants)) {
        it(`split the metadata tail alike: ${label}`, () => {
            expect(splitMetadata(variant)).toEqual(scriptSplitMetadata(variant));
        });
    }

    it("the split accepts the build's own code", () => {
        expect(splitMetadata(code)).not.toBeNull();
    });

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
