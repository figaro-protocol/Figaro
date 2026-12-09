// release-code-lib.mjs — what the scripts that compare a deployment's code
// with the release's build share: the record key → contract map, the masking
// of a contract's immutables, and the split of the compiler's metadata tail.
//
// scripts/check-deployment.mjs compares the code at each record address with
// the compiled code; scripts/emit-release-code.mjs writes the release's code
// file a page reads to make the same comparison; scripts/verify-etherscan.mjs
// verifies each contract of the map on Etherscan. The frontend holds its own
// copy of the masking and the split in frontend/lib/shared/runtimeCode.ts,
// and frontend/tests/lib/releaseCodeParity.test.ts holds the two to the same
// bytes. This module imports nothing, so that test can load it as it is.

/** The record key → the contract compiled for it. `keyRegistry` is the list of
 *  keys: clauses, agreements and process designs, each entry under its kind. */
export const CONTRACTS = {
    figaroCore: "FigaroCore",
    attestationCoordinator: "AttestationCoordinator",
    keyRegistry: "KeyRegistry",
    membersRegistry: "MembersRegistry",
    florinToken: "FlorinToken",
    usageCounter: "UsageCounter",
    rpgfMinter: "RpgfMinter",
    batchVerifier: "FigaroBatchVerifier",
    witnessSwapAndCommitCoordinator: "WitnessSwapAndCommitCoordinator",
};

/** The record keys of CONTRACTS that a deployment creates only where the
 *  record names another key: script/DeployBase.s.sol deploys the swap
 *  coordinator only where SWAP_ROUTER is set, so a record with neither the
 *  coordinator nor `swapRouter` has none. Record key → the key it needs. */
export const CREATED_ONLY_WITH = {
    witnessSwapAndCommitCoordinator: "swapRouter",
};

/** The links the deploy wires: [record key, getter, record key it must read].
 *  Each getter is a public immutable of the first contract, so the word read
 *  out of its code and the getter's answer are the same value.
 *  frontend/lib/shared/compareRelease.ts holds the same table, and
 *  frontend/tests/lib/compareRelease.test.ts holds the two equal. */
export const LINKS = [
    ["attestationCoordinator", "core", "figaroCore"],
    ["usageCounter", "core", "figaroCore"],
    ["usageCounter", "members", "membersRegistry"],
    ["usageCounter", "processDesigns", "keyRegistry"],
    ["usageCounter", "batchVerifier", "batchVerifier"],
    ["batchVerifier", "usageCounter", "usageCounter"],
    ["rpgfMinter", "florin", "florinToken"],
    ["rpgfMinter", "counter", "usageCounter"],
    ["rpgfMinter", "members", "membersRegistry"],
    ["rpgfMinter", "processDesigns", "keyRegistry"],
    ["witnessSwapAndCommitCoordinator", "figaroCore", "figaroCore"],
    ["witnessSwapAndCommitCoordinator", "permit2", "permit2"],
    ["witnessSwapAndCommitCoordinator", "router", "swapRouter"],
];

/** Runtime code with every immutable's bytes zeroed, as hex without 0x. */
export function masked(hex, immutableReferences) {
    const bytes = Buffer.from(hex.replace(/^0x/, ""), "hex");
    for (const refs of Object.values(immutableReferences ?? {})) {
        for (const { start, length } of refs) bytes.fill(0, start, start + length);
    }
    return bytes.toString("hex");
}

/** The bytes of the metadata tail solc appends with `bytecodeHash = "ipfs"`,
 *  as every contract of the release is built: a CBOR map of two entries,
 *  `ipfs` → a 34-byte multihash (sha2-256, 32 bytes) and `solc` → three
 *  version bytes. 51 bytes, followed by their length in two big-endian bytes. */
const CBOR_HEAD = "a2" + "64" + "69706673" + "5822" + "1220";
const CBOR_SOLC = "64" + "736f6c63" + "43";
const CBOR_LENGTH = 51;

/**
 * Split runtime code into the code before the metadata tail and the tail.
 * Strict: it accepts only the two-entry map above, at exactly its length, and
 * returns null for anything else (no tail, another map, another hash, a length
 * that does not match). Hex in, 0x-prefixed hex out.
 * @returns {{ body: string, cbor: string, ipfs: string, solc: string } | null}
 */
export function splitMetadata(hex) {
    const code = hex.replace(/^0x/, "").toLowerCase();
    if (code.length % 2 !== 0 || code.length < 4) return null;
    const cborLength = parseInt(code.slice(-4), 16);
    if (cborLength !== CBOR_LENGTH) return null;
    const end = code.length - 4;
    const startAt = end - cborLength * 2;
    if (startAt < 0) return null;
    const cbor = code.slice(startAt, end);
    if (!cbor.startsWith(CBOR_HEAD)) return null;
    const solcAt = CBOR_HEAD.length + 64;
    if (cbor.slice(solcAt, solcAt + CBOR_SOLC.length) !== CBOR_SOLC) return null;
    const version = cbor.slice(solcAt + CBOR_SOLC.length);
    if (version.length !== 6) return null;
    const [major, minor, patch] = [0, 2, 4].map((i) => parseInt(version.slice(i, i + 2), 16));
    return {
        body: `0x${code.slice(0, startAt)}`,
        cbor: `0x${cbor}`,
        ipfs: `0x${cbor.slice(CBOR_HEAD.length - 4, solcAt)}`,
        solc: `${major}.${minor}.${patch}`,
    };
}
