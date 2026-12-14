// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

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
import {FlorinToken} from "../src/rewards/FlorinToken.sol";
import {RpgfMinter} from "../src/rewards/RpgfMinter.sol";
import {UsageCounter} from "../src/rewards/UsageCounter.sol";
import "../src/core/verifier/FigaroBatchVerifier.sol";

/// @title DeployBase — the one deployment every chain's script runs
///
/// @notice Holds, once, what every deploy script shares: the reward schedule
///         (half-year periods and the release divisor), the florin allocation, the
///         registries, the counter↔verifier pair with its address prediction,
///         the minter, the florin and its genesis, the swap-router probe and the
///         coordinator. A chain's script adds its own parameters and its genuine
///         differences only. No function here logs: each script prints its own
///         lines, which the deploy wrappers parse, after the call that deployed
///         what they name. test/script/DeployWiringTest.t.sol runs every script
///         and reads each parameter back against one schedule stated in literals.
///
///         The rule: 256 HALF-YEAR accrual periods from genesis. Each period
///         with counted use releases 1/32 of the florins still in the
///         designers' reserve (600M at deploy); a period with no counted use
///         releases nothing. A period's release is shared among process
///         designs in proportion to their tallies: one count for each seller
///         of each closed process that names the design. No budget table, no
///         ceiling, no maximum release: the release depends only on the
///         reserve left, and the reserve is never released whole. Every
///         network, the devnet included, runs this same rule: a test that
///         needs a closed period advances the chain's clock past its end.
///
/// florin allocation (1B cap):
///    70M   (7%)  founders   — genesis mint (no vesting, no unlock)
///    30M   (3%)  supporters — genesis mint (no vesting, no unlock)
///   300M  (30%)  DAO        — genesis mint (no vesting, no unlock)
///   600M  (60%)  RPGF       — RpgfMinter registered at genesis (registerMinter
///                           precedes renounce, so the minter MUST exist here);
///                           paid from UsageCounter accrual to the designers
///                           of record of process designs, each claimed once
///                           per closed half-year period.
abstract contract DeployBase is Script {
    // ── The schedule ────────────────────────────────────────────────

    /// @dev One accrual period: half a year, on every chain.
    uint64 internal constant PERIOD = 365 days / 2;
    /// @dev Each period with counted use releases 1/RELEASE_DIVISOR of the
    ///      florins still in the reserve (RPGF_ALLOC at deploy, the cap the
    ///      florin registers for the minter): 18,750,000 florins for the first.
    ///      Immutable in the minter, the same on every chain.
    uint256 internal constant RELEASE_DIVISOR = 32;
    /// @dev How long a seller's member stake and a process design's
    ///      registration must have stood before they count.
    uint64 internal constant SEASONING = 90 days;

    // ── The florin allocation ───────────────────────────────────────

    uint256 internal constant FOUNDER_ALLOC = 70_000_000 ether; // 7%
    uint256 internal constant SUPPORTERS_ALLOC = 30_000_000 ether; // 3% — friends & family / early supporters
    uint256 internal constant DAO_ALLOC = 300_000_000 ether; // 30%
    uint256 internal constant RPGF_ALLOC = 600_000_000 ether; // 60%
    /// @dev The deployer's one-shot genesis cap: exactly the three genesis mints.
    uint256 internal constant GENESIS_ALLOC = FOUNDER_ALLOC + SUPPORTERS_ALLOC + DAO_ALLOC;

    // ── Deployment output addresses — set by the functions below ────

    address internal _core;
    address internal _attestation;
    address internal _swapCoordinator;
    /// @dev The list of keys (`KeyRegistry`): one deployment holding every
    ///      kind's entries, clauses, agreements and process designs.
    address internal _keys;
    address internal _members;
    address internal _usageCounter;
    address internal _batchVerifier;
    address internal _florin;
    address internal _rpgfMinter;

    // ── The schedule's values ───────────────────────────────────────

    /// @dev A genesis whose first period has already ended would open the
    ///      schedule on a closed period.
    function _requireFirstPeriodEndsInFuture(uint256 genesis) internal view {
        require(genesis + PERIOD > block.timestamp, "RPGF_GENESIS must place the first period end in the future");
    }

    // ── The swap venue ──────────────────────────────────────────────

    /// @dev Permit2 must hold code, and the router is probed for BEHAVIOR:
    ///      SwapRouter02 answers factory() and WETH9() with contracts. An
    ///      address is never trusted for existing alone (the SP1 gateway
    ///      lesson, RELEASE_READINESS 7.3(c)).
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
    ///      its own contract with its own stake and cooldown. The counter and
    ///      the minter read the list under the process design kind
    ///      (`src/rewards/ProcessDesignKind.sol`).
    function _deployRegistries(uint256 designerStake, uint256 memberStake, uint256 memberCooldown) internal {
        _keys = address(new KeyRegistry(designerStake));
        _members = address(new MembersRegistry(memberStake, memberCooldown));
    }

    /// @dev The counter and the verifier REFERENCE EACH OTHER — the verifier
    ///      writes the batch-path accrual, and the counter accepts that write
    ///      from no other address — so they deploy as an ADJACENT PAIR: the
    ///      counter binds the verifier's predicted address, the verifier binds
    ///      the counter's real one, and the prediction is required to have
    ///      held. A wrong guess fails the deploy instead of producing a counter
    ///      no verifier can write to. Reads `_core` and the two registries.
    ///      The verifier's genesis root is its own (`genesisRoot()`, zero: the
    ///      guest's state tree over no entries). Not a florin minter, never will be.
    function _deployPair(address deployer, address sp1Verifier, bytes32 vkey, uint64 genesis) internal {
        // The next two CREATEs from this deployer, in order: the counter,
        // then the verifier.
        address predictedVerifier = vm.computeCreateAddress(deployer, vm.getNonce(deployer) + 1);
        _usageCounter = address(
            new UsageCounter(
                _core,
                _members, // the seller's live, seasoned member stake
                _keys, // the process design's live, seasoned registration, under its kind
                predictedVerifier, // proof-gated writer of the batch-path accrual
                SEASONING,
                genesis,
                PERIOD
            )
        );
        _batchVerifier = address(new FigaroBatchVerifier(sp1Verifier, vkey, _usageCounter));
        require(_batchVerifier == predictedVerifier, "verifier address prediction failed");
    }

    /// @dev The florin, then the RPGF minter over a reserve of RPGF_ALLOC,
    ///      registered at that same cap. The minter must exist at genesis:
    ///      registerMinter only works before renounce, and renounce is
    ///      irreversible. Nothing is posted, bonded or challenged: the counter
    ///      records verified usage as it happens and the minter pays pro rata
    ///      from a period that has closed.
    function _deployFlorinAndMinter() internal {
        FlorinToken florin = new FlorinToken();
        _florin = address(florin);
        _rpgfMinter = address(new RpgfMinter(_florin, _usageCounter, _members, _keys, RPGF_ALLOC, RELEASE_DIVISOR));
        florin.registerMinter(_rpgfMinter, RPGF_ALLOC);
    }

    /// @dev The genesis distribution, then the renounce. The deployer is
    ///      registered as a one-shot minter capped at exactly the genesis 400M,
    ///      so this is the ONLY deployer-side minting there can ever be. After
    ///      the renounce no minter can be registered and the deployer cannot
    ///      mint again: the full 1B cap is spoken for, 400M by these mints and
    ///      600M through the RpgfMinter's per-period claims.
    function _mintGenesisAndRenounce(address deployer, address[] memory to, uint256[] memory amounts) internal {
        FlorinToken florin = FlorinToken(_florin);
        florin.registerMinter(deployer, GENESIS_ALLOC);
        uint256 sum = 0;
        for (uint256 i = 0; i < to.length; ++i) {
            florin.mint(to[i], amounts[i]);
            sum += amounts[i];
        }
        require(sum == GENESIS_ALLOC, "the genesis mints must exhaust the genesis allocation");
        florin.renounceDeployerMint();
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
///         rehearsal, with the same parameters, the real half-year schedule and the
///         real 28-day cooldown (compressed-time claim rehearsal is the
///         devnet's job). No mock is deployed.
///
/// Required environment variables:
///   PRIVATE_KEY        — deployer private key, on an Anvil fork rehearsal
///                        alone. Unset on a public chain: the script
///                        broadcasts as the sender forge names (`--ledger
///                        --sender <address>`), and the device signs
///   FOUNDER_WALLET     — receives the 70M founder allocation at genesis
///   SUPPORTERS_WALLET  — receives the 30M supporters allocation at genesis
///   DAO_WALLET         — receives the 300M DAO allocation: the treasury's Safe,
///                        which stands on the chain before the script runs
///   RPGF_GENESIS       — unix timestamp anchoring the reward schedule
///   SP1_VERIFIER       — the SP1 verifier Succinct's gateway routes for this
///                        release's proofs, resolved by the wrapper on
///                        SP1_VERIFIER_GATEWAY and bound here, never the gateway
///   SP1_PROGRAM_VKEY   — the guest program's verification key
///
/// Optional environment variables:
///   SWAP_ROUTER        — Uniswap SwapRouter02 on the target chain. Unset on a
///                        chain that has none: the script then deploys, checks
///                        and prints no swap coordinator, reads no PERMIT2, and
///                        deploys the Core, the registries and the rewards the
///                        same way
///   PERMIT2            — Permit2 on the target chain, read only when
///                        SWAP_ROUTER is set
///
/// @dev Both paths bind an attestation the same way: to its signed agreement
///      (merkle inclusion) and to its content (keccak256), and neither
///      validates the content's shape — well-formedness is an off-chain SDK /
///      read-time concern. Neither `AttestationCoordinator` nor
///      `FigaroBatchVerifier` reads a registry, so any clause key is
///      attestable — and batch-resolvable — with no per-clause on-chain code.
///
/// @dev Deployer renounces minting rights at the end of this script. No new minters
///      can ever be registered afterward.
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
        if (key != 0) _runWith(key, permit2, router);
        else _runAs(deployer, permit2, router);
    }

    /// @dev The deployment with its swap venue named, signed with a key. A
    ///      router of zero deploys no swap coordinator; every other contract
    ///      is deployed the same. `_runAs` is the same, broadcast as a sender.
    function _runWith(uint256 privateKey, address permit2, address router) internal {
        _validateEnv();
        vm.startBroadcast(privateKey);
        _deployAs(vm.addr(privateKey), permit2, router);
    }

    /// @dev A chain's treasury line, printed after the minter is registered.
    function _logTreasury() internal virtual {}

    /// @dev A chain's treasury line in the address summary.
    function _logTreasurySummary() internal view virtual {}

    // ── Environment validation ───────────────────────────────────────

    function _validateEnv() internal view {
        require(vm.envAddress("FOUNDER_WALLET") != address(0), "FOUNDER_WALLET not set");
        require(vm.envAddress("SUPPORTERS_WALLET") != address(0), "SUPPORTERS_WALLET not set");
        require(vm.envAddress("DAO_WALLET") != address(0), "DAO_WALLET not set");
        _requireFirstPeriodEndsInFuture(vm.envUint("RPGF_GENESIS"));
    }

    // ── The Core + compositions ────────────────────────────────

    function _deployProtocol(address deployer, address permit2, address router) internal {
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
        // 0.05 ETH per registration, returned in one call with no wait: a key
        // is the hash of its content and holds no name, so there is nothing to
        // take but bytes (DESIGN_DECISIONS § 7, § 41).
        // What sizes the stake: it is each entry's listing price, the spam
        // floor, cleared ~100× over registration gas. Only process designs
        // earn from the designers' reserve, and a process design earns only
        // while its stake is live at the count and at the claim
        // (`UsageCounter._refusal`, `RpgfMinter._isDesigner`) and once it has
        // been registered for the seasoning time, so a process design's
        // stake is held for that long before it earns anything. A clause or a
        // registered agreement earns nothing from the reserve.
        //
        // ── MembersRegistry — the stake and the wait ──
        // What the two parameters price, read from the code:
        //   - A count needs a member stake. `UsageCounter._refusal` refuses
        //     the seller of an order unless `MembersRegistry.liveSince(seller)`
        //     is non-zero and at least SEASONING old, so each wallet a count
        //     names holds a stake of its own that has stood that long.
        //   - The wait stops one stake serving many wallets in turn.
        //     `requestWithdrawal` ends the member's standing at once (it clears
        //     `liveSince`) and `withdraw` returns the deposit only after
        //     `withdrawalCooldown`, so a deposit moves to a next wallet at most
        //     once per T.
        //   - D = 0.05 ether: ~100× the registration gas (the spam floor) while
        //     staying inside what a genuine small seller commits to be
        //     discoverable at all; denominated in ETH only — no fiat anchor.
        //   - T = 28 days: against half-year periods (P = 182.5 days)
        //     P/T ≈ 6.5, so by the wait alone one deposit stands behind at
        //     most about six wallets in turn in one period. Seasoning adds to
        //     it: the next wallet's stake counts only once it has stood
        //     SEASONING, so it counts no sooner than T + SEASONING after the
        //     last wallet requested withdrawal. De-surfacing stays immediate
        //     at request; only the ETH release waits. Costless to a seller who
        //     stays; only a change of wallet pays it.
        // The stake and the wait price a change of identity; they do not
        // prevent it.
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
        require(vm.envAddress("SP1_VERIFIER") != address(0), "SP1_VERIFIER not set");
        require(vm.envBytes32("SP1_PROGRAM_VKEY") != bytes32(0), "SP1_PROGRAM_VKEY not set");
        _deployPair(
            deployer,
            vm.envAddress("SP1_VERIFIER"),
            vm.envBytes32("SP1_PROGRAM_VKEY"),
            uint64(vm.envUint("RPGF_GENESIS"))
        );
        console.log("UsageCounter:           ", _usageCounter);
        console.log("FigaroBatchVerifier:    ", _batchVerifier);
    }

    // ── florin token + genesis distribution ─────────────────────────

    function _deployFlorinEcosystem(address deployer) internal {
        _deployFlorinAndMinter();
        console.log("FlorinToken:               ", _florin);
        console.log("RpgfMinter:             ", _rpgfMinter);

        _logTreasury();

        address[] memory to = new address[](3);
        uint256[] memory amounts = new uint256[](3);
        (to[0], amounts[0]) = (vm.envAddress("FOUNDER_WALLET"), FOUNDER_ALLOC);
        (to[1], amounts[1]) = (vm.envAddress("SUPPORTERS_WALLET"), SUPPORTERS_ALLOC);
        (to[2], amounts[2]) = (vm.envAddress("DAO_WALLET"), DAO_ALLOC);
        _mintGenesisAndRenounce(deployer, to, amounts);
        console.log("FlorinToken: genesis mint complete (founder + supporters + DAO)");
        // The balances the wrapper reads back from the chain, printed from
        // the one allocation above rather than restated in the wrapper.
        console.log("  FLORIN_GENESIS_FOUNDER_WEI=", FOUNDER_ALLOC);
        console.log("  FLORIN_GENESIS_SUPPORTERS_WEI=", SUPPORTERS_ALLOC);
        console.log("  FLORIN_GENESIS_DAO_WEI=", DAO_ALLOC);
        console.log("FlorinToken: deployer mint renounced (permanent)");
    }

    /// @dev The same deployment as `_runWith`, broadcast as `deployer`: the
    ///      sender forge names, whose device signs each transaction.
    function _runAs(address deployer, address permit2, address router) internal {
        _validateEnv();
        vm.startBroadcast(deployer);
        _deployAs(deployer, permit2, router);
    }

    /// @dev Everything after the broadcast starts, the same for both signers.
    function _deployAs(address deployer, address permit2, address router) private {
        _deployProtocol(deployer, permit2, router);
        _deployFlorinEcosystem(deployer);

        vm.stopBroadcast();

        _logAddresses(permit2, router);
    }

    // ── Address summary ──────────────────────────────────────────────

    function _logAddresses(address permit2, address router) internal view {
        console.log("---");
        console.log("Set these in your .env:");
        console.log("  NEXT_PUBLIC_FIGARO_CORE=              ", _core);
        console.log("  NEXT_PUBLIC_ATTESTATION_COORDINATOR=  ", _attestation);
        if (router != address(0)) {
            console.log("  NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR=", _swapCoordinator);
            console.log("  NEXT_PUBLIC_SWAP_ROUTER=", router);
            console.log("  NEXT_PUBLIC_PERMIT2=", permit2);
        }
        console.log("  NEXT_PUBLIC_KEY_REGISTRY=             ", _keys);
        console.log("  NEXT_PUBLIC_MEMBERS_REGISTRY=       ", _members);
        console.log("  NEXT_PUBLIC_FLORIN_TOKEN_ADDRESS=        ", _florin);
        console.log("  NEXT_PUBLIC_USAGE_COUNTER=            ", _usageCounter);
        console.log("  NEXT_PUBLIC_RPGF_MINTER=              ", _rpgfMinter);
        console.log("  NEXT_PUBLIC_BATCH_VERIFIER=           ", _batchVerifier);
        _logTreasurySummary();
        console.log("---");
    }
}
