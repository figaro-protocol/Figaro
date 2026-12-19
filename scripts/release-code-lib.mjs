// release-code-lib.mjs — the record key → contract map the scripts that read a
// deployment share: scripts/check-deployment.mjs and
// scripts/emit-release-code.mjs compare each contract's code with the
// release's build, and scripts/verify-etherscan.mjs verifies each on
// Etherscan. The reading of the code and the links between the contracts are
// the SDK's (sdk/src/releaseCode.ts), which the website reads too.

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

/** The record keys of CONTRACTS that a deployment creates only where its
 *  deploy was given an outside contract to bind: script/DeployBase.s.sol
 *  deploys the swap coordinator only where SWAP_ROUTER is set. The record
 *  names no outside contract, so it names the coordinator exactly where the
 *  deploy created one. */
export const OPTIONAL_CONTRACTS = ["witnessSwapAndCommitCoordinator"];
