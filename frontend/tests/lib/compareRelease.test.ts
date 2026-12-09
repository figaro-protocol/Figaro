/**
 * The comparison the `/contracts` page makes between the code at an address
 * and a release's code file (lib/shared/compareRelease.ts), on the code of a
 * real build (AttestationCoordinator, `forge build --via-ir`) and the entry
 * the release-code script writes for it.
 *
 * Each test names the change to the comparison it fails on.
 */
import { describe, expect, it } from "vitest";
import { getAddress, type Address, type Hex } from "viem";
import {
    LINKS, NO_CONSTANT_READS, compareCode, constantLines, constantWords, deploymentInputOf, entriesFor, expectedValuesOf,
    keysOutsideRelease, noAddressOf, releaseKeys, type DeploymentInput, type ReleaseCandidate,
} from "@/lib/shared/compareRelease";
import type { ReleaseCodeFile } from "@/lib/shared/releaseCodeFile";
import { FAILED, PENDING, present } from "@/lib/shared/networkRead";
import { LINKS as SCRIPT_LINKS } from "../../../scripts/release-code-lib.mjs";
import { contractEntry } from "../../../scripts/emit-release-code.mjs";
import fixture from "./__fixtures__/releaseCodeArtifact.json";

const built = fixture.deployedBytecode.object as Hex;
const refs = fixture.deployedBytecode.immutableReferences;
const ranges = Object.values(refs).flat();
const CORE = getAddress("0x00000000000000000000000000000000000c0e01");
const OTHER = getAddress("0x00000000000000000000000000000000000c0e02");
const COORDINATOR = getAddress("0x00000000000000000000000000000000000a7701");

/** The code with `word` written at every copy of the immutable. */
function deployedWith(word: Hex): Hex {
    let hex = built.slice(2);
    for (const { start, length } of ranges) hex = hex.slice(0, start * 2) + word.slice(2) + hex.slice((start + length) * 2);
    return `0x${hex}`;
}
const addressWord = (a: Address): Hex => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
const deployed = deployedWith(addressWord(CORE));

const artifact = {
    deployedBytecode: fixture.deployedBytecode,
    metadata: { settings: { compilationTarget: { "src/core/attestation/AttestationCoordinator.sol": "AttestationCoordinator" } } },
    methodIdentifiers: { "core()": "f2f4eb26" },
};
const declarations = new Map(Object.keys(refs).map((id) => [Number(id), { name: "core", declaredIn: "AttestationCoordinator", source: "src/core/attestation/AttestationCoordinator.sol" }]));

function entry() {
    const { entry: e, problem } = contractEntry(artifact, declarations);
    if (!e) throw new Error(`the script refused the fixture: ${problem}`);
    return structuredClone(e);
}

function file(commit: string, contracts: Record<string, ReturnType<typeof entry>>): ReleaseCandidate {
    const f = {
        releaseCommit: commit.repeat(40).slice(0, 40),
        about: "fixture",
        build: { command: "forge build --via-ir --ast", solc: "0.8.39", evmVersion: "cancun", optimizer: true, runs: 200, viaIR: true, bytecodeHash: "ipfs" },
        guestKey: null,
        contracts,
    } as unknown as ReleaseCodeFile;
    return { url: `/release-code/${f.releaseCommit}.json`, file: f };
}

const deployment = (addresses: Record<string, Address>): DeploymentInput => ({ chainId: 31337, addresses, programVKey: null, releaseCommit: null });

describe("compareCode", () => {
    // Fails if "0x" is mistaken for a failed read, or a failed read for "no code".
    it("tells a failed read, code not yet read and an address with no code apart", () => {
        const entries = entriesFor("attestationCoordinator", [file("1", { attestationCoordinator: entry() })]);
        expect(compareCode(FAILED, entries)).toEqual({ state: "failed" });
        expect(compareCode(PENDING, entries)).toEqual({ state: "reading" });
        expect(compareCode(present("0x" as Hex), entries)).toEqual({ state: "no-code" });
    });

    // Fails if the constants are not masked before hashing.
    it("matches the release's code whatever its constants hold", () => {
        const candidate = file("1", { attestationCoordinator: entry() });
        const v = compareCode(present(deployed), entriesFor("attestationCoordinator", [candidate]));
        expect(v.state).toBe("match");
    });

    // Fails if only one hash is computed: a change to the metadata tail alone
    // reads as other code.
    it("reads a change in the metadata tail alone as the same instructions", () => {
        // A byte of the IPFS multihash inside the tail: 53 bytes from the end is
        // the tail's first byte, and its multihash starts at its seventh.
        const tailByte = (deployed.length - 2) / 2 - 53 + 10;
        const changed = `0x${deployed.slice(2, 2 + tailByte * 2)}${deployed.slice(2 + tailByte * 2, 4 + tailByte * 2) === "00" ? "01" : "00"}${deployed.slice(4 + tailByte * 2)}` as Hex;
        const v = compareCode(present(changed), entriesFor("attestationCoordinator", [file("1", { attestationCoordinator: entry() })]));
        expect(v.state).toBe("metadata-only");
    });

    // Fails if the length is not compared before masking: masking code shorter
    // than a range throws.
    it("compares code shorter than the release's ranges without throwing, as other code", () => {
        const short = `0x${built.slice(2, 40)}` as Hex;
        const v = compareCode(present(short), entriesFor("attestationCoordinator", [file("1", { attestationCoordinator: entry() })]));
        expect(v).toMatchObject({ state: "differs", against: [{ digests: null, length: 19 }] });
    });

    // Fails if a default file stands in for a commit the deployment record does
    // not name: with every listed file compared, the one that matches is named.
    it("names the file that matches among every file compared", () => {
        const other = entry();
        other.maskedKeccak = `0x${"ab".repeat(32)}`;
        other.executableKeccak = `0x${"cd".repeat(32)}`;
        const a = file("a", { attestationCoordinator: other });
        const b = file("b", { attestationCoordinator: entry() });
        const v = compareCode(present(deployed), entriesFor("attestationCoordinator", [a, b]));
        expect(v).toMatchObject({ state: "match", candidate: { file: { releaseCommit: "b".repeat(40) } } });
        const none = compareCode(present(deployed), entriesFor("attestationCoordinator", [a]));
        expect(none.state).toBe("differs");
    });
});

describe("the constants", () => {
    const candidate = file("1", { attestationCoordinator: entry() });
    const e = candidate.file.contracts.attestationCoordinator;
    const lines = (code: Hex, addresses: Record<string, Address>, getters: Record<string, ReturnType<typeof present<Hex>>> = {}, expectedRaw?: unknown) => {
        const v = compareCode(present(code), entriesFor("attestationCoordinator", [candidate]));
        const words = constantWords(v, code, e, getters);
        return {
            v,
            lines: constantLines({
                key: "attestationCoordinator", address: COORDINATOR, chainId: 31337, words,
                deployment: deployment(addresses), expected: expectedRaw === undefined ? null : expectedValuesOf(expectedRaw), reads: NO_CONSTANT_READS,
            }),
        };
    };

    // Fails if immutables are left uncompared: the code matches while the
    // constant points elsewhere.
    it("compares each word read out of matching code with the deployment record", () => {
        const same = lines(deployed, { figaroCore: CORE }).lines;
        expect(same).toHaveLength(1);
        expect(same[0]).toMatchObject({ name: "core", readFrom: "code", shown: CORE });
        expect(same[0].comparisons).toEqual([{ against: "the deployment record's figaroCore", value: CORE, result: "same" }]);
        const differs = lines(deployed, { figaroCore: OTHER });
        expect(differs.v.state).toBe("match");
        expect(differs.lines[0].comparisons[0].result).toBe("differs");
    });

    // Fails if words are read out of code that did not match: their ranges
    // then mean nothing, so the getters answer instead.
    it("reads the getters, never the code, after a mismatch", () => {
        const other = `0x${built.slice(2, -2)}ff` as Hex;
        const { v, lines: ls } = lines(other, { figaroCore: CORE }, { core: present(addressWord(CORE)) });
        expect(v.state).toBe("differs");
        expect(ls).toHaveLength(1);
        expect(ls[0].readFrom).toBe("getter");
        expect(ls[0].comparisons[0].result).toBe("same");
        const short = lines(`0x${built.slice(2, 40)}` as Hex, { figaroCore: CORE }, {});
        expect(short.lines.every((l) => l.readFrom === "getter" && l.word.status === "pending")).toBe(true);
    });

    // Fails if the stated override of a link is ignored.
    it("holds a link to the address the expected-values file states in its place", () => {
        const { lines: ls } = lines(deployed, { figaroCore: OTHER }, {}, { links: { "attestationCoordinator.core": CORE } });
        expect(ls[0].comparisons).toEqual([{ against: "the address the expected-values file states for this link", value: CORE, result: "same" }]);
    });

    // Fails if "absent" is read as an address, or a getter the code has is
    // taken for the stated absence.
    it("holds a link stated absent to a getter the contract refuses", () => {
        const absent = { links: { "attestationCoordinator.core": "absent" } };
        const fromCode = lines(deployed, { figaroCore: CORE }, {}, absent).lines;
        expect(fromCode[0].comparisons[0].result).toBe("differs");
        const other = `0x${built.slice(2, -2)}ff` as Hex;
        const refused = lines(other, { figaroCore: CORE }, { core: { status: "absent" } as never }, absent).lines;
        expect(refused[0].comparisons[0].result).toBe("same");
    });

    // Fails if a default stands in for a value nothing states.
    it("leaves a constant nothing states not compared", () => {
        const { lines: ls } = lines(deployed, {});
        expect(ls[0].comparisons).toEqual([]);
        expect(ls[0].shown).toBe(addressWord(CORE));
    });
});

describe("the rows", () => {
    // Fails if the rows come from a fixed list in the page, not from the file.
    it("are the record keys the release files build, and the rest are outside the release", () => {
        const a = file("a", { attestationCoordinator: entry() });
        const b = file("b", { attestationCoordinator: entry(), someContract: entry() });
        expect(releaseKeys([a, b])).toEqual(["attestationCoordinator", "someContract"]);
        expect(keysOutsideRelease(deployment({ attestationCoordinator: CORE, daoTreasury: OTHER, figaroCore: CORE }), [a]))
            .toEqual(["daoTreasury", "figaroCore"]);
    });

    // Fails if a missing address is marked a failure, or the expected-values
    // file's silence about it is passed over.
    it("say whether the expected-values file states a missing address absent", () => {
        expect(noAddressOf("witnessSwapAndCommitCoordinator", expectedValuesOf({ fingerprintAbsent: ["witnessSwapAndCommitCoordinator"] }))).toBe("stated");
        expect(noAddressOf("batchVerifier", expectedValuesOf({ fingerprintAbsent: ["witnessSwapAndCommitCoordinator"] }))).toBe("disagree");
        expect(noAddressOf("batchVerifier", expectedValuesOf({}))).toBe("disagree");
        expect(noAddressOf("batchVerifier", null)).toBe("unstated");
    });

    it("read a deployment record's addresses, chain, guest key and release commit", () => {
        const d = deploymentInputOf({
            chainId: 11155111, figaroCore: CORE.toLowerCase(), deploymentBlock: 1,
            programVKey: `0x${"AB".repeat(32)}`, releaseCommit: "c".repeat(40),
        });
        expect(d).toEqual({ chainId: 11155111, addresses: { figaroCore: CORE }, programVKey: `0x${"ab".repeat(32)}`, releaseCommit: "c".repeat(40) });
        expect(deploymentInputOf({ chainId: 1 })).toBeNull();
    });
});

describe("the swap coordinator's outside contracts", () => {
    // The same build's code, its immutable named as the coordinator's router.
    const routerArtifact = { ...artifact, methodIdentifiers: { "router()": "f887ea40" } };
    const routerDeclarations = new Map(Object.keys(refs).map((id) => [Number(id), { name: "router", declaredIn: "WitnessSwapAndCommitCoordinator", source: "src/composability/WitnessSwapAndCommitCoordinator.sol" }]));
    const { entry: routerEntry } = contractEntry(routerArtifact, routerDeclarations);
    const candidate = file("1", { witnessSwapAndCommitCoordinator: routerEntry! });
    const routerLines = (addresses: Record<string, Address>, expectedRaw: unknown) => {
        const v = compareCode(present(deployed), entriesFor("witnessSwapAndCommitCoordinator", [candidate]));
        const words = constantWords(v, deployed, candidate.file.contracts.witnessSwapAndCommitCoordinator, {});
        return constantLines({
            key: "witnessSwapAndCommitCoordinator", address: COORDINATOR, chainId: 31337, words,
            deployment: deployment(addresses), expected: expectedValuesOf(expectedRaw), reads: NO_CONSTANT_READS,
        });
    };

    // Fails if the router is compared with a key of the deployment record, which
    // names no outside contract, or not compared with the expected-values file.
    it("compares the router with the expected-values file, never with the record", () => {
        const stated = routerLines({}, { witnessSwapAndCommitCoordinator: { router: CORE } });
        expect(stated[0]).toMatchObject({ name: "router" });
        expect(stated[0].comparisons).toEqual([{ against: "the expected-values file's witnessSwapAndCommitCoordinator.router", value: CORE, result: "same" }]);
        expect(routerLines({ swapRouter: CORE }, {})[0].comparisons).toEqual([]);
    });
});

describe("the wired links", () => {
    // Fails if the page's table and the scripts' drift apart.
    it("are the table scripts/check-deployment.mjs reads", () => {
        expect(LINKS).toEqual(SCRIPT_LINKS);
    });
});
