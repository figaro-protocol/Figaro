// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {FigaroBatchVerifierFixture} from "test/core/verifier/FigaroBatchVerifierTest.t.sol";
import "src/core/verifier/FigaroBatchVerifier.sol";
import {MockERC1271Wallet} from "src/mocks/MockERC1271Wallet.sol";
import {Vm} from "forge-std/Vm.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";
import {BatchHashes} from "test/helpers/BatchHashes.sol";

/// @dev Account code that answers every ERC-1271 question with the magic
///      value and reads none of the bytes it is asked about.
contract AnswersYes {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0x1626ba7e;
    }
}

/// @title Batch gas ceiling anchors — the empirical per-item cost of `settleBatch`
/// @notice What a batch costs the chain is what it PUBLISHES — the net positions
///         it transfers and the attestation events it re-emits — not the
///         number of operations it proves. The relay bounds a batch by this cost against the
///         live block gas limit (`prover/sequencer/src/gas.rs`); the constants
///         below are the execution marginals it carries, measured here with the
///         callee's own gas (`vm.lastCallGas`), so calldata and the transaction's
///         base cost are excluded — the relay computes those exactly from the
///         calldata it encodes — and so is the proof's verification, which the
///         mock verifier does not perform: that figure is read from live receipts
///         of real proofs (the Rust module's `SETTLE_PROOF_VERIFY_GAS`).
///
///         `scripts/lint-chain-gas.sh` asserts the Rust copy matches these.
contract BatchGasCeilingTest is FigaroBatchVerifierFixture {
    // ── Anchor constants (mirror prover/sequencer/src/gas.rs) ─────────
    // Each is a CEILING on the cold execution marginal measured below on
    // this pre-fork EVM (`foundry.toml`, cancun; the default profile, whose
    // figures stand a little above the via-IR profile's): a payout position
    // 26,093, a deposit position 10,691, an attestation event 3,583, the
    // fixed execution 70,775 for a verifier's first batch and 25,975 for
    // every later one. The live chain is past Glamsterdam,
    // where EIP-8037 charges state gas for the state a transaction creates:
    // 97,920 for each storage entry set from zero, against 20,000 here. And a
    // receipt costs more than a measurement on this EVM: FigaroCore's resolve
    // measured 29,800 an order on post-fork receipts, against about 12,000
    // warm here and about 18,700 cold with its calldata (`GasCeilingTest`).
    // That marginal is below the 97,920 of one new balance, so the order
    // those receipts added created none: the gap is not state gas.
    // So each constant carries an allowance over its measurement —
    // at least twice for the position, which writes state, at
    // least half again for the event, and four times a later batch's fixed
    // execution. A verifier's first batch is the exception: it writes
    // `stateRoot` and `batchCount` from zero, two storage slots at 77,920
    // more each on the live chain, about 226,000 against the fixed anchor
    // of 105,000. No anchor is raised for it: a first batch finds an empty
    // state, so it holds a commit, and the relay's ceiling for a batch adds
    // one more planned transfer for each of its positions and a quarter
    // over the whole (`gas::settle_ceiling`), more than that difference
    // for a commit whose two parties each lock a bond. One
    // position
    // constant covers both kinds: a payout to a fresh balance is the dearer,
    // and it assumes a plain ERC-20 — a token whose transfer costs more is
    // the parties' choice, and a batch it over-runs fails at the send.
    //
    // Measured on live Sepolia at blocks 12106569 to 12107150: the seven
    // settles against FigaroBatchVerifier 0x417A316F…3E41b1a, each planned
    // by gas.rs from its own calldata and compared with its receipt. EIP-8037
    // charges a storage slot set from zero 97,920 state gas, about five times the
    // pre-fork 20,000, and the receipts show it: the settle at block 12106894
    // re-created the verifier's emptied token balance and cost about 90,000
    // more than the same items at block 12107045. So the item that
    // creates state is re-anchored:
    // - a position: the payout to a fresh balance, 26,093 here with its
    //   20,000 storage slot, is about 104,000 live; the ceiling 120,000.
    // The other items create no state, and every receipt sits under its plan.
    uint256 internal constant SETTLE_GAS_PER_POSITION = 120_000;
    uint256 internal constant SETTLE_GAS_PER_ATTESTATION = 6_000;
    uint256 internal constant SETTLE_FIXED_EXEC_GAS = 105_000;
    /// @dev The operation stream's execution: the calldata copy, the keccak
    ///      over it, the memory it expands into, and the `BatchOperations`
    ///      log that carries it (8 gas a byte, 256 a word, most of the cost).
    ///      Linear in the stream's 32-byte words plus a quadratic memory term,
    ///      so the model is `words * SETTLE_GAS_PER_STREAM_WORD
    ///      + words² / SETTLE_STREAM_QUADRATIC_DIVISOR`, each part a ceiling
    ///      over `test_Gas_settleStreamWord`'s measurement. The calldata's own
    ///      per-byte charge is intrinsic and planned apart.
    uint256 internal constant SETTLE_GAS_PER_STREAM_WORD = 320;
    uint256 internal constant SETTLE_STREAM_QUADRATIC_DIVISOR = 32;
    /// @dev A commit entry read for its events: the decode, the struct and
    ///      typed-data hashes that derive its ids, and the three Core events;
    ///      a resolved order: the decode, one hash, one event; a resolution:
    ///      the process event. Each a ceiling over the measurement below.
    uint256 internal constant SETTLE_GAS_PER_STREAM_COMMIT = 12_000;
    uint256 internal constant SETTLE_GAS_PER_STREAM_RESOLVED_ORDER = 6_000;
    uint256 internal constant SETTLE_GAS_PER_STREAM_RESOLUTION = 4_500;
    /// @dev A resolution in the wallet-code form beyond the same resolution
    ///      in the signature form: the payments summed, the digest derived,
    ///      the buyer's code size read (a cold account) and its
    ///      `isValidSignature` called, with the mock's own validation (two
    ///      cold slots: its approval, and the one slot holding its ceiling
    ///      token, answer shape and validation gas). The wallet's own code
    ///      costs what its arrangement costs; the relay plans an allowance
    ///      for it apart (`gas.rs`). Measured 9,408, and 12,566 under
    ///      `forge coverage`
    ///      (`test_Gas_settleStreamWalletCodeCheck`); the ceiling carries the
    ///      allowance for the post-fork repricing of its cold reads.
    uint256 internal constant SETTLE_GAS_PER_STREAM_WALLET_CODE_CHECK = 15_000;
    /// @dev A wallet-code attestation entry beyond its stream bytes: the role
    ///      read, the target's ids derived (the commitment's struct hash and
    ///      the order hash), the role's digest, the party's code size read (a
    ///      cold account), its `isValidSignature` called with the mock's own
    ///      validation (two cold slots), the starvation check, and the
    ///      `Attestation` event. The
    ///      entry's bytes (`1 + 1 + 252 + 32 + 1 + 32 + 2 + len`) are priced by
    ///      the word anchor; the wallet's own code is planned apart, as for the
    ///      resolve (`gas.rs` `WALLET_CODE_EXECUTION_GAS`). Measured 14,461,
    ///      and 21,533 under `forge coverage`
    ///      (`test_Gas_settleStreamWalletCodeAttestation`); the ceiling carries
    ///      the allowance for the post-fork repricing of its cold reads.
    uint256 internal constant SETTLE_GAS_PER_STREAM_WALLET_CODE_ATTESTATION = 24_000;
    /// @dev The proof's verification, which the mock verifier does not
    ///      perform: read from the five Groth16 batches settled on Sepolia.
    ///      Receipt gas less the calldata's intrinsic cost and the items
    ///      above at their pre-fork measured means leaves a residual between
    ///      156,102 and 270,244 on every batch but a verifier's first, whose
    ///      one-time cold writes add about 200,000 more; the residual holds
    ///      the verification AND the items' post-fork premium, which the
    ///      receipts cannot separate. The ceiling covers the residual; the
    ///      block's headroom covers the first batch.
    uint256 internal constant SETTLE_PROOF_VERIFY_GAS = 300_000;

    bytes32 internal nextRoot = keccak256("gas-root-0");

    function _advanceRoot() internal returns (bytes32 prev, bytes32 next) {
        prev = verifier.stateRoot();
        nextRoot = keccak256(abi.encode(nextRoot));
        next = nextRoot;
    }

    /// @dev Settle a batch of exactly these items and return the callee's execution gas.
    function _settleExecGas(
        FigaroBatchVerifier.NetPosition[] memory positions,
        FigaroBatchVerifier.BatchEventData memory events,
        bytes memory stream
    ) internal returns (uint256) {
        (bytes32 prev, bytes32 next) = _advanceRoot();
        bytes memory pv = abi.encode(
            prev,
            next,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            uint64(block.timestamp),
            keccak256(stream)
        );
        // On chain a settle is its own transaction: every entry it touches is
        // cold. The test's setup and item construction warmed them.
        vm.cool(address(verifier));
        vm.cool(address(sp1));
        vm.cool(address(token));
        verifier.settleBatch(hex"", pv, positions, events, stream);
        return vm.lastCallGas().gasTotalUsed;
    }

    function _settleExecGas(
        FigaroBatchVerifier.NetPosition[] memory positions,
        FigaroBatchVerifier.BatchEventData memory events
    ) internal returns (uint256) {
        return _settleExecGas(positions, events, hex"");
    }

    function _noEvents() internal pure returns (FigaroBatchVerifier.BatchEventData memory) {
        return FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
    }

    function _payouts(uint256 n, uint256 seed) internal view returns (FigaroBatchVerifier.NetPosition[] memory ps) {
        ps = new FigaroBatchVerifier.NetPosition[](n);
        for (uint256 i = 0; i < n; i++) {
            ps[i] = FigaroBatchVerifier.NetPosition(address(token), address(uint160(seed + i)), 0, 1 ether);
        }
    }

    function _deposits(uint256 n, uint256 seed) internal returns (FigaroBatchVerifier.NetPosition[] memory ps) {
        ps = new FigaroBatchVerifier.NetPosition[](n);
        for (uint256 i = 0; i < n; i++) {
            address user = address(uint160(seed + i));
            token.mint(user, 10 ether);
            vm.prank(user);
            token.approve(address(verifier), type(uint256).max);
            ps[i] = FigaroBatchVerifier.NetPosition(address(token), user, 1 ether, 0);
        }
    }

    function _attestations(uint256 n, uint256 seed)
        internal
        view
        returns (FigaroBatchVerifier.BatchEventData memory ev)
    {
        ev.attestations = new FigaroBatchVerifier.AttestationData[](n);
        for (uint256 i = 0; i < n; i++) {
            ev.attestations[i] = FigaroBatchVerifier.AttestationData(
                keccak256(abi.encode("order", seed, i)),
                keccak256(abi.encode("process", seed, i)),
                seller,
                clauseKey,
                0,
                keccak256(abi.encode("content", seed, i))
            );
        }
    }

    // ── The measurements ──────────────────────────────────────────────

    /// @dev The settle call's calldata for an empty batch publishing `stream`.
    function _emptyBatchCalldata(bytes memory stream) internal returns (bytes memory) {
        (bytes32 prev, bytes32 next) = _advanceRoot();
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events = _noEvents();
        bytes memory pv = abi.encode(
            prev,
            next,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            _hashAttestations(events.attestations),
            uint64(block.timestamp),
            keccak256(stream)
        );
        return abi.encodeCall(verifier.settleBatch, (hex"", pv, positions, events, stream));
    }

    /// @dev The stream's execution, measured around a low-level call with the
    ///      calldata built beforehand: the callee's copy, keccak and memory
    ///      for the stream, and nothing of the caller's encoding.
    function _settleCallGas(bytes memory stream) internal returns (uint256) {
        bytes memory data = _emptyBatchCalldata(stream);
        vm.cool(address(verifier));
        vm.cool(address(sp1));
        vm.cool(address(token));
        uint256 before = gasleft();
        (bool ok,) = address(verifier).call(data);
        uint256 used = before - gasleft();
        require(ok, "settle reverted");
        return used;
    }

    // ── The operation stream's entries, packed as the guest packs them ──
    // (`prover/lib/src/operation_stream.rs`): a commit is `0x01 commitment
    // sig sig`, a resolution `0x02 processId sig count commitment*`; a
    // commitment is 252 packed bytes, a signature 65, a count a big-endian
    // uint16.

    function _packedCommitment(uint256 seed, bytes32 processId) internal view returns (bytes memory) {
        return abi.encodePacked(
            processId,
            address(uint160(0xB0B)),
            address(uint160(0x5E11 + seed)),
            address(token),
            uint256(1 ether),
            uint256(seed + 1) * 1 ether,
            keccak256(abi.encode("checkout", seed)),
            uint256(seed),
            uint256(4_000_000_000)
        );
    }

    function _signature(uint256 seed) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encode("r", seed)), keccak256(abi.encode("s", seed)), uint8(27));
    }

    function _commitEntries(uint256 n) internal view returns (bytes memory stream) {
        for (uint256 i = 0; i < n; i++) {
            stream = bytes.concat(
                stream, hex"01", _packedCommitment(i, bytes32(0)), _signature(2 * i), _signature(2 * i + 1)
            );
        }
    }

    function _resolveEntry(uint256 orders) internal view returns (bytes memory stream) {
        bytes32 processId = keccak256("process");
        stream = bytes.concat(hex"02", processId, _signature(999), bytes2(uint16(orders)));
        for (uint256 i = 0; i < orders; i++) {
            stream = bytes.concat(stream, _packedCommitment(i, processId));
        }
    }

    /// @dev `n` wallet-code attestation entries of `c` by its seller, each
    ///      carrying an authorization of `authWords` words. The seller's
    ///      account holds `AnswersYes`, which reads none of those bytes, so
    ///      the entries' work is the same at every length and what a longer
    ///      authorization adds is the stream's own cost and the verifier's
    ///      one copy of the bytes into the question.
    function _attestEntries(CommitmentTypes.Commitment memory c, uint256 n, uint256 authWords)
        internal
        pure
        returns (bytes memory stream)
    {
        bytes memory entry = _attestEntry(0, c, new bytes(authWords * 32));
        stream = new bytes(n * entry.length);
        for (uint256 i = 0; i < n; i++) {
            for (uint256 j = 0; j < entry.length; j++) {
                stream[i * entry.length + j] = entry[j];
            }
        }
    }

    /// @dev A word of the stream, by the authorization's length at a fixed
    ///      count of entries, and the quadratic memory term on a 64 KiB
    ///      stream. The figure stands a little above the word's own cost: it
    ///      carries the verifier's copy of the authorization into the
    ///      question it asks.
    function test_Gas_settleStreamWord() public {
        // The verifier's first settle writes `batchCount` from zero (a dearer
        // store); it is not the stream's cost, so one settle is spent first.
        _settleCallGas(hex"");
        uint256 g0 = _settleCallGas(hex"");
        CommitmentTypes.Commitment memory c = _walletOrder();
        vm.etch(c.seller, type(AnswersYes).runtimeCode);
        // The words: 8 entries with 1-word authorizations against 8 with 65.
        uint256 g8 = _settleCallGas(_attestEntries(c, 8, 1));
        uint256 g8wide = _settleCallGas(_attestEntries(c, 8, 65));
        uint256 perWord = (g8wide - g8) / (8 * 64);
        emit log_named_uint("settle_gas_per_stream_word", perWord);
        assertGe(perWord, 4, "a stream word dropped unexpectedly (verifier change?)");
        assertLe(perWord, SETTLE_GAS_PER_STREAM_WORD, "a stream word rose past its anchor (re-measure)");
        // The whole model on a 64 KiB stream: 8 entries with 250-word
        // authorizations.
        bytes memory big = _attestEntries(c, 8, 250);
        uint256 gBig = _settleCallGas(big);
        uint256 words = (big.length + 31) / 32;
        uint256 modeled = 8 * SETTLE_GAS_PER_STREAM_WALLET_CODE_ATTESTATION + words * SETTLE_GAS_PER_STREAM_WORD + words
            * words / SETTLE_STREAM_QUADRATIC_DIVISOR;
        emit log_named_uint("stream_64k_measured", gBig - g0);
        emit log_named_uint("stream_64k_modeled", modeled);
        assertLe(gBig - g0, modeled, "the stream's execution rose past the model (re-measure)");
    }

    /// @dev A commit entry beyond its bytes: the decode, the two hashes that
    ///      derive its ids, and the three events FigaroCore emits for a commit.
    function test_Gas_settleStreamCommit() public {
        _settleCallGas(hex"");
        uint256 g8 = _settleCallGas(_commitEntries(8));
        uint256 g16 = _settleCallGas(_commitEntries(16));
        uint256 wordsPer = uint256(383) * 8 / 32;
        uint256 marginal = (g16 - g8 - wordsPer * SETTLE_GAS_PER_STREAM_WORD) / 8;
        emit log_named_uint("settle_gas_per_stream_commit", marginal);
        assertGe(marginal, 2_000, "a stream commit dropped unexpectedly (verifier change?)");
        assertLe(marginal, SETTLE_GAS_PER_STREAM_COMMIT, "a stream commit rose past its anchor (re-measure)");
    }

    /// @dev A resolution entry: per resolved order the decode, one hash and
    ///      one event; per process the process event.
    function test_Gas_settleStreamResolution() public {
        _settleCallGas(hex"");
        uint256 g0 = _settleCallGas(hex"");
        uint256 g1 = _settleCallGas(_resolveEntry(1));
        uint256 g17 = _settleCallGas(_resolveEntry(17));
        uint256 perOrder = (g17 - g1 - (252 * 16 / 32) * SETTLE_GAS_PER_STREAM_WORD) / 16;
        uint256 words1 = (uint256(100) + 252 + 31) / 32;
        uint256 perProcess = g1 - g0 - perOrder - words1 * SETTLE_GAS_PER_STREAM_WORD;
        emit log_named_uint("settle_gas_per_stream_resolved_order", perOrder);
        emit log_named_uint("settle_gas_per_stream_resolution", perProcess);
        assertGe(perOrder, 1_000, "a resolved order dropped unexpectedly (verifier change?)");
        assertLe(perOrder, SETTLE_GAS_PER_STREAM_RESOLVED_ORDER, "a resolved order rose past its anchor (re-measure)");
        assertLe(perProcess, SETTLE_GAS_PER_STREAM_RESOLUTION, "a resolution rose past its anchor (re-measure)");
    }

    /// @dev The `0x04` entry for `orders` orders of the process `_resolveEntry`
    ///      names, carrying `authorization`.
    function _walletCodeEntry(uint256 orders, bytes memory authorization) internal view returns (bytes memory stream) {
        bytes32 processId = keccak256("process");
        stream = bytes.concat(
            hex"04", processId, bytes2(uint16(authorization.length)), authorization, bytes2(uint16(orders))
        );
        for (uint256 i = 0; i < orders; i++) {
            stream = bytes.concat(stream, _packedCommitment(i, processId));
        }
    }

    /// @dev A wallet-code resolution against the same resolution signed: the
    ///      authorization is as long as a signature, so the two streams differ
    ///      by the entry's length word alone and the difference is the check.
    function test_Gas_settleStreamWalletCodeCheck() public {
        _settleCallGas(hex"");
        bytes memory authorization = _signature(999);
        bytes32 digest = SigningTestHelper.typedDataHash(
            SigningTestHelper.domainOf(address(verifier)),
            keccak256(
                abi.encode(
                    keccak256("ResolveProcess(bytes32 processId,uint256 runningTotal)"),
                    keccak256("process"),
                    uint256(1 ether)
                )
            )
        );
        vm.etch(address(uint160(0xB0B)), type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(address(uint160(0xB0B))).approve(digest, authorization);
        uint256 signed = _settleCallGas(_resolveEntry(1));
        vm.cool(address(uint160(0xB0B)));
        uint256 byCode = _settleCallGas(_walletCodeEntry(1, authorization));
        uint256 marginal = byCode - signed;
        emit log_named_uint("settle_gas_per_stream_wallet_code_check", marginal);
        assertGe(marginal, 2_000, "a wallet-code check dropped unexpectedly (verifier change?)");
        assertLe(
            marginal, SETTLE_GAS_PER_STREAM_WALLET_CODE_CHECK, "a wallet-code check rose past its anchor (re-measure)"
        );
    }

    /// @dev A wallet-code attestation entry whose code validates it, against
    ///      an empty stream: the difference less the entry's words is the
    ///      check and the event.
    function test_Gas_settleStreamWalletCodeAttestation() public {
        _settleCallGas(hex"");
        uint256 g0 = _settleCallGas(hex"");
        CommitmentTypes.Commitment memory c = _walletOrder();
        bytes memory authorization = _signature(999);
        vm.etch(c.seller, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(c.seller).approve(_attestDigest(0, c), authorization);
        vm.cool(c.seller);
        bytes memory entry = _attestEntry(0, c, authorization);
        vm.recordLogs();
        uint256 g1 = _settleCallGas(entry);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 emitted;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == FigaroBatchVerifier.Attestation.selector) emitted++;
        }
        assertEq(emitted, 1, "the measured entry is validated and emitted");
        uint256 words = (entry.length + 31) / 32;
        uint256 marginal = g1 - g0 - words * SETTLE_GAS_PER_STREAM_WORD;
        emit log_named_uint("settle_gas_per_stream_wallet_code_attestation", marginal);
        assertGe(marginal, 2_000, "a wallet-code attestation dropped unexpectedly (verifier change?)");
        assertLe(
            marginal,
            SETTLE_GAS_PER_STREAM_WALLET_CODE_ATTESTATION,
            "a wallet-code attestation rose past its anchor (re-measure)"
        );
    }

    /// @dev A verifier's first batch sets `stateRoot` and `batchCount` from
    ///      zero; every later batch overwrites them. Both are measured: the
    ///      first is the dearer here, and on a chain that prices a storage
    ///      word set from zero apart (EIP-8037) it is dearer still.
    function test_Gas_settleFixedExecution() public {
        uint256 first = _settleExecGas(new FigaroBatchVerifier.NetPosition[](0), _noEvents());
        uint256 later = _settleExecGas(new FigaroBatchVerifier.NetPosition[](0), _noEvents());
        emit log_named_uint("settle_fixed_exec_gas", first);
        emit log_named_uint("settle_fixed_exec_gas_later_batch", later);
        assertLt(later, first, "a later batch writes no storage word from zero");
        assertLe(first, SETTLE_FIXED_EXEC_GAS, "the fixed execution cost rose past its anchor (re-measure)");
    }

    function test_Gas_settlePayoutPositionMarginal() public {
        uint256 g20 = _settleExecGas(_payouts(20, 0x10000), _noEvents());
        uint256 g70 = _settleExecGas(_payouts(70, 0x20000), _noEvents());
        uint256 marginal = (g70 - g20) / 50;
        emit log_named_uint("settle_payout_position_marginal", marginal);
        assertGe(marginal, 10_000, "a payout position dropped unexpectedly (verifier change?)");
        assertLe(marginal, SETTLE_GAS_PER_POSITION, "a payout position rose past its anchor (re-measure)");
    }

    function test_Gas_settleDepositPositionMarginal() public {
        uint256 g20 = _settleExecGas(_deposits(20, 0x30000), _noEvents());
        uint256 g70 = _settleExecGas(_deposits(70, 0x40000), _noEvents());
        uint256 marginal = (g70 - g20) / 50;
        emit log_named_uint("settle_deposit_position_marginal", marginal);
        assertGe(marginal, 5_000, "a deposit position dropped unexpectedly (verifier change?)");
        assertLe(marginal, SETTLE_GAS_PER_POSITION, "a deposit position rose past its anchor (re-measure)");
    }

    function test_Gas_settleAttestationMarginal() public {
        uint256 g20 = _settleExecGas(new FigaroBatchVerifier.NetPosition[](0), _attestations(20, 1));
        uint256 g70 = _settleExecGas(new FigaroBatchVerifier.NetPosition[](0), _attestations(70, 2));
        uint256 marginal = (g70 - g20) / 50;
        emit log_named_uint("settle_attestation_marginal", marginal);
        assertGe(marginal, 1_000, "an attestation event dropped unexpectedly (verifier change?)");
        assertLe(marginal, SETTLE_GAS_PER_ATTESTATION, "an attestation event rose past its anchor (re-measure)");
    }
}
