/**
 * A release-code file of one commit as `/contracts` reads it: the build the
 * repository's release is made with, and the Core's entry under the two
 * digests a test gives. Constants and builders only: importing it registers
 * no stand-in.
 */
import type { Hex } from "viem";
import type { ReleaseBuild, ReleaseCodeFile, ReleaseContract } from "@/lib/shared/releaseCodeFile";

/** The build a release file states. */
export const RELEASE_BUILD: ReleaseBuild = { command: "forge build --via-ir --ast", solc: "0.8.39", evmVersion: "cancun", optimizer: true, runs: 200, viaIR: true, bytecodeHash: "ipfs" };

/** The Core's entry: 100 bytes of code, no constant, one function. */
export function coreEntry(maskedKeccak: Hex, executableKeccak: Hex = maskedKeccak): ReleaseContract {
    return {
        name: "FigaroCore", source: "src/core/kernel/FigaroCore.sol", runtimeLength: 100,
        maskedKeccak, executableKeccak, metadata: { cborLength: 51, ipfs: `0x1220${"00".repeat(32)}`, solc: "0.8.39" },
        immutables: [], functions: { "commit()": "0x12345678" },
    };
}

/** The release file of `commit` that builds `figaroCore` alone. */
export function releaseFile(commit: string, figaroCore: ReleaseContract): ReleaseCodeFile {
    return { releaseCommit: commit, about: "", guestKey: null, build: RELEASE_BUILD, contracts: { figaroCore } };
}
