// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Script.sol";
import "forge-std/console.sol";

import "../src/core/kernel/FigaroCore.sol";
import "../src/core/attestation/AttestationCoordinator.sol";
// Named import: the coordinator declares its own local-minimal `IFigaroCore`
// (the coordinator exemplar), which would collide with AttestationCoordinator's.
import {WitnessSwapAndCommitCoordinator} from "../src/composability/WitnessSwapAndCommitCoordinator.sol";
// The list of keys: clauses, agreements and process designs, each entry under
// its kind, in one deployment by `_deployRegistries`.
import {KeyRegistry} from "../src/registries/KeyRegistry.sol";
import {MembersRegistry} from "../src/registries/MembersRegistry.sol";
import "../src/core/verifier/FigaroBatchVerifier.sol";

/// @title DeployBase — the one deployment every chain's script runs
///
/// @notice Holds, once, what every deploy script shares: the Core, the
///         registries, the batch verifier, the swap-router probe and the
///         coordinator. A chain's script adds its own parameters and its genuine
///         differences only. No function that deploys logs: each script prints its
///         own lines, which the deploy wrappers parse, after the call that deployed
///         what they name. test/script/DeployWiringTest.t.sol runs every script
///         and reads each parameter back against literals.
abstract contract DeployBase is Script {
    // ── Deployment output addresses — set by the functions below ────

    address internal _core;
    address internal _attestation;
    address internal _swapCoordinator;
    /// @dev The list of keys (`KeyRegistry`): one deployment holding every
    ///      kind's entries, clauses, agreements and process designs.
    address internal _keys;
    address internal _members;
    address internal _batchVerifier;

    // ── The swap venue ──────────────────────────────────────────────

    /// @dev Permit2 must hold code, and the router is probed for BEHAVIOR:
    ///      SwapRouter02 answers factory() and WETH9() with contracts. An
    ///      address is never trusted for existing alone (the lesson of
    ///      the SP1 gateway).
    function _requireSwapVenue(address permit2, address router) internal view {
        require(permit2.code.length != 0, "PERMIT2 has no code on this chain");
        (bool okF, bytes memory f) = router.staticcall(abi.encodeWithSignature("factory()"));
        (bool okW, bytes memory w) = router.staticcall(abi.encodeWithSignature("WETH9()"));
        require(
            okF && f.length == 32 && abi.decode(f, (address)).code.length != 0,
            "SWAP_ROUTER: factory() is not a contract - not SwapRouter02"
        );
        require(
            okW && w.length == 32 && abi.decode(w, (address)).code.length != 0,
            "SWAP_ROUTER: WETH9() is not a contract - not SwapRouter02"
        );
    }

    // ── The deployment, in the order every script runs it ───────────

    /// @dev FigaroCore, then the AttestationCoordinator that reads it.
    function _deployCore() internal {
        _core = address(new FigaroCore());
        _attestation = address(new AttestationCoordinator(_core));
    }

    /// @dev The swap-funded on-ramp. Composition, not Core: it points at
    ///      FigaroCore, Permit2 and a SwapRouter02, and nothing points back.
    function _deploySwapCoordinator(address core, address permit2, address router) internal {
        _swapCoordinator = address(new WitnessSwapAndCommitCoordinator(core, permit2, router));
    }

    /// @dev The two registries, in one order: the list of keys (one stake for
    ///      every kind: clauses, agreements, process designs), then members,
    ///      its own contract with its own stake and cooldown.
    function _deployRegistries(uint256 designerStake, uint256 memberStake, uint256 cooldown) internal {
        _keys = address(new KeyRegistry(designerStake, cooldown));
        _members = address(new MembersRegistry(memberStake, cooldown));
    }

    /// @dev The batch verifier, bound to one SP1 verifier and one program
    ///      key. It reads no other contract of the stack. Its genesis root is
    ///      its own (`genesisRoot()`, zero: the guest's state tree over no
    ///      entries).
    function _deployVerifier(address sp1Verifier, bytes32 vkey) internal {
        _batchVerifier = address(new FigaroBatchVerifier(sp1Verifier, vkey));
    }

    /// @dev The two values a real verifier is bound to, refused at zero. A
    ///      script that deploys the verifier alone asks before its broadcast.
    function _requireVerifierInputs(address sp1Verifier, bytes32 vkey) internal pure {
        require(sp1Verifier != address(0), "SP1_VERIFIER not set");
        require(vkey != bytes32(0), "SP1_PROGRAM_VKEY not set");
    }

    /// @dev The summary lines of a deployed swap coordinator, which the deploy
    ///      wrappers parse.
    function _logSwapSummary(address permit2, address router) internal view {
        console.log("  NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR=", _swapCoordinator);
        console.log("  NEXT_PUBLIC_SWAP_ROUTER=", router);
        console.log("  NEXT_PUBLIC_PERMIT2=", permit2);
    }

    // ── The signer ──────────────────────────────────────────────────

    /// @dev PRIVATE_KEY as forge hands it to the script: unset or empty reads
    ///      as zero, any other value must parse as a key. Forge also loads the
    ///      repository's `.env`, which is how a key can reach a run the
    ///      wrapper signs on a Ledger; `_signer` refuses that key unless it is
    ///      the sender's, and the wrapper refuses such a `.env` before forge
    ///      runs (scripts/deploy-common.sh, select_signer).
    function _envKey() internal view returns (uint256) {
        return _keyFrom(vm.envOr("PRIVATE_KEY", string("")));
    }

    /// @dev A key from its text: empty is zero.
    function _keyFrom(string memory raw) internal pure returns (uint256) {
        return bytes(raw).length == 0 ? 0 : vm.parseUint(raw);
    }

    /// @dev Who signs a run, from the key in the environment and the sender
    ///      forge names (`msg.sender` of `run`). With no key, the run
    ///      broadcasts as the sender: a Ledger signs on a public chain
    ///      (`--ledger --sender`), the fork signs for an impersonated address
    ///      in the fork rehearsal (`--unlocked --sender`), and forge's default
    ///      sender, which holds no key, is refused. With a key, a sender forge
    ///      names must be the key's own address, so a key never signs in a
    ///      named sender's place. Returns the key to broadcast with, zero to
    ///      broadcast as `deployer`.
    function _signer(uint256 envKey, address sender) internal pure returns (uint256 key, address deployer) {
        if (envKey == 0) {
            require(sender != DEFAULT_SENDER, "no signer: set PRIVATE_KEY, or pass forge --ledger --sender <address>");
            return (0, sender);
        }
        deployer = vm.addr(envKey);
        require(
            sender == DEFAULT_SENDER || sender == deployer,
            "PRIVATE_KEY is not the address forge sends as: unset PRIVATE_KEY (and any .env that sets it)"
        );
        return (envKey, deployer);
    }

    /// @dev The broadcast `_signer` names: with the key, or as the deployer.
    function _startBroadcast(uint256 key, address deployer) internal {
        if (key != 0) vm.startBroadcast(key);
        else vm.startBroadcast(deployer);
    }
}

/// @title DeployPublicStack — the full stack on a public network
///
/// @notice Mainnet and Sepolia run this one deployment: Sepolia is the mainnet
///         rehearsal, with the same parameters and the real 28-day
///         cooldown. No mock is deployed.
///
/// Required environment variables:
///   PRIVATE_KEY        — deployer private key, on an Anvil fork rehearsal
///                        alone. Unset on a public chain: the script
///                        broadcasts as the sender forge names (`--ledger
///                        --sender <address>`), and the device signs
///   DAO_WALLET         — the DAO's treasury: a Safe, which stands on the
///                        chain before the script runs. The script deploys
///                        nothing to it and sends it nothing
///   SP1_VERIFIER       — the SP1 verifier Succinct's gateway routes for this
///                        release's proofs, resolved by the wrapper on
///                        SP1_VERIFIER_GATEWAY and bound here, never the gateway
///   SP1_PROGRAM_VKEY   — the guest program's verification key
///
/// Optional environment variables:
///   SWAP_ROUTER        — Uniswap SwapRouter02 on the target chain. Unset on a
///                        chain that has none: the script then deploys, checks
///                        and prints no swap coordinator, reads no PERMIT2, and
///                        deploys the Core, the registries and the batch
///                        verifier the same way
///   PERMIT2            — Permit2 on the target chain, read only when
///                        SWAP_ROUTER is set
///
/// @dev Both paths bind an attestation the same way: to its signed agreement
///      (merkle inclusion) and to its content (keccak256), and neither
///      validates the content's shape — well-formedness is an off-chain SDK /
///      read-time concern. Neither `AttestationCoordinator` nor
///      `FigaroBatchVerifier` reads a registry, so any clause key is
///      attestable — and batch-resolvable — with no per-clause on-chain code.
abstract contract DeployPublicStack is DeployBase {
    function run() external {
        _run(msg.sender, _envKey());
    }

    /// @dev `run` for the sender forge names and the key in the environment
    ///      (`_signer`): with the key, or broadcast as the sender.
    function _run(address sender, uint256 envKey) internal {
        address router = vm.envOr("SWAP_ROUTER", address(0));
        address permit2 = router == address(0) ? address(0) : vm.envAddress("PERMIT2");
        (uint256 key, address deployer) = _signer(envKey, sender);
        _runWith(key, deployer, permit2, router);
    }

    /// @dev The deployment with its swap venue named, signed with `key` or,
    ///      with no key, broadcast as `deployer`, the sender forge names,
    ///      whose device signs each transaction. A router of zero deploys no
    ///      swap coordinator; every other contract is deployed the same.
    function _runWith(uint256 key, address deployer, address permit2, address router) internal {
        _validateEnv();
        _startBroadcast(key, deployer);
        _deployProtocol(permit2, router);
        _logTreasury();

        vm.stopBroadcast();

        _logAddresses(permit2, router);
    }

    /// @dev A chain's treasury line, printed after the contracts' lines.
    function _logTreasury() internal virtual {}

    /// @dev A chain's treasury line in the address summary.
    function _logTreasurySummary() internal view virtual {}

    // ── Environment validation ───────────────────────────────────────

    function _validateEnv() internal view {
        require(vm.envAddress("DAO_WALLET") != address(0), "DAO_WALLET not set");
    }

    // ── The Core + compositions ────────────────────────────────

    function _deployProtocol(address permit2, address router) internal {
        _deployCore();
        console.log("FigaroCore:             ", _core);
        console.log("AttestationCoordinator: ", _attestation);

        // ── WitnessSwapAndCommitCoordinator (the swap-funded on-ramp) ──────
        // Points at FigaroCore, canonical Permit2 and the chain's Uniswap
        // SwapRouter02 (env — from Uniswap's deployment docs), the router
        // probed for behavior first. On a chain with no router nothing is
        // deployed in its place. A stack already live without it takes it
        // alone via script/DeploySwapCoordinator.s.sol.
        if (router != address(0)) {
            _requireSwapVenue(permit2, router);
            _deploySwapCoordinator(_core, permit2, router);
            console.log("WitnessSwapAndCommitCoordinator:", _swapCoordinator);
        }

        // ── Designer-side stakes (Clause / Process / Agreement) ──
        // 0.05 ETH per registration, returned in two calls with the wait T
        // below between them. A key is the hash of its content and holds no
        // name, so there is nothing to take but bytes (DESIGN_DECISIONS § 7);
        // what the wait is for is § 41.
        // What sizes the stake: it is each entry's listing price, the spam
        // floor, cleared ~100× over registration gas.
        //
        // ── MembersRegistry — the stake and the wait ──
        // What the two parameters price, read from the code:
        //   - The wait stops one stake serving many wallets in turn.
        //     `requestWithdrawal` ends the member's standing at once (it clears
        //     `liveSince`) and `withdraw` returns the deposit only after
        //     `withdrawalCooldown`, so a deposit moves to a next wallet at most
        //     once per T.
        //   - D = 0.05 ether: ~100× the registration gas (the spam floor) while
        //     staying inside what a genuine small member commits to be
        //     discoverable at all; denominated in ETH only — no fiat anchor.
        //   - T = 28 days: one deposit stands behind at most about thirteen
        //     wallets in turn in one year. De-surfacing stays immediate at
        //     request; only the ETH release waits. Costless to a member who
        //     stays; only a change of wallet pays it.
        // The stake and the wait price a change of identity; they do not
        // prevent it.
        //
        // ── KeyRegistry — the same wait, for its own reasons ──
        // A key's stake is returned in two calls with the same T between them
        // (docs/DESIGN_DECISIONS.md § 41). The request withdraws the entry at
        // once; processes already running on it go on during the wait. And a
        // rival that registers a designer's key only to kill it holds a whole
        // stake locked for T on each key, where one call cost it gas alone.
        //
        // Clauses are NOT registered here. Their content is pinned to IPFS +
        // anchored in the list of keys by frontend/scripts/populate-clauses.mjs —
        // the single clause-population path, so each on-chain (clauseKey,
        // contentURI) points at a REAL pinned spec whose bytes hash to the key.
        // There is no per-clause on-chain validator to bind. Run
        // populate-clauses.mjs after broadcast.
        _deployRegistries(0.05 ether, 0.05 ether, 28 days);
        console.log("KeyRegistry:           ", _keys);
        console.log("MembersRegistry:       ", _members);

        // ── FigaroBatchVerifier (proof-based batch resolution) ─────
        // SP1_VERIFIER: the SP1 verifier contract Succinct's gateway routes
        // for this release's proofs, resolved by the deploy wrapper on
        // SP1_VERIFIER_GATEWAY and bound here immutably — never the gateway,
        // whose owner can freeze a route; the constructor probes
        // VERIFIER_HASH() and refuses a gateway.
        // SP1_PROGRAM_VKEY: the guest program's verification key —
        // `SP1_VKEY_ONLY=1 cargo run -p figaro-prove-test --release`.
        address sp1Verifier = vm.envAddress("SP1_VERIFIER");
        bytes32 vkey = vm.envBytes32("SP1_PROGRAM_VKEY");
        _requireVerifierInputs(sp1Verifier, vkey);
        _deployVerifier(sp1Verifier, vkey);
        console.log("FigaroBatchVerifier:    ", _batchVerifier);
    }

    // ── Address summary ──────────────────────────────────────────────

    function _logAddresses(address permit2, address router) internal view {
        console.log("---");
        console.log("Set these in your .env:");
        console.log("  NEXT_PUBLIC_FIGARO_CORE=              ", _core);
        console.log("  NEXT_PUBLIC_ATTESTATION_COORDINATOR=  ", _attestation);
        if (router != address(0)) _logSwapSummary(permit2, router);
        console.log("  NEXT_PUBLIC_KEY_REGISTRY=             ", _keys);
        console.log("  NEXT_PUBLIC_MEMBERS_REGISTRY=       ", _members);
        console.log("  NEXT_PUBLIC_BATCH_VERIFIER=           ", _batchVerifier);
        _logTreasurySummary();
        console.log("---");
    }
}
