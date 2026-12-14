// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {BatchHashes} from "test/helpers/BatchHashes.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import "src/core/verifier/FigaroBatchVerifier.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {PROCESS_DESIGN_KIND} from "src/rewards/ProcessDesignKind.sol";
import {MockProcessDesignStake} from "test/helpers/MockProcessDesignStake.sol";
import "src/mocks/MockSP1Verifier.sol";
import "src/mocks/MockERC20.sol";
import {MockERC20FeeOnTransfer} from "src/mocks/MockERC20FeeOnTransfer.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {MockERC20NoReturn} from "src/mocks/MockERC20NoReturn.sol";
import {MockERC20Blocklist} from "src/mocks/MockERC20Blocklist.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";
import {FlorinToken} from "src/rewards/FlorinToken.sol";
import {MockERC1271Wallet} from "src/mocks/MockERC1271Wallet.sol";
import {MockDelegatingWallet} from "src/mocks/MockDelegatingWallet.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @dev Unit tests for the batch verifier: nine-word public values,
///      net-position reconciliation, the re-emitted attestations, and the
///      RPGF usage bridge. Hash packing here mirrors the
///      `figaro-kernel` crate's compute_*_hash functions; the byte-exact cross-language
///      lock is the sequencer batch e2e (the proof program's real output resolved
///      through this contract).
/// @dev The verifier suite's state, setUp and helpers, with no test, so a suite that needs them (BatchGasCeilingTest) inherits them without running this suite's tests again.
abstract contract FigaroBatchVerifierFixture is Test {
    FigaroBatchVerifier verifier;
    KeyRegistry registry;
    MockSP1Verifier sp1;
    MockERC20 token;
    /// @dev A REAL counter, not a mock: the verifier→counter call is the
    ///      seam the bridge exists for, and a stub would prove only that the
    ///      verifier can call something.
    UsageCounter counter;
    MembersRegistry members;
    FigaroCore core;

    bytes32 constant PROVENANCE_LEAF = keccak256("figaro-agreement-provenance");
    /// @dev The deploy's period (`script/DeployBase.s.sol` `PERIOD`), from a genesis of 0.
    uint64 constant PERIOD_END = 365 days / 2;

    bytes32 constant VKEY = bytes32(uint256(0xF16A20));
    /// @dev The verifier's own genesis root, read after construction: the
    ///      empty state's, never a value handed in.
    bytes32 GENESIS;
    uint256 constant DEPOSIT = 0.001 ether;

    address buyer = address(0xB0B);
    address seller = address(0x5E11);

    // The clause key the batches attest. The verifier reads no registry, so
    // the key is registered nowhere.
    bytes32 clauseKey = keccak256(bytes('{"clauseId":"figaro-modalities","version":1}'));
    /// @dev The process design the batches' uses are attributed to. The
    ///      setUp counter reads a registry double where every key is live.
    bytes32 designKey = keccak256("a-process-design");

    function setUp() public {
        sp1 = new MockSP1Verifier();
        registry = new KeyRegistry(DEPOSIT);
        core = new FigaroCore();
        members = new MembersRegistry(0, 0);
        vm.prank(seller);
        members.register("ipfs://seller");

        // The counter and verifier reference each other, so the verifier's
        // address is predicted and asserted — the same shape the deploy
        // scripts use, exercised here so a change to that dance breaks a test
        // rather than a deployment.
        uint64[] memory periods = new uint64[](1);
        periods[0] = PERIOD_END;
        MockProcessDesignStake stakeGate = new MockProcessDesignStake();
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        counter = new UsageCounter(address(core), address(members), address(stakeGate), predicted, 0, 0, periods[0]);
        verifier = new FigaroBatchVerifier(address(sp1), VKEY, address(counter));
        assertEq(address(verifier), predicted, "verifier address prediction");
        GENESIS = verifier.genesisRoot();
        vm.warp(PERIOD_END - 1000);
        token = new MockERC20("Mock", "MOCK");

        token.mint(buyer, 1_000 ether);
        token.mint(address(verifier), 1_000 ether); // resolution liquidity for payout legs
        vm.prank(buyer);
        token.approve(address(verifier), type(uint256).max);
    }

    // ── Hash mirrors (Rust compute_*_hash parity packing) ──────────

    function _hashAttestations(FigaroBatchVerifier.AttestationData[] memory atts) internal pure returns (bytes32) {
        return BatchHashes.attestations(atts);
    }

    function _hashUsage(FigaroBatchVerifier.BatchUsageData memory u) internal pure returns (bytes32) {
        return BatchHashes.usage(u);
    }

    function _emptyUsage() internal pure returns (FigaroBatchVerifier.BatchUsageData memory u) {
        u.uses = new IUsageCounter.BatchUse[](0);
    }

    function _hashUsageEmpty() internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(uint8(0), bytes32(0), uint64(0)));
    }

    /// @dev `n` uses of one process design in the open period, each by
    ///      `seller`, from `n` distinct batch-path processes, each use its
    ///      process's first order naming the process design.
    function _usageFor(bytes32 processDesignHash, uint256 n)
        internal
        view
        returns (FigaroBatchVerifier.BatchUsageData memory u)
    {
        u.period = counter.currentPeriod();
        u.provenanceLeaf = PROVENANCE_LEAF;
        u.uses = new IUsageCounter.BatchUse[](n);
        for (uint256 i = 0; i < n; i++) {
            u.uses[i] = IUsageCounter.BatchUse(processDesignHash, keccak256(abi.encode("batch-process", i)), seller);
        }
    }

    // ── Batch construction ──────────────────────────────────────────

    function _canonicalBatch()
        internal
        view
        returns (
            bytes memory publicValues,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        )
    {
        positions = new FigaroBatchVerifier.NetPosition[](2);
        // Buyer nets a deposit (owes 200); seller nets a payout (receives 300).
        positions[0] = FigaroBatchVerifier.NetPosition(address(token), buyer, 200 ether, 0);
        positions[1] = FigaroBatchVerifier.NetPosition(address(token), seller, 0, 300 ether);

        FigaroBatchVerifier.AttestationData[] memory atts = new FigaroBatchVerifier.AttestationData[](1);
        atts[0] = FigaroBatchVerifier.AttestationData(
            keccak256("order"), keccak256("process"), seller, clauseKey, 0, keccak256("content")
        );

        events = FigaroBatchVerifier.BatchEventData(atts);
        newRoot = keccak256("next-root");

        publicValues = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(atts),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );
    }

    // ── What the bound verifier is asked: the key, the values and the proof, once ──

    /// @dev A proof that is not empty, so a settle that hands the verifier an
    ///      empty or another proof is told apart from one that hands it this one.
    bytes constant PROOF = hex"5ca1ab1e0000000000000000000000000000000000000000000000000000000000c0ffee";

    // ── The operation stream: a batch publishes what it applied ──────────

    /// The public values a batch of `positions` and `events` commits when its
    /// operation stream is `operations`: `_canonicalBatch`'s words with the
    /// ninth the stream's hash.
    function _pvWithOperations(
        FigaroBatchVerifier.NetPosition[] memory positions,
        FigaroBatchVerifier.BatchEventData memory events,
        bytes32 newRoot,
        bytes memory operations
    ) internal view returns (bytes memory) {
        return _pvProvenAt(positions, events, newRoot, operations, uint64(block.timestamp));
    }

    /// The same public values with the supplied time `clock` in the eighth
    /// word: the time the proof program checked each commit's deadline
    /// against.
    function _pvProvenAt(
        FigaroBatchVerifier.NetPosition[] memory positions,
        FigaroBatchVerifier.BatchEventData memory events,
        bytes32 newRoot,
        bytes memory operations,
        uint64 clock
    ) internal view returns (bytes memory) {
        return abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            _hashUsageEmpty(),
            clock,
            keccak256(operations)
        );
    }

    // ── A resolve authorized by the buyer's wallet code (ERC-1271) ───────
    //
    // On FigaroCore a resolve is `msg.sender == rootBuyer`, so code the
    // buyer's wallet installed while it held its key resolves after the key
    // is lost. The batch path's second form carries bytes the buyer's code
    // validates: the guest publishes them in the stream unchecked, and the
    // verifier derives the `ResolveProcess` digest under its own domain and
    // asks the buyer's code, refusing the whole batch unless it answers
    // with the magic value.

    bytes32 constant WALLET_PROCESS = keccak256("wallet-code-process");
    uint256 constant WALLET_PAYMENT = 10 ether;

    function _walletOrder() internal view returns (CommitmentTypes.Commitment memory c) {
        c.processId = WALLET_PROCESS;
        c.buyer = buyer;
        c.seller = seller;
        c.token = address(token);
        c.payment = WALLET_PAYMENT;
        c.runningTotal = WALLET_PAYMENT;
        c.checkoutHash = keccak256("wallet-checkout");
        c.salt = 7;
        c.commitDeadline = 4_000_000_000;
    }

    /// The guest's `0x04` entry: processId, len(2), authorization, count(2), commitment.
    function _walletEntry(bytes memory authorization) internal view returns (bytes memory) {
        CommitmentTypes.Commitment memory c = _walletOrder();
        return bytes.concat(
            hex"04",
            WALLET_PROCESS,
            bytes2(uint16(authorization.length)),
            authorization,
            bytes2(uint16(1)),
            abi.encodePacked(
                c.processId,
                c.buyer,
                c.seller,
                c.token,
                c.payment,
                c.runningTotal,
                c.checkoutHash,
                c.salt,
                c.commitDeadline
            )
        );
    }

    /// The digest the buyer's code is asked about: `ResolveProcess` over the
    /// process and the listed payments, under the verifier's domain.
    function _walletDigest() internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("ResolveProcess(bytes32 processId,uint256 runningTotal)"), WALLET_PROCESS, WALLET_PAYMENT
            )
        );
        return SigningTestHelper.typedDataHash(SigningTestHelper.domainOf(address(verifier)), structHash);
    }

    /// The resolution's two payout legs: the seller its 2G + P, the buyer P.
    function _walletPositions() internal view returns (FigaroBatchVerifier.NetPosition[] memory ps) {
        ps = new FigaroBatchVerifier.NetPosition[](2);
        ps[0] = FigaroBatchVerifier.NetPosition(address(token), buyer, 0, WALLET_PAYMENT);
        ps[1] = FigaroBatchVerifier.NetPosition(address(token), seller, 0, 3 * WALLET_PAYMENT);
    }

    function _settleWalletResolve(bytes memory authorization) internal {
        _settleWalletResolveProvenAt(authorization, uint64(block.timestamp));
    }

    function _settleWalletResolveProvenAt(bytes memory authorization, uint64 clock) internal {
        FigaroBatchVerifier.NetPosition[] memory positions = _walletPositions();
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory operations = _walletEntry(authorization);
        bytes memory pv = _pvProvenAt(positions, events, keccak256("wallet-root"), operations, clock);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), operations);
    }

    // ── An attestation authorized by the party's wallet code (ERC-1271) ──
    //
    // On AttestationCoordinator an attestation is `msg.sender == target.seller`
    // (or `target.buyer`), so code the party's wallet installed while it held
    // its key attests after the key is lost. The batch path's wallet-code form
    // is the stream's `0x05` entry: the verifier derives the target's ids and
    // the `AttestSeller` / `AttestBuyer` digest from the entry, asks the role's
    // party's code, and emits the coordinator's `Attestation` on the magic
    // value. Any other answer, or no code, reverts the whole batch by name.

    bytes32 constant ATT_CLAUSE = keccak256("wallet-attested-clause");
    uint8 constant ATT_STAGE = 2;
    bytes32 constant ATT_CONTENT = keccak256("wallet-attested-content");

    /// The guest's `0x05` entry: role(1), commitment, clauseId, stage, contentRef, len(2), authorization.
    function _attestEntry(uint8 role, CommitmentTypes.Commitment memory c, bytes memory authorization)
        internal
        pure
        returns (bytes memory)
    {
        return bytes.concat(
            hex"05",
            bytes1(role),
            abi.encodePacked(
                c.processId,
                c.buyer,
                c.seller,
                c.token,
                c.payment,
                c.runningTotal,
                c.checkoutHash,
                c.salt,
                c.commitDeadline
            ),
            ATT_CLAUSE,
            bytes1(ATT_STAGE),
            ATT_CONTENT,
            bytes2(uint16(authorization.length)),
            authorization
        );
    }

    /// The target's process id: its own for an extension order, its EIP-712
    /// digest under the verifier's domain for a root order.
    function _attestProcessId(CommitmentTypes.Commitment memory c) internal view returns (bytes32) {
        if (c.processId != bytes32(0)) return c.processId;
        return
            SigningTestHelper.typedDataHash(
                SigningTestHelper.domainOf(address(verifier)), CommitmentTypes.hashStruct(c)
            );
    }

    /// The target's order hash, as FigaroCore derives it.
    function _attestOrderHash(CommitmentTypes.Commitment memory c) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(_attestProcessId(c), CommitmentTypes.hashStruct(c)));
    }

    /// The digest the role's party's code is asked about, written apart from the verifier.
    function _attestDigest(uint8 role, CommitmentTypes.Commitment memory c) internal view returns (bytes32) {
        bytes32 orderHash = _attestOrderHash(c);
        bytes32 structHash = role == 0
            ? keccak256(
                abi.encode(
                    keccak256("AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)"),
                    orderHash,
                    ATT_CLAUSE,
                    ATT_STAGE,
                    ATT_CONTENT
                )
            )
            : keccak256(
                abi.encode(
                    keccak256(
                        "AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)"
                    ),
                    _attestProcessId(c),
                    orderHash,
                    ATT_CLAUSE,
                    ATT_STAGE,
                    ATT_CONTENT
                )
            );
        return SigningTestHelper.typedDataHash(SigningTestHelper.domainOf(address(verifier)), structHash);
    }

    /// Land a batch whose stream is `operations` and which moves nothing;
    /// return the `Attestation` logs it emitted.
    function _settleAttestEntry(bytes memory operations) internal returns (Vm.Log[] memory attestations) {
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = _pvWithOperations(positions, events, keccak256("attest-root"), operations);
        vm.recordLogs();
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), operations);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == FigaroBatchVerifier.Attestation.selector) n++;
        }
        attestations = new Vm.Log[](n);
        n = 0;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == FigaroBatchVerifier.Attestation.selector) attestations[n++] = logs[i];
        }
        assertEq(verifier.stateRoot(), keccak256("attest-root"), "the batch lands");
    }

    /// Send a batch whose stream is `operations` and which moves nothing, and
    /// require that the verifier refuses it with `revertData`.
    function _refusesAttestEntry(bytes memory operations, bytes memory revertData) internal {
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = _pvWithOperations(positions, events, keccak256("attest-root"), operations);
        bytes32 before = verifier.stateRoot();
        vm.expectRevert(revertData);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), operations);
        assertEq(verifier.stateRoot(), before, "the batch does not land");
    }

    /// The verifier's refusal of a wallet-code attestation of `c` by `attester`.
    function _attestationRefused(CommitmentTypes.Commitment memory c, address attester)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeWithSelector(
            FigaroBatchVerifier.WalletCodeAttestationRefused.selector, _attestOrderHash(c), attester
        );
    }

    /// Land `operations` (one validated wallet-code attestation, no token
    /// moved) under gas limits walked down to half a full run's gas, in steps
    /// of a two-hundredth of it, from a sixteenth above it (a validation one
    /// call frame down needs 64/63 of its gas twice over): every landing
    /// carries the `Attestation`, and the walk reaches both a landing and a
    /// refusal by name.
    function _walkAttestationLimits(bytes memory operations) internal {
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = _pvWithOperations(positions, events, keccak256("attest-root"), operations);
        bytes memory callData =
            abi.encodeWithSelector(this.landAttestWith.selector, uint256(0), pv, positions, events, operations);

        uint256 snap = vm.snapshotState();
        uint256 g0 = gasleft();
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), operations);
        uint256 full = g0 - gasleft();
        vm.revertToState(snap);

        uint256 landedWith;
        uint256 refused;
        uint256 step = full / 200;
        for (uint256 g = full + full / 16; g > full / 2; g -= step) {
            snap = vm.snapshotState();
            assembly {
                mstore(add(callData, 36), g)
            }
            vm.recordLogs();
            (bool ok, bytes memory reason) = address(this).call(callData);
            if (ok) {
                Vm.Log[] memory logs = vm.getRecordedLogs();
                uint256 n;
                for (uint256 i = 0; i < logs.length; i++) {
                    if (logs[i].topics[0] == FigaroBatchVerifier.Attestation.selector) n++;
                }
                assertEq(n, 1, "a batch that lands under any limit carries the validated attestation");
                landedWith++;
            } else if (
                reason.length >= 4 && bytes4(reason) == FigaroBatchVerifier.WalletCodeAttestationRefused.selector
            ) {
                refused++;
            }
            vm.revertToState(snap);
        }
        emit log_named_uint("full run gas", full);
        emit log_named_uint("limits landing with the attestation", landedWith);
        emit log_named_uint("limits refused by name", refused);
        assertGt(landedWith, 0, "the walk starts above the gas the batch needs");
        assertGt(refused, 0, "the walk reaches the band where the validation starves");
    }

    function landAttestWith(
        uint256 g,
        bytes calldata pv,
        FigaroBatchVerifier.NetPosition[] calldata positions,
        FigaroBatchVerifier.BatchEventData calldata events,
        bytes calldata operations
    ) external {
        require(msg.sender == address(this), "probe");
        verifier.settleBatch{gas: g}(hex"", pv, positions, events, _emptyUsage(), operations);
    }

    // ── The deadline, against the landing block ──────────────────────

    /// The guest's `0x01` entry: the commitment, 252 packed bytes, and two
    /// signatures the verifier does not read (the proof recovered them).
    function _commitEntry(CommitmentTypes.Commitment memory c) internal pure returns (bytes memory) {
        return bytes.concat(
            hex"01",
            abi.encodePacked(
                c.processId,
                c.buyer,
                c.seller,
                c.token,
                c.payment,
                c.runningTotal,
                c.checkoutHash,
                c.salt,
                c.commitDeadline
            ),
            new bytes(130)
        );
    }

    /// Land a batch whose stream is one commit of `c`, proven at the supplied
    /// time `clock`: the verifier holds that time only to be no later than
    /// this block, so the deadline alone decides.
    function _landCommitProvenAt(CommitmentTypes.Commitment memory c, uint64 clock) internal {
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory operations = _commitEntry(c);
        bytes memory pv = _pvProvenAt(positions, events, keccak256("deadline-root"), operations, clock);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), operations);
    }

    // ── The RPGF usage bridge ───────────────────────────────────────

    /// @dev A batch whose public values commit `usage`. Everything else is
    ///      the canonical batch, so only the usage leg varies.
    function _batchWithUsage(FigaroBatchVerifier.BatchUsageData memory usage)
        internal
        view
        returns (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        )
    {
        (, positions, events, newRoot) = _canonicalBatch();
        pv = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            _hashUsage(usage),
            uint64(block.timestamp),
            keccak256(hex"")
        );
    }

    // The relay's per-item plan (`prover/sequencer/src/gas.rs`), restated
    // from its constants. Each is a ceiling measured by `BatchGasCeilingTest`;
    // `PLAN_GAS_PER_USE` covers the dearest use: a first order's use that
    // attributes its process to a process design new to the counter, its
    // seller and its process new too (four fresh storage slots, about 416,000
    // under EIP-8037; `BatchGasCeilingTest`).
    uint256 internal constant PLAN_FIXED_EXEC_GAS = 105_000;
    uint256 internal constant PLAN_GAS_PER_POSITION = 120_000;
    uint256 internal constant PLAN_GAS_PER_ATTESTATION = 6_000;
    uint256 internal constant PLAN_GAS_PER_USE = 700_000;

    /// The part of the relay's plan (`gas::settle_gas_estimate`) spent inside
    /// the `settleBatch` call this test measures. The plan's other terms only
    /// add to it: the calldata and the transaction's base cost are charged
    /// outside the call, the proof's verification (`SETTLE_PROOF_VERIFY_GAS`)
    /// is the mock's here, and this batch carries an empty operation stream.
    function _relayPlanInsideTheCall(
        FigaroBatchVerifier.NetPosition[] memory positions,
        FigaroBatchVerifier.BatchEventData memory events,
        uint256 uses
    ) internal pure returns (uint256) {
        return PLAN_FIXED_EXEC_GAS + positions.length * PLAN_GAS_PER_POSITION + events.attestations.length
            * PLAN_GAS_PER_ATTESTATION + uses * PLAN_GAS_PER_USE;
    }

    /// The probe's working set, in memory so the loop keeps few locals on the
    /// stack (the default profile compiles without via-IR).
    struct Probe {
        bytes callData;
        bytes32 newRoot;
        uint256 sellerBefore;
        uint256 uses;
        uint256 full; // gas a full run takes
        uint256 counted; // least gas at which the batch landed with its uses counted
        uint256 skippedHi; // most gas at which it landed with the accrual skipped
        uint256 skippedLo; // least gas at which it landed with the accrual skipped
        uint256 revertedHi; // most gas at which the whole call reverted
        uint256 landedLo; // least gas at which it landed at all
        uint256 plan; // the relay's plan for the batch, inside the call (`_relayPlanInsideTheCall`)
    }

    function _gasStarvationProbe(uint256 uses) internal returns (Probe memory pr) {
        pr.uses = uses;
        {
            FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, uses);
            (
                bytes memory pv,
                FigaroBatchVerifier.NetPosition[] memory positions,
                FigaroBatchVerifier.BatchEventData memory events,
                bytes32 newRoot
            ) = _batchWithUsage(usage);
            pr.newRoot = newRoot;
            pr.plan = _relayPlanInsideTheCall(positions, events, uses);
            pr.sellerBefore = token.balanceOf(seller);
            uint256 snap = vm.snapshotState();
            uint256 g0 = gasleft();
            verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
            pr.full = g0 - gasleft();
            vm.revertToState(snap);
            pr.callData = abi.encodeWithSelector(this.landWith.selector, uint256(0), pv, positions, events, usage);
        }

        // Steps of a two-hundredth of a full run, from a full run down to half of
        // it: the band, where it exists, sits above the gas at which the accrual
        // alone can finish. The walk goes on below half until it has passed the
        // gas at which the call reverts whole by ten steps, since that gas is
        // sixty-four times the tail and the tail's share of a run is the build's:
        // the coverage build (no optimizer, instrumented) puts it below half at
        // sixty-four uses, and the walk must still see the band end above it.
        uint256 step = pr.full / 200 == 0 ? 1 : pr.full / 200;
        for (uint256 g = pr.full + step; g > step; g -= step) {
            if (g <= pr.full / 2 && pr.revertedHi != 0 && g + 10 * step < pr.revertedHi) break;
            _probeOnce(pr, g);
        }
        emit log_named_uint("uses in the batch", pr.uses);
        emit log_named_uint("full run gas", pr.full);
        emit log_named_uint("least gas landing with the use counted", pr.counted);
        emit log_named_uint("most gas landing with the accrual skipped", pr.skippedHi);
        emit log_named_uint("least gas landing with the accrual skipped", pr.skippedLo);
        emit log_named_uint("most gas at which the whole call reverted", pr.revertedHi);
        emit log_named_uint("least gas landing at all", pr.landedLo);
        emit log_named_uint("the relay's plan inside the call", pr.plan);
        assertTrue(pr.revertedHi != 0, "the walk reached the gas at which the call reverts whole");
        assertEq(pr.skippedHi, 0, "no limit lands the batch with the accrual starved");
        assertTrue(pr.counted != 0, "the walk started at a limit that lands the batch with its uses counted");
        assertEq(pr.landedLo, pr.counted, "every landing counts its uses");
        assertGe(pr.plan, pr.landedLo, "the relay's plan covers the lowest gas that lands the batch");
    }

    /// One probe at gas limit `g`: the batch lands whole, lands with the accrual
    /// skipped, or the call reverts; the chain is rolled back after each.
    function _probeOnce(Probe memory pr, uint256 g) internal {
        uint256 snap = vm.snapshotState();
        // The gas limit is the selector's first word; the rest of the call is fixed.
        bytes memory callData = pr.callData;
        assembly {
            mstore(add(callData, 36), g)
        }
        vm.recordLogs();
        (bool ok,) = address(this).call(callData);
        if (ok) {
            pr.landedLo = g;
            assertEq(verifier.stateRoot(), pr.newRoot, "a landed batch advances the root");
            assertEq(token.balanceOf(seller) - pr.sellerBefore, 300 ether, "a landed batch pays the seller");
            uint256 c = counter.tallyOf(designKey, 0);
            if (_sawAccrualSkipped(vm.getRecordedLogs())) {
                assertEq(c, 0, "a skipped accrual counts nothing");
                if (pr.skippedHi == 0) pr.skippedHi = g;
                pr.skippedLo = g;
            } else {
                assertEq(c, uint64(pr.uses), "a landed, unskipped batch counts its uses");
                pr.counted = g;
            }
        } else if (pr.revertedHi == 0) {
            pr.revertedHi = g;
        }
        vm.revertToState(snap);
    }

    function landWith(
        uint256 g,
        bytes calldata pv,
        FigaroBatchVerifier.NetPosition[] calldata positions,
        FigaroBatchVerifier.BatchEventData calldata events,
        FigaroBatchVerifier.BatchUsageData calldata usage
    ) external {
        require(msg.sender == address(this), "probe");
        verifier.settleBatch{gas: g}(hex"", pv, positions, events, usage, hex"");
    }

    function _sawAccrualSkipped(Vm.Log[] memory logs) internal pure returns (bool) {
        bytes32 topic = FigaroBatchVerifier.BatchAccrualSkipped.selector;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic) return true;
        }
        return false;
    }

    /// The gas a full run of `call` on the verifier takes; the chain is rolled back.
    function _fullRunGas(bytes memory call) internal returns (uint256 full) {
        uint256 snap = vm.snapshotState();
        uint256 g0 = gasleft();
        (bool ok,) = address(verifier).call(call);
        full = g0 - gasleft();
        assertTrue(ok, "a full run lands");
        vm.revertToState(snap);
    }

    /// A third party's copy of `call`, sent at `limit`: it reverts by name.
    function _sendCopyStarved(bytes memory call, uint256 limit) internal {
        vm.prank(address(0xC0B1E5));
        (bool ok, bytes memory reason) = address(verifier).call{gas: limit}(call);
        assertFalse(ok, "the starved copy does not land");
        assertEq(bytes4(reason), bytes4(keccak256("AccrualStarvedOfGas()")), "refused by name");
    }

    /// A batch that moves no state — claims only — keeps the root where it
    /// is, so its proof names the current root as both prev and new.
    function _stateNeutralBatch(FigaroBatchVerifier.BatchUsageData memory usage)
        internal
        view
        returns (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events
        )
    {
        positions = new FigaroBatchVerifier.NetPosition[](0);
        events = FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes32 root = verifier.stateRoot();
        pv = abi.encode(
            root,
            root,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            _hashUsage(usage),
            uint64(block.timestamp),
            keccak256(hex"")
        );
    }

    /// @dev Replaces the `counter` and `verifier` fields with a pair over the
    ///      live process registry `processDesigns`, wired as setUp wires its pair,
    ///      funds the new verifier's payout legs, and deploys a minter and
    ///      florin over that counter for one scheduled period.
    function _rewireOnRealRegistries(KeyRegistry processDesigns)
        internal
        returns (RpgfMinter minter, FlorinToken florin)
    {
        uint64[] memory periods = new uint64[](1);
        periods[0] = PERIOD_END;
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        counter =
            new UsageCounter(address(core), address(members), address(processDesigns), predicted, 0, 0, periods[0]);
        verifier = new FigaroBatchVerifier(address(sp1), VKEY, address(counter));
        assertEq(address(verifier), predicted, "verifier address prediction");
        token.mint(address(verifier), 1_000 ether);
        vm.prank(buyer);
        token.approve(address(verifier), type(uint256).max);

        florin = new FlorinToken();
        minter = _minterOver(florin, processDesigns);
        florin.registerMinter(address(minter), minter.reserve());
    }

    /// @dev Resolves the canonical batch carrying `usage` through `settleBatch`.
    function _settleWithUsage(FigaroBatchVerifier.BatchUsageData memory usage) internal {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _batchWithUsage(usage);
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
    }

    /// @dev The same public values proved from `prevRoot`, to a root of their own.
    function _rebaseOn(bytes memory pv, bytes32 prevRoot) internal pure returns (bytes memory out) {
        (
            ,,
            uint64 chainId,
            address verifyingContract,
            bytes32 tokenOps,
            bytes32 att,
            bytes32 usage,
            uint64 clock,
            bytes32 ops
        ) = abi.decode(pv, (bytes32, bytes32, uint64, address, bytes32, bytes32, bytes32, uint64, bytes32));
        out = abi.encode(
            prevRoot,
            keccak256(abi.encode("rebased", prevRoot)),
            chainId,
            verifyingContract,
            tokenOps,
            att,
            usage,
            clock,
            ops
        );
    }

    /// @dev Replaces the `counter` and `verifier` fields with a later pair over
    ///      the same registries, wired as the first was, and deploys a minter
    ///      over the later counter, which the florin refuses to register.
    function _laterPairAndMinter(KeyRegistry processDesigns, FlorinToken florin)
        internal
        returns (RpgfMinter laterMinter)
    {
        uint64[] memory periods = new uint64[](1);
        periods[0] = PERIOD_END;
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        counter =
            new UsageCounter(address(core), address(members), address(processDesigns), predicted, 0, 0, periods[0]);
        verifier = new FigaroBatchVerifier(address(sp1), VKEY, address(counter));
        assertEq(address(verifier), predicted, "verifier address prediction");
        token.mint(address(verifier), 1_000 ether);
        vm.prank(buyer);
        token.approve(address(verifier), type(uint256).max);

        laterMinter = _minterOver(florin, processDesigns);
        uint256 cap = laterMinter.reserve();
        vm.expectRevert(FlorinToken.DeployerMintRenounced.selector);
        florin.registerMinter(address(laterMinter), cap);
    }

    /// @dev A minter over `counter` with the designers' reserve of 600M,
    ///      released a thirty-second at a time.
    function _minterOver(FlorinToken florin, KeyRegistry processDesigns) internal returns (RpgfMinter) {
        return new RpgfMinter(
            address(florin), address(counter), address(members), address(processDesigns), 600_000_000 ether, 32
        );
    }

    // ── Differential fuzz: the assembly packers against the mirrors ──

    /// @dev A full-width pseudo-random word from the fuzzer's seed, so every
    ///      packed field — including the high bits a misplaced `mstore` offset
    ///      would clip or overlap — is exercised at arbitrary array lengths.
    function _word(bytes32 seed, string memory tag, uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode(seed, tag, i));
    }

    function _fuzzPositions(bytes32 seed, FigaroBatchVerifier.NetPosition memory p0, uint256 n)
        internal
        pure
        returns (FigaroBatchVerifier.NetPosition[] memory ps)
    {
        ps = new FigaroBatchVerifier.NetPosition[](n);
        for (uint256 i = 0; i < n; i++) {
            ps[i] = i == 0
                ? p0
                : FigaroBatchVerifier.NetPosition(
                    address(uint160(uint256(_word(seed, "token", i)))),
                    address(uint160(uint256(_word(seed, "user", i)))),
                    uint256(_word(seed, "deposit", i)),
                    uint256(_word(seed, "payout", i))
                );
        }
    }

    function _fuzzAttestations(bytes32 seed, FigaroBatchVerifier.AttestationData memory a0, uint256 n)
        internal
        pure
        returns (FigaroBatchVerifier.AttestationData[] memory atts)
    {
        atts = new FigaroBatchVerifier.AttestationData[](n);
        for (uint256 i = 0; i < n; i++) {
            atts[i] = i == 0
                ? a0
                : FigaroBatchVerifier.AttestationData(
                    _word(seed, "orderHash", i),
                    _word(seed, "processId", i),
                    address(uint160(uint256(_word(seed, "attester", i)))),
                    _word(seed, "clauseId", i),
                    uint8(uint256(_word(seed, "stage", i))),
                    _word(seed, "contentRef", i)
                );
        }
    }

    function _fuzzUsage(bytes32 seed, IUsageCounter.BatchUse memory use0, uint8 period, uint256 nUses)
        internal
        pure
        returns (FigaroBatchVerifier.BatchUsageData memory u)
    {
        u.period = period;
        u.provenanceLeaf = _word(seed, "provenance", 0);
        u.uses = new IUsageCounter.BatchUse[](nUses);
        for (uint256 i = 0; i < nUses; i++) {
            u.uses[i] = i == 0
                ? use0
                : IUsageCounter.BatchUse(
                    _word(seed, "use", i),
                    _word(seed, "processId", i),
                    address(uint160(uint256(_word(seed, "seller", i))))
                );
        }
    }

    /// The sentinel both locks below end on. `settleBatch` compares each of
    /// its four calldata hashes to its public value in order (positions,
    /// attestations, usage, operations), reverting with that hash's own
    /// `*HashMismatch` on the first disagreement, and only then, in step 4,
    /// walks the operation stream (`_walkOperations`), before any token moves.
    /// A stream of one byte carrying no known tag hashes to whatever the
    /// public value says when the public value is its keccak256, and the walk
    /// refuses it at its first byte with `MalformedOperationStream`. That
    /// revert is reachable only past all four hash checks, so reaching it
    /// proves every one of them passed on the input; nothing before step 4
    /// raises it.
    bytes internal constant SENTINEL_STREAM = hex"ff";

    /// THE DIFFERENTIAL LOCK ON THE THREE PACKERS. The contract's
    /// `_hashPositions`, `_hashAttestations` and `_hashUsage` are internal and
    /// hand-rolled in assembly; the mirrors above are `abi.encodePacked`. The
    /// one public route to the three is `settleBatch`. So: hand it random
    /// inputs with the MIRROR hashes as the public values and the sentinel
    /// stream, and require exactly the sentinel's `MalformedOperationStream`.
    /// Reaching it proves every assembly hash equaled its mirror on this
    /// input; a packing slip in any of the three surfaces instead as the
    /// corresponding `*HashMismatch`.
    ///
    /// Slot 0 of every array carries the fuzzer's own values (its edge cases —
    /// zero, all-ones — land there); derived full-width words fill the rest, at
    /// lengths 0..3.
    /// @dev One struct so the fuzzer's inputs cost one stack slot on the
    ///      default (non-IR) profile the pre-commit build uses.
    struct PackerFuzz {
        bytes32 seed;
        FigaroBatchVerifier.NetPosition p0;
        FigaroBatchVerifier.AttestationData a0;
        IUsageCounter.BatchUse use0;
        uint8 period;
        uint8 lengths;
    }

    function _packerPv(
        FigaroBatchVerifier.NetPosition[] memory positions,
        FigaroBatchVerifier.BatchEventData memory events,
        FigaroBatchVerifier.BatchUsageData memory usage
    ) internal view returns (bytes memory) {
        return abi.encode(
            GENESIS,
            keccak256("next-root"),
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            _hashUsage(usage),
            uint64(block.timestamp),
            keccak256(SENTINEL_STREAM)
        );
    }

    /// True when the slot's first previous value equals its last new value
    /// across the recorded call — written, but no effect survives it.
    function _returnsToRest(VmSafe.AccountAccess[] memory accesses, address account, bytes32 slot)
        internal
        pure
        returns (bool)
    {
        bytes32 first;
        bytes32 last;
        bool seen;
        for (uint256 i = 0; i < accesses.length; i++) {
            for (uint256 j = 0; j < accesses[i].storageAccesses.length; j++) {
                VmSafe.StorageAccess memory w = accesses[i].storageAccesses[j];
                if (w.account != account || w.slot != slot || !w.isWrite || w.reverted) continue;
                if (!seen) {
                    first = w.previousValue;
                    seen = true;
                }
                last = w.newValue;
            }
        }
        return seen && first == last;
    }
}

contract FigaroBatchVerifierTest is FigaroBatchVerifierFixture {
    // ── Happy path ──────────────────────────────────────────────────

    function test_settleBatch_advancesRoot_reconciles_and_emits() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _canonicalBatch();

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);

        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.Attestation(
            keccak256("order"), keccak256("process"), seller, clauseKey, 0, keccak256("content")
        );
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");

        assertEq(verifier.stateRoot(), newRoot, "root advances");
        assertEq(verifier.batchCount(), 1);
        // Value legs from the chain: buyer pulled 200, seller pushed 300.
        assertEq(buyerBefore - token.balanceOf(buyer), 200 ether, "buyer net deposit");
        assertEq(token.balanceOf(seller) - sellerBefore, 300 ether, "seller net payout");
    }

    /// `settleBatch` reads no caller. A fresh address that holds no token, has
    /// granted no allowance and is no party of any operation in the batch lands
    /// the canonical batch: the root, every party's net movement and every event
    /// are the same as when this suite's usual sender lands it, and the caller
    /// receives nothing and pays nothing but gas.
    function test_settleBatch_aStrangerWithNoRoleLandsTheBatchAsTheUsualSenderDoes() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _canonicalBatch();
        address stranger = makeAddr("stranger-with-no-role");
        assertTrue(stranger != address(this) && stranger != buyer && stranger != seller, "no usual sender, no party");
        assertEq(token.balanceOf(stranger), 0, "the stranger holds no token");
        assertEq(token.allowance(stranger, address(verifier)), 0, "the stranger granted no allowance");

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 verifierBefore = token.balanceOf(address(verifier));

        // The same batch from the usual sender, for the reference.
        uint256 snap = vm.snapshotState();
        vm.recordLogs();
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
        Vm.Log[] memory usual = vm.getRecordedLogs();
        uint256 buyerUsual = token.balanceOf(buyer);
        uint256 sellerUsual = token.balanceOf(seller);
        uint256 verifierUsual = token.balanceOf(address(verifier));
        assertEq(verifier.stateRoot(), newRoot, "the usual sender lands it");
        vm.revertToState(snap);
        assertEq(verifier.stateRoot(), GENESIS, "back before the batch");

        vm.recordLogs();
        vm.prank(stranger);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
        Vm.Log[] memory fromStranger = vm.getRecordedLogs();

        assertEq(verifier.stateRoot(), newRoot, "the root moves to the proven root");
        assertEq(verifier.batchCount(), 1, "one batch landed");
        assertEq(buyerBefore - token.balanceOf(buyer), 200 ether, "the buyer's net deposit");
        assertEq(token.balanceOf(seller) - sellerBefore, 300 ether, "the seller's net payout");
        assertEq(token.balanceOf(buyer), buyerUsual, "the buyer moves as from the usual sender");
        assertEq(token.balanceOf(seller), sellerUsual, "the seller moves as from the usual sender");
        assertEq(token.balanceOf(address(verifier)), verifierUsual, "the verifier moves as from the usual sender");
        assertEq(verifierBefore - verifierUsual, 100 ether, "the verifier pays the net difference");
        assertEq(token.balanceOf(stranger), 0, "the stranger receives nothing");

        // Every event, its emitter, topics and data, as from the usual sender;
        // the Attestation, BatchOperations and BatchSettled among them.
        assertEq(fromStranger.length, usual.length, "the same number of events");
        bool sawAttestation;
        bool sawSettled;
        for (uint256 i = 0; i < usual.length; i++) {
            assertEq(fromStranger[i].emitter, usual[i].emitter, "the same emitter");
            assertEq(fromStranger[i].topics.length, usual[i].topics.length, "the same topic count");
            for (uint256 t = 0; t < usual[i].topics.length; t++) {
                assertEq(fromStranger[i].topics[t], usual[i].topics[t], "the same topic");
            }
            assertEq(fromStranger[i].data, usual[i].data, "the same data");
            if (usual[i].topics[0] == FigaroBatchVerifier.Attestation.selector) sawAttestation = true;
            if (usual[i].topics[0] == FigaroBatchVerifier.BatchSettled.selector) sawSettled = true;
        }
        assertTrue(sawAttestation, "the batch's attestation is emitted");
        assertTrue(sawSettled, "BatchSettled is emitted");
    }

    function test_settleBatch_rejectsABlockTimestampOutOfRange() public {
        (
            ,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _canonicalBatch();

        // A future clock: the guest could otherwise claim any time, and the
        // deadline gate it runs against that clock would be a fiction.
        uint64 future = uint64(block.timestamp + 1);
        bytes memory pvFuture = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            _hashUsageEmpty(),
            future,
            keccak256(hex"")
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                FigaroBatchVerifier.BatchTimestampOutOfRange.selector, future, uint64(block.timestamp)
            )
        );
        verifier.settleBatch(hex"", pvFuture, positions, events, _emptyUsage(), hex"");
    }

    // ── The open world: a clause key no one registered ──────────────

    /// A clause nobody has seen is attested through a batch with no change to
    /// the verifier and no registration anywhere: the key is in no registry,
    /// the batch settles, and the `Attestation` is re-emitted with that key.
    /// The list of keys is wired to the counter here and the batch carries a
    /// use, so a registry reader does run: the counter reads the process
    /// design's standing, and only that. The verifier itself never calls the
    /// list of keys, nothing writes it, and the clause key stays unlisted.
    function test_permissionless_anUnregisteredClauseKeyIsAttestedThroughABatch() public {
        bytes32 novelKey = keccak256(bytes('{"clauseId":"acme-cold-brew-terms","version":1}'));
        (, uint64 registeredAt,,) = registry.bindings(keccak256("figaro:clause"), novelKey);
        assertEq(registeredAt, 0, "no registry holds the key");
        address designer = address(0xDE519);
        vm.deal(designer, DEPOSIT);
        vm.prank(designer);
        registry.register{value: DEPOSIT}(PROCESS_DESIGN_KIND, designKey, "ipfs://design");
        _rewireOnRealRegistries(registry);

        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 1);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _batchWithUsage(usage);
        events.attestations[0].clauseId = novelKey;
        pv = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            _hashUsage(usage),
            uint64(block.timestamp),
            keccak256(hex"")
        );

        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.Attestation(
            keccak256("order"), keccak256("process"), seller, novelKey, 0, keccak256("content")
        );
        vm.startStateDiffRecording();
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
        VmSafe.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();
        uint256 reads;
        for (uint256 i = 0; i < accesses.length; i++) {
            if (accesses[i].account != address(registry)) continue;
            reads++;
            assertEq(accesses[i].accessor, address(counter), "only the counter calls the list of keys");
            for (uint256 j = 0; j < accesses[i].storageAccesses.length; j++) {
                VmSafe.StorageAccess memory sa = accesses[i].storageAccesses[j];
                if (sa.account == address(registry)) assertFalse(sa.isWrite, "nothing writes the list of keys");
            }
        }
        assertGt(reads, 0, "the counter did read the process design's standing");
        assertEq(counter.tallyOf(designKey, usage.period), 1, "and counted the use");
        (, registeredAt,,) = registry.bindings(keccak256("figaro:clause"), novelKey);
        assertEq(registeredAt, 0, "the clause key is still unlisted");
        assertEq(verifier.stateRoot(), newRoot);
    }

    // ── Continuity + hash-integrity reverts ─────────────────────────

    function test_settleBatch_revertsOnStaleRoot() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _canonicalBatch();
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");

        // Replaying the same batch: prevRoot no longer matches.
        vm.expectRevert(
            abi.encodeWithSelector(FigaroBatchVerifier.StateRootMismatch.selector, verifier.stateRoot(), GENESIS)
        );
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
    }

    function test_settleBatch_revertsOnChainIdMismatch() public {
        (
            ,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _canonicalBatch();
        bytes memory pv = abi.encode(
            GENESIS,
            newRoot,
            uint64(999),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );
        vm.expectRevert(
            abi.encodeWithSelector(FigaroBatchVerifier.ChainIdMismatch.selector, uint64(block.chainid), uint64(999))
        );
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
    }

    function test_settleBatch_revertsOnTamperedPositions() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _canonicalBatch();
        positions[1].payout = 999 ether; // calldata no longer matches the proven hash
        vm.expectRevert(FigaroBatchVerifier.PositionHashMismatch.selector);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
    }

    function test_settleBatch_revertsOnTamperedAttestations() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _canonicalBatch();
        events.attestations[0].contentRef = keccak256("forged");
        vm.expectRevert(FigaroBatchVerifier.AttestationHashMismatch.selector);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
    }

    // ── Construction guards ─────────────────────────────────────────

    function test_constructor_guards() public {
        vm.expectRevert(FigaroBatchVerifier.ZeroVerifier.selector);
        new FigaroBatchVerifier(address(0), VKEY, address(counter));

        vm.expectRevert(FigaroBatchVerifier.VerifierNotContract.selector);
        new FigaroBatchVerifier(address(0xDEAD), VKEY, address(counter));

        vm.expectRevert(FigaroBatchVerifier.ZeroUsageCounter.selector);
        new FigaroBatchVerifier(address(sp1), VKEY, address(0));

        // A counter address with no code answers nothing to `batchVerifier()`:
        // the deploy reverts. The revert carries no data: the contract's
        // `batchVerifier()` call returns nothing to decode, and Solidity's
        // decoder reverts with empty data, so no named error exists to expect.
        // The empty reason is asserted, so a named revert (another guard
        // firing first) fails this line.
        try new FigaroBatchVerifier(address(sp1), VKEY, address(0xC0FFEE)) returns (FigaroBatchVerifier) {
            fail("a counter with no code must not be bound");
        } catch (bytes memory reason) {
            assertEq(reason.length, 0, "the revert carries no data");
        }
    }

    function test_constructor_setsImmutablesAndGenesis() public view {
        assertEq(address(verifier.verifier()), address(sp1));
        assertEq(verifier.programVKey(), VKEY);
        assertEq(verifier.stateRoot(), verifier.genesisRoot(), "the root starts at the empty state's");
        assertEq(verifier.verifierHash(), keccak256("MockSP1Verifier"), "the bound verifier's circuit is named");
        assertEq(verifier.batchCount(), 0);
    }

    // ── Empty batch: keccak("") channels + BatchSettled emission ────

    function test_settleBatch_emptyBatch_emitsBatchSettled() public {
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes32 newRoot = keccak256("empty-batch-root");
        // Empty arrays must hash to keccak256("") on both channels.
        bytes memory pv = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            keccak256(""),
            keccak256(""),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );

        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.BatchSettled(1, GENESIS, newRoot, 0);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");

        assertEq(verifier.stateRoot(), newRoot, "root advances on empty batch");
        assertEq(verifier.batchCount(), 1);
    }

    // ── Net-zero position: deposit == payout moves nothing ──────────

    function test_settleBatch_netZeroPosition_movesNoTokens() public {
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](1);
        positions[0] = FigaroBatchVerifier.NetPosition(address(token), buyer, 700 ether, 700 ether);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = abi.encode(
            GENESIS,
            keccak256("net-zero-root"),
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            keccak256(""),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 contractBefore = token.balanceOf(address(verifier));
        vm.recordLogs();
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
        assertEq(token.balanceOf(buyer), buyerBefore, "deposit == payout must move nothing");
        assertEq(token.balanceOf(address(verifier)), contractBefore, "contract balance untouched");
        // Nothing at all crosses the token — not even a zero-value transfer (a mutant that
        // takes the payout branch on an even position emits one).
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(logs[i].emitter != address(token), "even position must not touch the token");
        }
    }

    // ── The proof check is load-bearing: a rejected proof settles nothing ──

    function test_settleBatch_revertsWhenProofRejected() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _canonicalBatch();
        uint256 buyerBefore = token.balanceOf(buyer);

        sp1.setRejectProofs(true);
        vm.expectRevert(MockSP1Verifier.InvalidProof.selector);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");

        assertEq(verifier.stateRoot(), GENESIS, "root must not advance on a rejected proof");
        assertEq(verifier.batchCount(), 0, "no batch counted");
        assertEq(token.balanceOf(buyer), buyerBefore, "no value leg on a rejected proof");
    }

    /// Every settle asks the bound verifier exactly once, with the key the
    /// verifier was constructed with, the public values it was handed byte for
    /// byte, and the proof bytes it was handed byte for byte. The mock accepts
    /// any arguments, so only the recorded call can show what the contract asks.
    function test_settleBatch_asksTheBoundVerifierOnceWithTheKeyTheValuesAndTheProof() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _canonicalBatch();

        vm.expectCall(address(sp1), abi.encodeCall(ISP1Verifier.verifyProof, (VKEY, pv, PROOF)), 1);
        verifier.settleBatch(PROOF, pv, positions, events, _emptyUsage(), hex"");
        assertEq(verifier.stateRoot(), newRoot, "the asked batch lands");
    }

    /// The same of a second batch on the advanced root: each settle asks once,
    /// with that batch's own values and proof, never the first batch's.
    function test_settleBatch_asksTheVerifierOncePerBatchWithThatBatchsValues() public {
        (
            bytes memory pv1,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 root1
        ) = _canonicalBatch();
        verifier.settleBatch(PROOF, pv1, positions, events, _emptyUsage(), hex"");

        FigaroBatchVerifier.NetPosition[] memory none = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory noEvents =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv2 = abi.encode(
            root1,
            keccak256("second-root"),
            uint64(block.chainid),
            address(verifier),
            keccak256(""),
            keccak256(""),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );
        bytes memory proof2 = bytes.concat(PROOF, hex"02");
        vm.expectCall(address(sp1), abi.encodeCall(ISP1Verifier.verifyProof, (VKEY, pv2, proof2)), 1);
        vm.expectCall(address(sp1), abi.encodeCall(ISP1Verifier.verifyProof, (VKEY, pv1, PROOF)), 0);
        verifier.settleBatch(proof2, pv2, none, noEvents, _emptyUsage(), hex"");
        assertEq(verifier.batchCount(), 2, "both batches land");
    }

    /// A batch whose verifier call reverts lands nothing: the call was made
    /// with the batch's own arguments, and its revert undoes the settle whole.
    function test_settleBatch_aVerifierRevertOnTheAskedArgumentsLandsNothing() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _canonicalBatch();
        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 verifierBefore = token.balanceOf(address(verifier));

        sp1.setRejectProofs(true);
        vm.expectCall(address(sp1), abi.encodeCall(ISP1Verifier.verifyProof, (VKEY, pv, PROOF)), 1);
        vm.recordLogs();
        vm.expectRevert(MockSP1Verifier.InvalidProof.selector);
        verifier.settleBatch(PROOF, pv, positions, events, _emptyUsage(), hex"");

        assertEq(vm.getRecordedLogs().length, 0, "no event is left by a refused batch");
        assertEq(verifier.stateRoot(), GENESIS, "root must not advance");
        assertEq(verifier.batchCount(), 0, "no batch counted");
        assertEq(token.balanceOf(buyer), buyerBefore, "no deposit pulled");
        assertEq(token.balanceOf(seller), sellerBefore, "no payout pushed");
        assertEq(token.balanceOf(address(verifier)), verifierBefore, "the verifier's balance is untouched");
    }

    // ── The public values are nine words, no more and no fewer ─────

    function test_settleBatch_revertsOnPublicValuesOfAnotherLength() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _canonicalBatch();
        assertEq(pv.length, verifier.PUBLIC_VALUES_LENGTH(), "the canonical batch carries nine words");
        assertEq(pv.length, 288, "nine words are 288 bytes");
        uint256 buyerBefore = token.balanceOf(buyer);

        // Eight words — the stream cut short by one.
        bytes memory eight = new bytes(256);
        for (uint256 i = 0; i < 256; i++) {
            eight[i] = pv[i];
        }
        // Ten words — 320 bytes, the length the public values had while they
        // carried a word since removed.
        bytes memory ten = bytes.concat(pv, bytes32(uint256(1)));
        bytes memory oneShort = new bytes(287);
        bytes memory oneOver = bytes.concat(pv, bytes1(0));
        bytes[5] memory wrong = [eight, ten, oneShort, oneOver, bytes("")];

        for (uint256 i = 0; i < wrong.length; i++) {
            vm.expectRevert(
                abi.encodeWithSelector(
                    FigaroBatchVerifier.PublicValuesLengthMismatch.selector, uint256(288), wrong[i].length
                )
            );
            verifier.settleBatch(hex"", wrong[i], positions, events, _emptyUsage(), hex"");
        }

        assertEq(verifier.stateRoot(), GENESIS, "root must not advance");
        assertEq(verifier.batchCount(), 0, "no batch counted");
        assertEq(token.balanceOf(buyer), buyerBefore, "no value leg");
    }

    function test_settleBatch_refusesALengthBeforeItAsksTheVerifier() public {
        // The length is the contract's own check: a verifier that would
        // reject the proof is never reached. Ten words, 320 bytes, are one
        // word too many.
        (, FigaroBatchVerifier.NetPosition[] memory positions, FigaroBatchVerifier.BatchEventData memory events,) =
            _canonicalBatch();
        sp1.setRejectProofs(true);
        vm.expectRevert(
            abi.encodeWithSelector(FigaroBatchVerifier.PublicValuesLengthMismatch.selector, uint256(288), uint256(320))
        );
        verifier.settleBatch(hex"", new bytes(320), positions, events, _emptyUsage(), hex"");
    }

    /// A batch of one resolve lands however long ago it was proven: a resolve
    /// reads no time, so a buyer whose proof took hours, or days, still
    /// closes its process. Two hours and the zero time, each from the same
    /// starting state.
    function test_settleBatch_aResolveLandsHoweverOldItsSuppliedTime() public {
        bytes memory authorization = bytes("guardian-approval");
        vm.etch(buyer, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(buyer).approve(_walletDigest(), authorization);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 start = vm.snapshotState();

        _settleWalletResolveProvenAt(authorization, uint64(block.timestamp - 2 hours));
        assertEq(verifier.stateRoot(), keccak256("wallet-root"), "proven two hours ago, the resolve lands");
        assertEq(token.balanceOf(seller) - sellerBefore, 3 * WALLET_PAYMENT, "the seller is paid 2G + P");

        vm.revertToState(start);
        _settleWalletResolveProvenAt(authorization, 0);
        assertEq(verifier.stateRoot(), keccak256("wallet-root"), "proven at the zero time, the resolve lands");
        assertEq(token.balanceOf(seller) - sellerBefore, 3 * WALLET_PAYMENT, "the seller is paid 2G + P");
    }

    function test_settleBatch_walletCodeResolve_paysOutWhenTheBuyersCodeValidates() public {
        bytes memory authorization = bytes("guardian-approval");
        vm.etch(buyer, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(buyer).approve(_walletDigest(), authorization);
        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);

        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.ProcessResolved(WALLET_PROCESS, buyer, 1);
        _settleWalletResolve(authorization);

        assertEq(token.balanceOf(seller) - sellerBefore, 3 * WALLET_PAYMENT, "the seller is paid 2G + P");
        assertEq(token.balanceOf(buyer) - buyerBefore, WALLET_PAYMENT, "the buyer's bond less the payment");
        assertEq(verifier.stateRoot(), keccak256("wallet-root"), "the root advances");
    }

    function test_settleBatch_walletCodeResolve_revertsTheBatchWhenTheCodeRefuses() public {
        vm.etch(buyer, type(MockERC1271Wallet).runtimeCode);
        // The code validates other bytes for the digest, not these.
        MockERC1271Wallet(buyer).approve(_walletDigest(), bytes("guardian-approval"));
        uint256 sellerBefore = token.balanceOf(seller);
        vm.expectRevert(
            abi.encodeWithSelector(FigaroBatchVerifier.WalletCodeAuthorizationRefused.selector, WALLET_PROCESS, buyer)
        );
        _settleWalletResolve(bytes("a stranger's bytes"));
        assertEq(token.balanceOf(seller), sellerBefore, "nothing moved");
        assertEq(verifier.stateRoot(), GENESIS, "root must not advance");
    }

    function test_settleBatch_walletCodeResolve_refusesABuyerWithNoCode() public {
        assertEq(buyer.code.length, 0);
        vm.expectRevert(abi.encodeWithSelector(FigaroBatchVerifier.BuyerHasNoCode.selector, WALLET_PROCESS, buyer));
        _settleWalletResolve(bytes("guardian-approval"));
        assertEq(verifier.stateRoot(), GENESIS, "root must not advance");
    }

    /// The buyer's code is asked before the batch moves a token: a wallet
    /// whose answer depends on its own balance (yes before the payout, no
    /// after) is asked about the pre-batch state the relay checked, and the
    /// batch resolves. Asked after the transfers, the same wallet refuses.
    function test_settleBatch_walletCodeResolve_isAskedBeforeTheTokenTransfers() public {
        bytes memory authorization = bytes("guardian-approval");
        vm.etch(buyer, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(buyer).approve(_walletDigest(), authorization);
        // Yes while the buyer holds what it holds now; no once its payout lands.
        MockERC1271Wallet(buyer).setBalanceCeiling(address(token), token.balanceOf(buyer));
        _settleWalletResolve(authorization);
        assertEq(verifier.stateRoot(), keccak256("wallet-root"), "the pre-payout answer resolves the batch");
    }

    /// Code that answers by reverting refuses as code that answers no.
    function test_settleBatch_walletCodeResolve_revertsTheBatchWhenTheCodeReverts() public {
        vm.etch(buyer, type(MockERC20).runtimeCode); // code with no isValidSignature
        vm.expectRevert(
            abi.encodeWithSelector(FigaroBatchVerifier.WalletCodeAuthorizationRefused.selector, WALLET_PROCESS, buyer)
        );
        _settleWalletResolve(bytes("guardian-approval"));
    }

    function test_settleBatch_walletCodeAttestation_emitsTheAttestationWhenTheCodeValidates() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        bytes memory authorization = bytes("session-key-approval");
        uint256 fresh = vm.snapshotState();
        for (uint8 role = 0; role < 2; role++) {
            vm.revertToState(fresh);
            address party = role == 0 ? seller : buyer;
            vm.etch(party, type(MockERC1271Wallet).runtimeCode);
            MockERC1271Wallet(party).approve(_attestDigest(role, c), authorization);
            vm.expectEmit(true, true, true, true, address(verifier));
            emit FigaroBatchVerifier.Attestation(
                _attestOrderHash(c), c.processId, party, ATT_CLAUSE, ATT_STAGE, ATT_CONTENT
            );
            assertEq(_settleAttestEntry(_attestEntry(role, c, authorization)).length, 1, "one Attestation");
        }
    }

    /// A landed batch carries every wallet-code attestation in its stream:
    /// any answer but the magic value refuses the whole batch by name, as a
    /// wallet-code resolve's refusal does, so no entry of a landed stream is
    /// without its `Attestation`.
    function test_settleBatch_walletCodeAttestation_revertsTheBatchWhenTheCodeRefuses() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        vm.etch(seller, type(MockERC1271Wallet).runtimeCode);
        // The code validates other bytes for the digest, not these.
        MockERC1271Wallet(seller).approve(_attestDigest(0, c), bytes("session-key-approval"));
        _refusesAttestEntry(_attestEntry(0, c, bytes("a stranger's bytes")), _attestationRefused(c, seller));
    }

    function test_settleBatch_walletCodeAttestation_revertsTheBatchWhenThePartyHasNoCode() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        assertEq(seller.code.length, 0);
        _refusesAttestEntry(
            _attestEntry(0, c, bytes("session-key-approval")),
            abi.encodeWithSelector(FigaroBatchVerifier.AttesterHasNoCode.selector, _attestOrderHash(c), seller)
        );
    }

    function test_settleBatch_walletCodeAttestation_revertsTheBatchWhenTheCodeReverts() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        vm.etch(seller, type(MockERC20).runtimeCode); // code with no isValidSignature
        _refusesAttestEntry(_attestEntry(0, c, bytes("session-key-approval")), _attestationRefused(c, seller));
    }

    /// One wallet that is both the buyer and the seller of an order: its code
    /// validates the bytes for the seller's digest only. The entry's role byte
    /// selects the digest, so the same bytes under the buyer's role byte are
    /// asked about the `AttestBuyer` digest and refused.
    function test_settleBatch_walletCodeAttestation_theRoleByteSelectsTheDigest() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        c.seller = c.buyer;
        bytes memory authorization = bytes("session-key-approval");
        vm.etch(c.buyer, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(c.buyer).approve(_attestDigest(0, c), authorization);
        // The wrong role byte asks the other digest, which the code refuses.
        _refusesAttestEntry(_attestEntry(1, c, authorization), _attestationRefused(c, c.buyer));
        Vm.Log[] memory asSeller = _settleAttestEntry(_attestEntry(0, c, authorization));
        assertEq(asSeller.length, 1, "the seller's role byte is validated");
        assertEq(address(uint160(uint256(asSeller[0].topics[3]))), c.seller, "the attester is the role's party");
    }

    /// A root order (processId zero): the verifier derives the process id
    /// under its own domain, as FigaroCore does at commit, and the event names it.
    function test_settleBatch_walletCodeAttestation_onARootOrderNamesTheDerivedProcess() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        c.processId = bytes32(0);
        bytes memory authorization = bytes("session-key-approval");
        vm.etch(seller, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(seller).approve(_attestDigest(0, c), authorization);
        bytes32 processId = SigningTestHelper.typedDataHash(
            SigningTestHelper.domainOf(address(verifier)), CommitmentTypes.hashStruct(c)
        );
        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.Attestation(
            keccak256(abi.encodePacked(processId, CommitmentTypes.hashStruct(c))),
            processId,
            seller,
            ATT_CLAUSE,
            ATT_STAGE,
            ATT_CONTENT
        );
        assertEq(_settleAttestEntry(_attestEntry(0, c, authorization)).length, 1);
    }

    /// An answer shorter than a word is a no, whatever its bytes.
    function test_settleBatch_walletCodeAttestation_revertsTheBatchOnAShortAnswer() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        bytes memory authorization = bytes("session-key-approval");
        vm.etch(seller, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(seller).approve(_attestDigest(0, c), authorization);
        MockERC1271Wallet(seller).setAnswerShape(1);
        _refusesAttestEntry(_attestEntry(0, c, authorization), _attestationRefused(c, seller));
    }

    /// A huge answer is read for its first word only: the magic word followed
    /// by 64 KiB is a yes, and the 64 KiB is never copied.
    function test_settleBatch_walletCodeAttestation_readsOneWordOfAHugeAnswer() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        bytes memory authorization = bytes("session-key-approval");
        vm.etch(seller, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(seller).approve(_attestDigest(0, c), authorization);
        MockERC1271Wallet(seller).setAnswerShape(2);
        uint256 g0 = gasleft();
        assertEq(_settleAttestEntry(_attestEntry(0, c, authorization)).length, 1, "the first word is the magic value");
        assertLt(g0 - gasleft(), 400_000, "the 64 KiB is not copied into memory");
    }

    /// Code that burns every unit of gas it is given answers nothing: the
    /// batch is refused by name, as on any answer but the magic value.
    function test_settleBatch_walletCodeAttestation_aGasBurningWalletRevertsTheBatchByName() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        vm.etch(seller, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(seller).setAnswerShape(3);
        bytes memory operations = _attestEntry(0, c, bytes("session-key-approval"));
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = _pvWithOperations(positions, events, keccak256("attest-root"), operations);
        vm.expectRevert(_attestationRefused(c, seller));
        verifier.settleBatch{gas: 5_000_000}(hex"", pv, positions, events, _emptyUsage(), operations);
    }

    /// THE STARVATION PROBE. A validation that costs 4,000,000 gas, under
    /// limits walked down from a full run to half of it: a submitter who picks
    /// a limit that starves the validation while the gas the batch keeps still
    /// finishes it would drop a validated attestation. At every limit the
    /// batch either lands WITH the attestation or reverts; the band where the
    /// validation starves reverts by name.
    function test_settleBatch_walletCodeAttestation_gasStarvationProbe() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        bytes memory authorization = bytes("session-key-approval");
        vm.etch(seller, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(seller).approve(_attestDigest(0, c), authorization);
        MockERC1271Wallet(seller).setValidationGas(4_000_000);
        _walkAttestationLimits(_attestEntry(0, c, authorization));
    }

    /// THE SAME PROBE ONE CALL FRAME DOWN. Most smart wallets are a proxy that
    /// delegates to an implementation: a validation that runs out of gas there
    /// hands the proxy back the 1/64 it kept, so the verifier's caller sees a
    /// failed call with twice the gas left that a call starved in its own
    /// frame leaves. No test on the gas left tells that from a refusal; the
    /// verifier refuses the batch on either, so no limit lands the batch
    /// without the attestation the code validates.
    function test_settleBatch_walletCodeAttestation_gasStarvationProbe_throughADelegatingWallet() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        bytes memory authorization = bytes("session-key-approval");
        MockDelegatingWallet proxy = new MockDelegatingWallet(address(new MockERC1271Wallet()));
        vm.etch(seller, address(proxy).code);
        MockERC1271Wallet(seller).approve(_attestDigest(0, c), authorization);
        MockERC1271Wallet(seller).setValidationGas(4_000_000);
        _walkAttestationLimits(_attestEntry(0, c, authorization));
    }

    function test_settleBatch_walletCodeAttestation_refusesAnUnknownRoleByte() public {
        bytes memory operations = _attestEntry(2, _walletOrder(), bytes("x"));
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = _pvWithOperations(positions, events, keccak256("attest-root"), operations);
        vm.expectRevert(FigaroBatchVerifier.MalformedOperationStream.selector);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), operations);
    }

    function test_settleBatch_refusesOperationsWhoseHashIsNotCommitted() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _canonicalBatch();
        // The proof committed the empty stream; the submitter sends another.
        bytes memory other = hex"01deadbeef";
        vm.expectRevert(FigaroBatchVerifier.OperationsHashMismatch.selector);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), other);
        // And a stream the proof committed cannot be withheld.
        bytes memory committed =
            vm.parseJsonBytes(vm.readFile("test/fixtures/operation-stream-vectors.json"), ".streams[0].stream");
        bytes memory pvCommitted = _pvWithOperations(positions, events, keccak256("next-root"), committed);
        vm.expectRevert(FigaroBatchVerifier.OperationsHashMismatch.selector);
        verifier.settleBatch(hex"", pvCommitted, positions, events, _emptyUsage(), hex"");
        assertEq(verifier.stateRoot(), GENESIS, "root must not advance");
        assertEq(verifier.batchCount(), 0, "no batch counted");
    }

    function test_settleBatch_acceptsTheOperationsTheProofCommitted() public {
        (, FigaroBatchVerifier.NetPosition[] memory positions, FigaroBatchVerifier.BatchEventData memory events,) =
            _canonicalBatch();
        // A stream the guest encoded (the committed vector's first), bound
        // and read for its events; the fixture-driven test checks the events,
        // this one the binding.
        bytes memory operations =
            vm.parseJsonBytes(vm.readFile("test/fixtures/operation-stream-vectors.json"), ".streams[0].stream");
        bytes32 newRoot = keccak256("next-root");
        bytes memory pv = _pvWithOperations(positions, events, newRoot, operations);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), operations);
        assertEq(verifier.stateRoot(), newRoot, "root advances with the stream published");
        assertEq(verifier.batchCount(), 1);
    }

    /// A commitment whose deadline passed one second before the landing
    /// block, proven at a clock before its deadline: the proof holds, and
    /// the verifier refuses the batch as `FigaroCore.commit` refuses the
    /// commitment, by the same error, before any token moves.
    function test_settleBatch_refusesACommitPastItsDeadlineAtTheLandingBlock() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        c.processId = bytes32(0);
        c.commitDeadline = block.timestamp - 1;
        vm.expectRevert(abi.encodeWithSignature("DeadlineExpired()"));
        _landCommitProvenAt(c, uint64(block.timestamp - 60));
        assertEq(verifier.stateRoot(), GENESIS, "the root does not move");
        assertEq(verifier.batchCount(), 0, "no batch lands");
    }

    /// At its deadline a commitment is live, on the Core (`deadline <
    /// block.timestamp` refuses) and here alike.
    function test_settleBatch_landsACommitAtItsDeadline() public {
        CommitmentTypes.Commitment memory c = _walletOrder();
        c.processId = bytes32(0);
        c.commitDeadline = block.timestamp;
        _landCommitProvenAt(c, uint64(block.timestamp - 60));
        assertEq(verifier.stateRoot(), keccak256("deadline-root"), "the live commitment lands");
    }

    /// However old the supplied time, the deadline is held against this
    /// block: a commitment one second past its deadline is refused by the
    /// Core's own error, never by the time's age, and one at its deadline
    /// lands. Two hours and the zero time, the oldest a prover can supply.
    function test_settleBatch_theDeadlineHoldsHoweverOldTheSuppliedTime() public {
        uint64[2] memory clocks = [uint64(block.timestamp - 2 hours), uint64(0)];
        for (uint256 i; i < clocks.length; ++i) {
            CommitmentTypes.Commitment memory late = _walletOrder();
            late.processId = bytes32(0);
            late.commitDeadline = block.timestamp - 1;
            vm.expectRevert(abi.encodeWithSignature("DeadlineExpired()"));
            _landCommitProvenAt(late, clocks[i]);
            assertEq(verifier.batchCount(), 0, "no batch lands");

            uint256 start = vm.snapshotState();
            CommitmentTypes.Commitment memory live = _walletOrder();
            live.processId = bytes32(0);
            live.commitDeadline = block.timestamp;
            _landCommitProvenAt(live, clocks[i]);
            assertEq(verifier.stateRoot(), keccak256("deadline-root"), "the live commitment lands");
            vm.revertToState(start);
        }
    }

    // ── Sequential batches: root chains, counter increments, and the
    //    stage-255 boundary packs identically to abi.encodePacked ────

    function test_settleBatch_rootChainsAcrossBatches_andStageBoundaryPacks() public {
        (
            bytes memory pv1,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 root2
        ) = _canonicalBatch();
        verifier.settleBatch(hex"", pv1, positions, events, _emptyUsage(), hex"");

        // Batch 2 chains root2 → root3 and carries a stage-255 attestation:
        // the contract's assembly packing (mstore8 for the uint8) must match
        // this mirror's abi.encodePacked at the boundary or the hash check reverts.
        FigaroBatchVerifier.NetPosition[] memory none = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.AttestationData[] memory atts = new FigaroBatchVerifier.AttestationData[](1);
        atts[0] = FigaroBatchVerifier.AttestationData(
            keccak256("order-2"), keccak256("process-2"), buyer, clauseKey, 255, keccak256("content-2")
        );
        FigaroBatchVerifier.BatchEventData memory events2 = FigaroBatchVerifier.BatchEventData(atts);
        bytes32 root3 = keccak256("root-3");
        bytes memory pv2 = abi.encode(
            root2,
            root3,
            uint64(block.chainid),
            address(verifier),
            keccak256(""),
            _hashAttestations(atts),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );

        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.Attestation(
            keccak256("order-2"), keccak256("process-2"), buyer, clauseKey, 255, keccak256("content-2")
        );
        verifier.settleBatch(hex"", pv2, none, events2, _emptyUsage(), hex"");

        assertEq(verifier.stateRoot(), root3, "root chains across batches");
        assertEq(verifier.batchCount(), 2, "batch counter increments per batch");
    }

    // ── Verifying-contract binding revert ───────────────────────────

    function test_settleBatch_revertsOnVerifyingContractMismatch() public {
        (
            ,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _canonicalBatch();
        address impostor = address(0xBEEF);
        bytes memory pv = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            impostor,
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );
        vm.expectRevert(
            abi.encodeWithSelector(FigaroBatchVerifier.VerifyingContractMismatch.selector, address(verifier), impostor)
        );
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
    }

    // ── Fee-on-transfer deposit revert ──────────────────────────────

    function test_settleBatch_revertsOnFeeOnTransferDeposit() public {
        MockERC20FeeOnTransfer feeToken = new MockERC20FeeOnTransfer("Fee Token", "FEE");
        feeToken.mint(buyer, 1_000 ether);
        vm.prank(buyer);
        feeToken.approve(address(verifier), type(uint256).max);

        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](1);
        positions[0] = FigaroBatchVerifier.NetPosition(address(feeToken), buyer, 100 ether, 0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = abi.encode(
            GENESIS,
            keccak256("fee-root"),
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            keccak256(""),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );

        vm.expectRevert(FigaroBatchVerifier.FeeOnTransferDetected.selector);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
    }

    // ── Atomicity: a failed pull reverts the WHOLE batch ────────────
    //
    // The sequencer-DoS scenario in the contract NatSpec: approval verified
    // pre-submission, revoked (or balance drained) before the batch lands.
    // The batch must revert atomically — no partial payout leg, no root
    // advance, no counter bump.

    function test_settleBatch_atomicRevert_onRevokedApproval() public {
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _canonicalBatch();
        uint256 sellerBefore = token.balanceOf(seller);

        vm.prank(buyer);
        token.approve(address(verifier), 0);

        // The buyer's 200-ether deposit pull fails on the token's allowance check.
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(verifier), 0, 200 ether)
        );
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");

        assertEq(verifier.stateRoot(), GENESIS, "root must not advance on failed resolve");
        assertEq(verifier.batchCount(), 0, "counter must not bump on failed resolve");
        assertEq(token.balanceOf(seller), sellerBefore, "no partial payout leg");
    }

    function test_settleBatch_atomicRevert_onInsufficientBalance() public {
        address pauper = makeAddr("pauper");
        token.mint(pauper, 1 ether); // far below the 50-ether deposit
        vm.prank(pauper);
        token.approve(address(verifier), type(uint256).max);

        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](1);
        positions[0] = FigaroBatchVerifier.NetPosition(address(token), pauper, 50 ether, 0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = abi.encode(
            GENESIS,
            keccak256("pauper-root"),
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            keccak256(""),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );

        // The 50-ether deposit pull fails on the token's balance check.
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, pauper, 1 ether, 50 ether)
        );
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
        assertEq(verifier.stateRoot(), GENESIS, "root must not advance on failed resolve");
        assertEq(verifier.batchCount(), 0, "counter must not bump on failed resolve");
    }

    // ── Capacity guard: a wide batch fits the L1 block budget ───────

    function test_Gas_settleBatch_100Payouts_underBlockGasBudget() public {
        uint256 n = 100;
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](n);
        for (uint256 i = 0; i < n; i++) {
            positions[i] = FigaroBatchVerifier.NetPosition(address(token), address(uint160(0x1000 + i)), 0, 1 ether);
        }
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes memory pv = abi.encode(
            GENESIS,
            keccak256("wide-root"),
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            keccak256(""),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );

        uint256 gasBefore = gasleft();
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
        uint256 gasUsed = gasBefore - gasleft();
        emit log_named_uint("settleBatch_100_payouts_gas", gasUsed);
        assertLt(gasUsed, 30_000_000, "100-position batch must fit the 30M block budget");
    }

    /// THE BRIDGE, end to end: resolving a batch must leave its uses counted
    /// on the COUNTER, in the one tally the direct path feeds. Read back from
    /// the counter's own storage, never from the verifier's return or its
    /// events — the whole failure class this exists for is a call that is
    /// never made, or made and reverted.
    function test_settleBatch_writesTheAccrualToTheCounter() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 3);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _batchWithUsage(usage);

        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        uint256 tally = counter.tallyOf(designKey, 0);
        assertEq(tally, 3, "one count for the seller of each of three processes");
        assertTrue(counter.sellerCounted(usage.uses[0].processId, usage.uses[0].seller));
        assertEq(counter.totalTallyIn(0), tally, "which is what the period total counts");
    }

    /// Every field of the batch's two summary events, which the relay's
    /// rebuild and the SDK read: `BatchOperations` carries the batch id, the
    /// proven clock, the usage period and provenance leaf the uses were
    /// applied under, and the stream; `BatchSettled` the batch id, both roots
    /// and the number of positions. The batch lands in period 1, so a period
    /// written as zero cannot pass.
    function test_settleBatch_summaryEventsCarryEveryField() public {
        vm.warp(uint256(PERIOD_END) + 1000);
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 2);
        assertEq(usage.period, 1, "the batch is proved in period 1");
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _batchWithUsage(usage);
        assertEq(positions.length, 2, "two positions");

        vm.expectEmit(true, false, false, true, address(verifier));
        emit FigaroBatchVerifier.BatchOperations(1, uint64(block.timestamp), 1, PROVENANCE_LEAF, hex"");
        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.BatchSettled(1, GENESIS, newRoot, 2);
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        assertEq(counter.tallyOf(designKey, 1), 2, "the uses counted in period 1");
    }

    /// The uses are calldata; the hash is the proof's. Tampering with a use
    /// after proving — its seller, its process — must not resolve.
    function test_settleBatch_rejectsATamperedAccrual() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 3);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _batchWithUsage(usage);

        usage.uses[0].seller = address(0x5E11E); // the proof committed `seller`

        vm.expectRevert(FigaroBatchVerifier.UsageAccrualHashMismatch.selector);
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        usage.uses[0].seller = seller;
        usage.uses[1].processId = keccak256("another-process"); // and this process
        vm.expectRevert(FigaroBatchVerifier.UsageAccrualHashMismatch.selector);
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
    }

    /// THE CROSS-LANGUAGE LOCK. Both sides pack this hash by hand — assembly
    /// in the contract, `compute_usage_accrual_hash` in the guest — and each
    /// has an independent mirror in its own suite, which proves each side is
    /// self-consistent but NOT that the two agree. This vector is generated by
    /// the Rust implementation and asserted verbatim in both places
    /// (`prover/lib/tests/usage.rs::the_usage_hash_matches_the_solidity_vector`).
    /// A byte of drift in either layout fails exactly one of the two.
    ///
    /// It is asserted against the CONTRACT's own `_hashUsage` — reached through
    /// a settleBatch that must accept these exact public values — so the
    /// assembly is what is under test, not the test's `abi.encodePacked` mirror.
    function test_usageHash_matchesTheRustVector() public {
        FigaroBatchVerifier.BatchUsageData memory u;
        u.period = 3;
        u.provenanceLeaf = keccak256("prov");
        u.uses = new IUsageCounter.BatchUse[](2);
        // The seed strings are OPAQUE FIXTURE BYTES, not a name for the
        // concept: they are keccak preimages the Rust vector was generated from
        // (`prover/lib/tests/usage.rs`). Changing either side alone breaks the
        // lock — rename both together and regenerate the vector from Rust.
        // A first order's use naming a process design, then a seller's use
        // naming none.
        u.uses[0] = IUsageCounter.BatchUse(keccak256("artifact-a"), keccak256("process-a"), address(1));
        u.uses[1] = IUsageCounter.BatchUse(bytes32(0), keccak256("process-b"), address(2));

        bytes32 expected = 0x87b4703cc26e95b8a72b5d264756838b8305b7087184deb94f0856f8e7c1fc96;
        assertEq(_hashUsage(u), expected, "the test mirror matches the Rust vector");

        // And so does the contract's assembly: a batch committing `expected`
        // gets past the usage-hash check into the counter, which rejects period
        // 3 as not open. Resolution is decoupled from that rejection (Fix 1a),
        // so the batch RESOLVES and its uses go uncounted — which is itself
        // proof the hash matched (a mismatch would revert UsageAccrualHashMismatch
        // before the counter is ever reached).
        (
            ,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _canonicalBatch();
        bytes memory pv = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            expected,
            uint64(block.timestamp),
            keccak256(hex"")
        );
        vm.expectEmit(true, false, false, false, address(verifier));
        emit FigaroBatchVerifier.BatchAccrualSkipped(1, hex"");
        verifier.settleBatch(hex"", pv, positions, events, u, hex"");
        assertEq(verifier.stateRoot(), newRoot, "resolves despite the rejected accrual");
    }

    /// The one-use twin of the vector above, harvested from the same Rust
    /// implementation: the preimage is 125 bytes (41 + 84), the process
    /// design's 32 bytes, then the process id and the seller. Pinned against the test mirror and the raw preimage both, so
    /// the layout is stated byte for byte here.
    function test_usageHash_matchesTheOneUseRustVector() public pure {
        FigaroBatchVerifier.BatchUsageData memory u;
        u.period = 3;
        u.provenanceLeaf = keccak256("prov");
        u.uses = new IUsageCounter.BatchUse[](1);
        u.uses[0] = IUsageCounter.BatchUse(keccak256("artifact-a"), keccak256("process-a"), address(1));

        bytes memory preimage =
            hex"03802d6204bf932870ff4b907951cbb0070a81deba751c5267793b986e642924da0000000000000001f90fbed58b3c3cd29401a81f6bc369392ef4bb88a8410888f3c879567f9ce00e6cb867e17f0eb805c8b1c06ee50e56457f54ed926b617b1a376c5963f934d43b0000000000000000000000000000000000000001";
        bytes32 expected = 0x870a33d0096a615058d94c1315ebce3e38f3cbe3121c5c29c4cf31d4b35648f5;
        assertEq(preimage.length, 125, "span 41 + 84n at n = 1");
        assertEq(keccak256(preimage), expected, "the preimage hashes to the Rust vector");
        assertEq(_hashUsage(u), expected, "the test mirror matches the Rust vector");
    }

    /// The counter's gates are the COUNTER's, and resolution is DECOUPLED from
    /// them (audit Fix 1a): a batch that trips a reward-tier gate still resolves
    /// its token positions and advances state — the uses go uncounted, never
    /// the trade. A reward gate must not unwind another party's resolution.
    /// Two gates, both ways: a seller who left the registry between prove and
    /// submit has their use skipped inside the call, and a period boundary
    /// crossed in flight reverts the call, which the verifier catches.
    function test_settleBatch_settlesEvenWhenTheCounterRejectsTheAccrual() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 1);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _batchWithUsage(usage);

        vm.prank(seller);
        members.requestWithdrawal(); // the seller de-surfaces between prove and submit

        uint256 sellerBefore = token.balanceOf(seller);
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        assertEq(verifier.stateRoot(), newRoot, "resolution advances");
        assertEq(token.balanceOf(seller) - sellerBefore, 300 ether, "the seller is still paid");
        assertEq(counter.tallyOf(designKey, usage.period), 0, "the unstaked seller's use is skipped");
    }

    /// The whole-call gate: a batch proven for a period that has since ended
    /// is caught by the verifier, resolves, and emits `BatchAccrualSkipped`.
    function test_settleBatch_settlesWhenItsPeriodHasPassed() public {
        // Proven in period 0, submitted once period 1 is open.
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 1);
        assertEq(usage.period, 0, "proven in period 0");
        vm.warp(uint256(PERIOD_END) + 1000);
        assertEq(counter.currentPeriod(), 1, "period 1 is open");
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _batchWithUsage(usage);

        // The uses go uncounted, and the reason names the open period and the
        // passed one the proof claimed.
        vm.expectEmit(true, false, false, true, address(verifier));
        emit FigaroBatchVerifier.BatchAccrualSkipped(
            1, abi.encodeWithSelector(UsageCounter.PeriodMismatch.selector, uint8(1), uint8(0))
        );
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        assertEq(verifier.stateRoot(), newRoot, "resolution advances despite the skipped uses");
        assertEq(counter.tallyOf(designKey, 0), 0, "nothing counted in the passed period");
        assertEq(counter.tallyOf(designKey, 1), 0, "nothing counted in the open one");
    }

    /// A batch whose proof claims another provenance leaf than the counter's
    /// lands and pays, its uses go uncounted, and `BatchAccrualSkipped`
    /// carries the counter's reason with both leaves, the one it holds first.
    function test_settleBatch_aProvenanceLeafOtherThanTheCountersIsSkippedWithBothLeaves() public {
        bytes32 otherLeaf = keccak256("another-provenance-leaf");
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 1);
        usage.provenanceLeaf = otherLeaf;
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _batchWithUsage(usage);
        uint256 sellerBefore = token.balanceOf(seller);

        vm.expectEmit(true, false, false, true, address(verifier));
        emit FigaroBatchVerifier.BatchAccrualSkipped(
            1, abi.encodeWithSelector(UsageCounter.ProvenanceLeafMismatch.selector, PROVENANCE_LEAF, otherLeaf)
        );
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        assertEq(verifier.stateRoot(), newRoot, "the batch lands");
        assertEq(token.balanceOf(seller) - sellerBefore, 300 ether, "its payout moved");
        assertEq(counter.tallyOf(designKey, usage.period), 0, "its use counted nothing");
        (bytes32 attributed,,) = counter.processUse(usage.uses[0].processId);
        assertEq(attributed, bytes32(0), "and its process is not attributed");
    }

    /// Before the reward's first period the counter refuses every use
    /// (`AccrualNotOpen`): the batch still lands, its uses go uncounted, and
    /// the verifier says why in `BatchAccrualSkipped`.
    function test_settleBatch_landsWithItsUsesSkippedBeforeTheRewardsFirstPeriod() public {
        MockProcessDesignStake stakeGate = new MockProcessDesignStake();
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        counter = new UsageCounter(
            address(core),
            address(members),
            address(stakeGate),
            predicted,
            0,
            uint64(block.timestamp + 1 days),
            PERIOD_END
        );
        verifier = new FigaroBatchVerifier(address(sp1), VKEY, address(counter));
        assertEq(address(verifier), predicted, "verifier address prediction");
        token.mint(address(verifier), 1_000 ether);
        vm.prank(buyer);
        token.approve(address(verifier), type(uint256).max);

        FigaroBatchVerifier.BatchUsageData memory usage;
        usage.period = 0;
        usage.provenanceLeaf = PROVENANCE_LEAF;
        usage.uses = new IUsageCounter.BatchUse[](1);
        usage.uses[0] = IUsageCounter.BatchUse(designKey, keccak256("a-batch-process"), seller);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _batchWithUsage(usage);

        vm.expectEmit(true, false, false, true, address(verifier));
        emit FigaroBatchVerifier.BatchAccrualSkipped(1, abi.encodeWithSelector(UsageCounter.AccrualNotOpen.selector));
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        assertEq(verifier.stateRoot(), newRoot, "the batch lands");
        (bytes32 attributed,,) = counter.processUse(keccak256("a-batch-process"));
        assertEq(attributed, bytes32(0), "and its uses were refused whole");
    }

    /// DESIGN_DECISIONS § 19, the gas leg: a submitter could starve the
    /// accrual call. The verifier forwards at most 63/64 of what remains
    /// (EIP-150), so the accrual can run out of gas while the outer call
    /// keeps 1/64; at sixty-four uses that 1/64 covers the tail after the
    /// call, so before the gas check a band of limits landed the batch with
    /// `BatchAccrualSkipped`. The verifier reads the gas left after a failed
    /// accrual and reverts the batch (`AccrualStarvedOfGas`) when the call
    /// consumed what it was handed. The probe walks the gas limit down from a
    /// full run at one, sixteen, thirty-two and sixty-four uses and records,
    /// per limit, whether the batch landed with its uses counted, landed with
    /// `BatchAccrualSkipped`, or reverted whole. It asserts the invariant
    /// every outcome shares, a batch never lands part-way, and that at no size
    /// does any limit land the batch with the accrual starved. It also records
    /// the lowest gas at which the batch lands at all, and holds the relay's
    /// plan for the batch at or above it: the relay sends a batch with uses
    /// with at least its plan (`gas::settle_send_gas_limit`,
    /// `prover/sequencer/src/gas.rs`), so its own batch never reverts for want
    /// of gas. Thirty-two uses is just past the most the relay plans into one
    /// batch under a cap of 2^24 gas at `PLAN_GAS_PER_USE` each, and
    /// sixty-four is far past it.
    function test_settleBatch_gasStarvationProbe() public {
        _gasStarvationProbe(1);
        _gasStarvationProbe(16);
        _gasStarvationProbe(32);
        _gasStarvationProbe(64);
    }

    /// A limit tuned to starve the accrual: 95% of a full run at sixty-four
    /// uses, inside the band the probe above walks under both builds (about
    /// 63% to 99% of a full run without via-IR, 90% to 99% with it).
    function test_settleBatch_aStarvedAccrualRevertsTheBatch() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 64);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _batchWithUsage(usage);
        uint256 snap = vm.snapshotState();
        uint256 g0 = gasleft();
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
        uint256 full = g0 - gasleft();
        vm.revertToState(snap);

        vm.expectRevert(abi.encodeWithSignature("AccrualStarvedOfGas()"));
        this.landWith(full * 95 / 100, pv, positions, events, usage);
        assertEq(verifier.stateRoot(), GENESIS, "the root does not move");

        // With the gas a full run takes, the same batch lands with its uses counted. The
        // measured run had gas to spare, so it does not show the 64th the EVM holds back
        // at the call to the counter (EIP-150); a caller funds that too.
        this.landWith(full + full / 63, pv, positions, events, usage);
        assertEq(verifier.stateRoot(), newRoot, "the batch lands");
        uint256 c = counter.tallyOf(designKey, 0);
        assertEq(c, 64, "every use counted");
    }

    /// The reason the revert stays (DESIGN_DECISIONS § 19): `settleBatch` is
    /// open to anyone, so an observer can copy a relay's pending call and send
    /// it first with a starving gas limit. The copy reverts, the root does not
    /// move, and the relay's own send of the same batch at its plan lands with
    /// every use counted. Without the revert the copy would land the batch
    /// with its uses uncounted, and the relay's send would fail its root check.
    function test_settleBatch_aCopiedCallSentFirstAtAStarvingLimitRevertsAndTheRelaysSendLands() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 64);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _batchWithUsage(usage);
        uint256 plan = _relayPlanInsideTheCall(positions, events, usage.uses.length);
        bytes memory call =
            abi.encodeCall(FigaroBatchVerifier.settleBatch, (hex"", pv, positions, events, usage, hex""));
        uint256 full = _fullRunGas(call);

        // A third party sends the same calldata first, at a starving limit.
        _sendCopyStarved(call, full * 95 / 100);
        assertEq(verifier.stateRoot(), GENESIS, "the root does not move");

        // The relay's send of the same batch, at its plan, lands with every use counted.
        assertGe(plan, full, "the plan covers a full run");
        uint256 sellerBefore = token.balanceOf(seller);
        this.landWith(plan, pv, positions, events, usage);
        assertEq(verifier.stateRoot(), newRoot, "the relay's batch lands");
        assertEq(token.balanceOf(seller) - sellerBefore, 300 ether, "the seller is paid");
        uint256 c = counter.tallyOf(designKey, 0);
        assertEq(c, 64, "every use counted");
    }

    /// A counter bound to another verifier would refuse every accrual this
    /// verifier hands it, and the catch-all would swallow each refusal: the
    /// pair would resolve batches and count no use. The binding is checked at
    /// construction, so such a pair cannot be deployed.
    function test_constructor_revertsOnACounterBoundToAnotherVerifier() public {
        uint64[] memory periods = new uint64[](1);
        periods[0] = PERIOD_END;
        MockProcessDesignStake stakeGate = new MockProcessDesignStake();
        UsageCounter misbound =
            new UsageCounter(address(core), address(members), address(stakeGate), address(0xBAD), 0, 0, periods[0]);
        vm.expectRevert(FigaroBatchVerifier.UsageCounterNotBoundToThis.selector);
        new FigaroBatchVerifier(address(sp1), VKEY, address(misbound));
    }

    /// A state-neutral batch's proof lands again: the root check is the only
    /// guard against a second landing, and a batch whose prev and new roots
    /// are equal passes it as often as anyone submits it, until the root
    /// moves. The landing is inert for the reward: the counter's
    /// once-ever `sellerCounted` skips every use it carries the second time,
    /// so the tally and the period total stay where the first landing left
    /// them. The verifier re-emits its stream and `BatchSettled` under a new
    /// batch id, and moves no token.
    function test_settleBatch_aStateNeutralBatchLandsTwiceAndCountsOnce() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 2);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events
        ) = _stateNeutralBatch(usage);

        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
        uint256 c = counter.tallyOf(designKey, 0);
        uint256 total = counter.totalTallyIn(0);
        assertEq(c, 2);

        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.BatchSettled(2, GENESIS, GENESIS, 0);
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        assertEq(counter.tallyOf(designKey, 0), c, "the second landing counts nothing");
        assertEq(counter.totalTallyIn(0), total, "the period total does not move");
        assertEq(verifier.stateRoot(), GENESIS, "the root stays where it was");
        assertEq(verifier.batchCount(), 2, "the batch is logged again under a new id");
    }

    /// The second landing may come days after the first: the verifier bounds
    /// no age of the supplied time, so only a moved root ends the repeats.
    /// Two days apart, inside one period, the repeat is as inert as one in
    /// the same block.
    function test_settleBatch_aStateNeutralBatchLandsAgainDaysLaterAndCountsOnce() public {
        vm.warp(PERIOD_END - 3 days);
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 2);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events
        ) = _stateNeutralBatch(usage);

        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
        uint256 c = counter.tallyOf(designKey, 0);
        uint256 total = counter.totalTallyIn(0);
        assertEq(c, 2);

        vm.warp(block.timestamp + 2 days);
        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.BatchSettled(2, GENESIS, GENESIS, 0);
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        assertEq(counter.tallyOf(designKey, 0), c, "two days later, the second landing counts nothing");
        assertEq(counter.totalTallyIn(0), total, "the period total does not move");
        assertEq(verifier.stateRoot(), GENESIS, "the root stays where it was");
    }

    /// A repeat that comes after its period has ended still lands, and the
    /// counter refuses its uses whole: the verifier logs the skip and counts
    /// nothing, so an old proof cannot carry a use into a period it was not
    /// proven for.
    function test_settleBatch_aStateNeutralBatchLandsAgainAfterItsPeriodAndCountsNothing() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 2);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events
        ) = _stateNeutralBatch(usage);

        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
        uint256 c = counter.tallyOf(designKey, 0);
        uint256 total = counter.totalTallyIn(0);

        vm.warp(PERIOD_END + 1 days);
        vm.expectEmit(true, false, false, true, address(verifier));
        emit FigaroBatchVerifier.BatchAccrualSkipped(
            2, abi.encodeWithSelector(UsageCounter.PeriodMismatch.selector, uint8(1), uint8(0))
        );
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        assertEq(counter.tallyOf(designKey, 0), c, "after the period, the repeat counts nothing");
        assertEq(counter.totalTallyIn(0), total, "the closed period's total does not move");
        assertEq(verifier.batchCount(), 2, "the repeat lands");
    }

    /// A use the counter skipped inside `settleBatch` — its seller had left the
    /// registry — is counted when a later batch presents it again with the
    /// seller staked once more: the guest keeps no counted set, and the
    /// counter's `sellerCounted` never recorded the skipped use.
    function test_settleBatch_aSkippedUseIsCountedWhenPresentedAgain() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 1);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events
        ) = _stateNeutralBatch(usage);

        vm.prank(seller);
        members.requestWithdrawal();
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
        uint256 c = counter.tallyOf(designKey, 0);
        assertEq(c, 0, "skipped: the seller holds no live stake");
        assertFalse(counter.sellerCounted(usage.uses[0].processId, usage.uses[0].seller));

        vm.prank(seller);
        members.register("ipfs://seller-again");
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
        assertEq(counter.tallyOf(designKey, 0), 1, "presented again, the use is counted");
        assertTrue(counter.sellerCounted(usage.uses[0].processId, usage.uses[0].seller));
    }

    /// Trade outlives the reward: once accrual closes, batches carrying no
    /// claims must still resolve. This is the liveness leg of the bridge.
    ///
    /// The clock is past the last of the 256 periods (the setUp counter's
    /// genesis is 0 and its period `PERIOD_END` long), where the counter's
    /// `currentPeriod()` reverts `AccrualClosed`. A batch with no use lands,
    /// and a batch that still carries a use lands too: the counter refuses
    /// the use with `AccrualClosed`, the verifier logs that reason, and the
    /// tokens move.
    function test_settleBatch_stillSettlesAfterAccrualCloses() public {
        vm.warp(uint256(PERIOD_END) * counter.periodCount());
        vm.expectRevert(UsageCounter.AccrualClosed.selector);
        counter.currentPeriod();

        uint256 snapshot = vm.snapshotState();
        {
            (
                bytes memory pv,
                FigaroBatchVerifier.NetPosition[] memory positions,
                FigaroBatchVerifier.BatchEventData memory events,
                bytes32 newRoot
            ) = _canonicalBatch();
            verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
            assertEq(verifier.stateRoot(), newRoot, "a batch with no use lands after the last period");
        }
        vm.revertToState(snapshot);

        FigaroBatchVerifier.BatchUsageData memory usage;
        usage.period = uint8(counter.periodCount() - 1);
        usage.provenanceLeaf = PROVENANCE_LEAF;
        usage.uses = new IUsageCounter.BatchUse[](1);
        usage.uses[0] = IUsageCounter.BatchUse(designKey, keccak256("a-late-process"), seller);
        (
            bytes memory pvU,
            FigaroBatchVerifier.NetPosition[] memory positionsU,
            FigaroBatchVerifier.BatchEventData memory eventsU,
            bytes32 newRootU
        ) = _batchWithUsage(usage);
        uint256 sellerBefore = token.balanceOf(seller);

        vm.expectEmit(true, false, false, true, address(verifier));
        emit FigaroBatchVerifier.BatchAccrualSkipped(1, abi.encodeWithSelector(UsageCounter.AccrualClosed.selector));
        verifier.settleBatch(hex"", pvU, positionsU, eventsU, usage, hex"");

        assertEq(verifier.stateRoot(), newRootU, "a batch carrying a use lands after the last period");
        assertEq(token.balanceOf(seller) - sellerBefore, 300 ether, "its payout moved");
        assertEq(counter.tallyOf(designKey, usage.period), 0, "its use counted nothing");
        assertFalse(counter.sellerCounted(usage.uses[0].processId, seller), "the seller is not marked counted");
    }

    /// What a later verifier earns: nothing in florins (docs/DESIGN_DECISIONS.md
    /// § 15). A second verifier with a counter of its own lands a batch whose
    /// use its counter counts; the minter reads the first counter, fixed at
    /// deploy, so the use pays no designer, and the first counter refuses the
    /// second verifier's accrual. A second minter over the second counter is
    /// refused by the florin once the deployer has renounced.
    function test_aVerifierDeployedAfterTheFlorinEarnsNoFlorins() public {
        address designer = address(0xDE519);
        vm.prank(designer);
        members.register("ipfs://designer");
        KeyRegistry processDesigns = new KeyRegistry(0);
        vm.prank(designer);
        processDesigns.register(PROCESS_DESIGN_KIND, designKey, "ipfs://design");
        (RpgfMinter minter, FlorinToken florin) = _rewireOnRealRegistries(processDesigns);
        florin.renounceDeployerMint();
        UsageCounter first = counter;
        FigaroBatchVerifier firstVerifier = verifier;

        RpgfMinter laterMinter = _laterPairAndMinter(processDesigns, florin);
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 3);
        _settleWithUsage(usage);

        assertGt(counter.tallyOf(designKey, 0), 0, "the later counter counts the use");
        assertEq(first.tallyOf(designKey, 0), 0, "the first counter does not");
        assertEq(first.totalTallyIn(0), 0, "and its period total is empty");

        vm.prank(address(verifier));
        vm.expectRevert(UsageCounter.NotBatchVerifier.selector);
        IUsageCounter(address(first)).applyBatchAccrual(usage.period, usage.provenanceLeaf, usage.uses);

        // Each link is an immutable read back from the contract that holds it.
        assertEq(address(minter.counter()), address(first), "the minter reads the first counter");
        assertEq(first.batchVerifier(), address(firstVerifier), "the first counter names the first verifier");
        assertEq(address(firstVerifier.usageCounter()), address(first), "and that verifier its counter");

        vm.warp(PERIOD_END + 1);
        bytes32[] memory entry = new bytes32[](1);
        entry[0] = designKey;
        assertEq(minter.claimable(0, designer, entry), 0, "the minter quotes the designer nothing");
        vm.prank(designer);
        vm.expectRevert(RpgfMinter.NothingToClaim.selector);
        minter.claim(0, entry);
        vm.prank(designer);
        vm.expectRevert(FlorinToken.MinterNotRegistered.selector);
        laterMinter.claim(0, entry);
        assertEq(florin.totalSupply(), 0, "no florin is minted for the later verifier's use");
    }

    /// A process design whose stake was withdrawn from the real list of keys
    /// counts nothing on the batch path: the batch lands and pays, the use is
    /// skipped, and a use counted before the withdrawal stays.
    function test_settleBatch_aWithdrawnProcessDesignIsSkippedOnTheRealRegistry() public {
        address designer = address(0xDE519);
        KeyRegistry keys = new KeyRegistry(0);
        vm.prank(designer);
        keys.register(PROCESS_DESIGN_KIND, designKey, "ipfs://design");
        _rewireOnRealRegistries(keys);

        FigaroBatchVerifier.BatchUsageData memory first = _usageFor(designKey, 1);
        _settleWithUsage(first);
        assertEq(counter.tallyOf(designKey, 0), 1, "while the stake is live, the use counts");

        vm.prank(designer);
        keys.withdrawDeposit(PROCESS_DESIGN_KIND, designKey);
        (address registeredBy,, bool depositWithdrawn) = keys.standing(PROCESS_DESIGN_KIND, designKey);
        assertEq(registeredBy, designer, "the entry still names its designer");
        assertTrue(depositWithdrawn, "with its stake withdrawn");

        FigaroBatchVerifier.BatchUsageData memory later;
        later.period = counter.currentPeriod();
        later.provenanceLeaf = PROVENANCE_LEAF;
        later.uses = new IUsageCounter.BatchUse[](1);
        later.uses[0] = IUsageCounter.BatchUse(designKey, keccak256("a-process-after-the-withdrawal"), seller);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _batchWithUsage(later);
        // The canonical batch starts from the genesis root; the first landed.
        pv = _rebaseOn(pv, verifier.stateRoot());
        uint256 batchesBefore = verifier.batchCount();
        verifier.settleBatch(hex"", pv, positions, events, later, hex"");

        assertEq(verifier.batchCount(), batchesBefore + 1, "the batch lands");
        (bytes32 attributedTo,,) = counter.processUse(later.uses[0].processId);
        assertEq(attributedTo, designKey, "the attribution stands");
        assertFalse(counter.sellerCounted(later.uses[0].processId, seller), "the seller is not counted");
        assertEq(counter.tallyOf(designKey, 0), 1, "nothing more is counted");
        assertEq(counter.totalTallyIn(0), 1, "nor in the period");
    }

    /// The rewards read entries of the process design kind only, on the batch
    /// path as on the direct one. A key a first order names as its process
    /// design that is listed under the clause kind or the agreement kind is
    /// skipped exactly as an unlisted key is: the batch lands, the attribution
    /// stands, and nothing is counted. The same key listed under the process
    /// design kind counts.
    function test_settleBatch_aKeyListedUnderAnotherKindIsSkippedAsAnUnlistedKeyIs() public {
        bytes32 asClause = keccak256("a key listed as a clause");
        bytes32 asAgreement = keccak256("a key listed as an agreement");
        bytes32 unlisted = keccak256("a key listed under no kind");
        KeyRegistry keys = new KeyRegistry(0);
        keys.register(keccak256("figaro:clause"), asClause, "ipfs://clause");
        keys.register(keccak256("figaro:agreement"), asAgreement, "ipfs://agreement");
        _rewireOnRealRegistries(keys);

        bytes32[3] memory named = [unlisted, asClause, asAgreement];
        for (uint256 i = 0; i < 3; i++) {
            uint256 start = vm.snapshotState();
            FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(named[i], 1);
            bytes32 processId = usage.uses[0].processId;
            uint256 batchesBefore = verifier.batchCount();
            _settleWithUsage(usage);
            assertEq(verifier.batchCount(), batchesBefore + 1, "the batch lands");
            (bytes32 attributedTo,,) = counter.processUse(processId);
            assertEq(attributedTo, named[i], "the attribution stands, as for any key");
            assertEq(counter.tallyOf(named[i], usage.period), 0, "nothing is counted under it");
            assertEq(counter.totalTallyIn(usage.period), 0, "nor in the period");
            assertFalse(counter.sellerCounted(processId, seller), "the seller is not counted");
            vm.revertToState(start);
        }

        keys.register(PROCESS_DESIGN_KIND, asClause, "ipfs://as-a-process-design");
        FigaroBatchVerifier.BatchUsageData memory listed = _usageFor(asClause, 1);
        _settleWithUsage(listed);
        assertEq(counter.tallyOf(asClause, listed.period), 1, "listed under the process design kind, the key counts");
    }

    function testFuzz_assemblyPackersMatchTheMirrors(PackerFuzz memory f) public {
        FigaroBatchVerifier.NetPosition[] memory positions = _fuzzPositions(f.seed, f.p0, f.lengths & 3);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(_fuzzAttestations(f.seed, f.a0, (f.lengths >> 2) & 3));
        FigaroBatchVerifier.BatchUsageData memory usage = _fuzzUsage(f.seed, f.use0, f.period, (f.lengths >> 4) & 3);

        vm.expectRevert(FigaroBatchVerifier.MalformedOperationStream.selector);
        verifier.settleBatch(hex"", _packerPv(positions, events, usage), positions, events, usage, SENTINEL_STREAM);
    }

    /// THE CROSS-LANGUAGE LOCK for two sibling packers. Positions and
    /// attestations are each packed by hand — assembly in the contract,
    /// `compute_*_hash` in the guest — and each side has an independent mirror
    /// in its own suite, which proves each side is self-consistent but NOT
    /// that the two agree. These two vectors are generated by the Rust
    /// implementation (`prover/lib/tests/packers.rs`) and asserted verbatim
    /// here; the usage packer's lock is `test_usageHash_matchesTheRustVector`.
    /// A byte of drift in either layout fails exactly one of the two.
    ///
    /// The string literals are OPAQUE PREIMAGE BYTES pinned to the Rust side;
    /// rename both together and regenerate the vectors from Rust.
    ///
    /// The vectors are asserted against the test mirrors AND the contract's
    /// own assembly: a batch committing exactly these hashes and the sentinel
    /// stream gets past every hash check (each mismatch reverts with its own
    /// error, in order) and is stopped only by the sentinel's
    /// `MalformedOperationStream`. That revert is the proof both packers
    /// agreed.
    function test_packerHashes_matchTheRustVectors() public {
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](2);
        positions[0] = FigaroBatchVerifier.NetPosition(address(1), address(2), 200 ether, 0);
        positions[1] = FigaroBatchVerifier.NetPosition(address(1), address(3), 100 ether, 350 ether);

        FigaroBatchVerifier.AttestationData[] memory atts = new FigaroBatchVerifier.AttestationData[](2);
        atts[0] = FigaroBatchVerifier.AttestationData(
            keccak256("order-a"), keccak256("process-a"), address(4), keccak256("clause-a"), 1, keccak256("content-a")
        );
        atts[1] = FigaroBatchVerifier.AttestationData(
            keccak256("order-b"), keccak256("process-a"), address(5), keccak256("clause-b"), 0, keccak256("content-b")
        );

        bytes32 positionsVector = 0x9bd2d9af56189ba485fc2e232edeafb4bccd8fd1fdc286064ada3f97b522766d;
        bytes32 attestationsVector = 0x8d905f5a099cb2530f0912090a34135967c19e660b79a2ba7275489145a74dfc;

        assertEq(BatchHashes.positions(positions), positionsVector, "positions mirror matches the Rust vector");
        assertEq(_hashAttestations(atts), attestationsVector, "attestations mirror matches the Rust vector");

        bytes memory pv = abi.encode(
            GENESIS,
            keccak256("next-root"),
            uint64(block.chainid),
            address(verifier),
            positionsVector,
            attestationsVector,
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(SENTINEL_STREAM)
        );
        vm.expectRevert(FigaroBatchVerifier.MalformedOperationStream.selector);
        verifier.settleBatch(
            hex"", pv, positions, FigaroBatchVerifier.BatchEventData(atts), _emptyUsage(), SENTINEL_STREAM
        );
    }

    // ── The ERC-20 shapes beyond fee-on-transfer, on the batch path ──

    /// A token whose transfers return nothing settles: the verifier moves
    /// value through SafeERC20, both the deposit and the payout leg.
    function test_settleBatch_noReturnTokenSettles() public {
        MockERC20NoReturn nrt = new MockERC20NoReturn();
        nrt.mint(buyer, 1_000 ether);
        nrt.mint(address(verifier), 1_000 ether);
        vm.prank(buyer);
        nrt.approve(address(verifier), type(uint256).max);

        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](2);
        positions[0] = FigaroBatchVerifier.NetPosition(address(nrt), buyer, 100 ether, 0);
        positions[1] = FigaroBatchVerifier.NetPosition(address(nrt), seller, 0, 50 ether);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes32 newRoot = keccak256("no-return-root");
        bytes memory pv = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            keccak256(""),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");

        assertEq(nrt.balanceOf(buyer), 900 ether, "deposit pulled");
        assertEq(nrt.balanceOf(seller), 50 ether, "payout paid");
        assertEq(verifier.stateRoot(), newRoot, "root advanced");
    }

    /// A blocked payee's leg reverts and the batch is atomic: nothing moves,
    /// the root stays, and the same batch settles once the issuer relents.
    function test_settleBatch_atomicRevert_onBlocklistedPayee() public {
        MockERC20Blocklist blk = new MockERC20Blocklist("Blocklist", "BLK");
        blk.mint(address(verifier), 1_000 ether);

        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](1);
        positions[0] = FigaroBatchVerifier.NetPosition(address(blk), seller, 0, 50 ether);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        bytes32 newRoot = keccak256("blocklist-root");
        bytes memory pv = abi.encode(
            GENESIS,
            newRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            keccak256(""),
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );

        blk.setBlocked(seller, true);
        vm.expectRevert(abi.encodeWithSelector(MockERC20Blocklist.Blocked.selector, seller));
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
        assertEq(verifier.stateRoot(), GENESIS, "root must not advance");
        assertEq(blk.balanceOf(seller), 0, "no payout leg");

        blk.setBlocked(seller, false);
        verifier.settleBatch(hex"", pv, positions, events, _emptyUsage(), hex"");
        assertEq(verifier.stateRoot(), newRoot, "settles once the issuer relents");
    }

    // ── Completeness of the public values ─────────────────────────

    /// Each effect settleBatch applies is bound to a public value — positions
    /// to tokenOpsHash, attestations to attEventsHash, the accrual to
    /// usageAccrualHash, the state advance to newRoot — and the tampered-hash
    /// tests show each binding bites. This
    /// closes the other direction: nothing ELSE is written. The state diff of
    /// a settling batch is recorded and every storage write is accounted for
    /// — the verifier writes its state root and batch count (a slot that
    /// returns to its resting value within the call, the reentrancy latch, is
    /// no effect), the token writes balances (the positions), the counter
    /// writes its accrual (the usage leg); no other account is written, no
    /// ether moves, nothing is created or destroyed. An effect added to
    /// settleBatch without a public value to bind it surfaces here as an
    /// unaccounted write.
    function test_settleBatch_writesNothingThePublicValuesDoNotBind() public {
        FigaroBatchVerifier.BatchUsageData memory usage = _usageFor(designKey, 3);
        (
            bytes memory pv,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
        ) = _batchWithUsage(usage);

        vm.startStateDiffRecording();
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");
        VmSafe.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();

        bool verifierWrote;
        bool tokenWrote;
        bool counterWrote;
        for (uint256 i = 0; i < accesses.length; i++) {
            VmSafe.AccountAccess memory a = accesses[i];
            assertTrue(
                a.kind != VmSafe.AccountAccessKind.Create && a.kind != VmSafe.AccountAccessKind.SelfDestruct,
                "nothing created or destroyed"
            );
            assertEq(a.value, 0, "no ether moves");
            for (uint256 j = 0; j < a.storageAccesses.length; j++) {
                VmSafe.StorageAccess memory w = a.storageAccesses[j];
                if (!w.isWrite || w.reverted) continue;
                if (w.account == address(verifier)) {
                    verifierWrote = true;
                    // The two words the public values bind, found by what they
                    // now hold rather than by slot number (the EIP-712 base
                    // reserves slots before them).
                    bool bound = w.newValue == verifier.stateRoot() || uint256(w.newValue) == verifier.batchCount();
                    assertTrue(
                        bound || _returnsToRest(accesses, w.account, w.slot),
                        "the verifier writes only the state root and the batch count"
                    );
                } else if (w.account == address(token)) {
                    tokenWrote = true;
                } else if (w.account == address(counter)) {
                    counterWrote = true;
                } else {
                    fail(string.concat("a write the public values do not bind, in ", vm.toString(w.account)));
                }
            }
        }
        assertTrue(verifierWrote, "the state root was written");
        assertTrue(tokenWrote, "the positions were written");
        assertTrue(counterWrote, "the accrual was written");
    }

    /// `settleBatch` compares the proof's chain id with `uint64(block.chainid)`,
    /// read at the call and never fixed at deploy: on any chain id below 2^64
    /// a batch proved for the chain's own id lands, and one proved for any
    /// other id is refused by name. The test cannot set an id of 2^64 or
    /// above, where the cast would truncate; the verifier's NatSpec states
    /// that bound.
    function testFuzz_settleBatch_theChainIdCastIsTheIdentity(uint64 chainId, uint64 other) public {
        chainId = uint64(bound(chainId, 1, type(uint64).max - 1));
        vm.assume(other != chainId);
        vm.chainId(chainId);

        (
            ,
            FigaroBatchVerifier.NetPosition[] memory positions,
            FigaroBatchVerifier.BatchEventData memory events,
            bytes32 newRoot
        ) = _canonicalBatch();
        bytes32 tokenOps = BatchHashes.positions(positions);
        bytes32 att = _hashAttestations(events.attestations);

        bytes memory wrong = abi.encode(
            GENESIS,
            newRoot,
            other,
            address(verifier),
            tokenOps,
            att,
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );
        vm.expectRevert(abi.encodeWithSelector(FigaroBatchVerifier.ChainIdMismatch.selector, chainId, other));
        verifier.settleBatch(hex"", wrong, positions, events, _emptyUsage(), hex"");

        bytes memory right = abi.encode(
            GENESIS,
            newRoot,
            chainId,
            address(verifier),
            tokenOps,
            att,
            _hashUsageEmpty(),
            uint64(block.timestamp),
            keccak256(hex"")
        );
        verifier.settleBatch(hex"", right, positions, events, _emptyUsage(), hex"");
        assertEq(verifier.stateRoot(), newRoot, "the batch proved for this chain's id lands");
    }
}
