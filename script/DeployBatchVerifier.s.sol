// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/console.sol";
import {DeployBase} from "./DeployBase.s.sol";

/// @title DeployBatchVerifier — redeploy of the batch verifier alone
///
/// @notice Redeploys ONLY `FigaroBatchVerifier` beside a stack already live on
///         a public chain. The Core, the two registries and their stakes are
///         untouched, and the verifier reads none of them. The verifier is
///         `DeployBase._deployVerifier`, the one every full deployment runs.
///
///         `runFrom` is the whole deployment; the env-reading `run()` exists
///         for the wrapper (forge refuses an overloaded `run`). Tests call
///         `runFrom` directly — `vm.setEnv` is process-global and test
///         functions run in parallel, so a script tested through env races
///         its sibling tests.
///
/// Required environment variables (env-reading entry):
///   PRIVATE_KEY                 — deployer private key, on a fork rehearsal;
///                                 unset on a public chain, where the script
///                                 broadcasts as forge's `--sender` and the
///                                 device signs (DeployBase._signer)
///   SP1_VERIFIER                — the routed SP1 verifier the wrapper resolves on
///                                 SP1_VERIFIER_GATEWAY; bound, never the gateway
///   SP1_PROGRAM_VKEY            — the guest key the new verifier pins
contract DeployBatchVerifier is DeployBase {
    function run() external {
        runFrom(msg.sender, _envKey(), vm.envAddress("SP1_VERIFIER"), vm.envBytes32("SP1_PROGRAM_VKEY"));

        console.log("");
        console.log("Frontend .env values:");
        console.log("  NEXT_PUBLIC_BATCH_VERIFIER=           ", _batchVerifier);
    }

    /// @dev The verifier, signed as `_signer` decides for `sender`, the
    ///      address forge sends as, and `envKey`, the key in the environment.
    function runFrom(address sender, uint256 envKey, address verifier_, bytes32 vkey_) public {
        require(verifier_ != address(0), "SP1_VERIFIER not set");
        require(vkey_ != bytes32(0), "SP1_PROGRAM_VKEY not set");

        // With no key, the broadcast is as forge's sender, whose device signs.
        (uint256 key, address deployer) = _signer(envKey, sender);
        _startBroadcast(key, deployer);
        _deployVerifier(verifier_, vkey_);
        console.log("FigaroBatchVerifier:    ", _batchVerifier);
        vm.stopBroadcast();
    }
}
