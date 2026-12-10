// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import "src/core/verifier/FigaroBatchVerifier.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/mocks/MockSP1Verifier.sol";
import "src/mocks/MockERC20.sol";
import {MockProcessDesignStake} from "test/helpers/MockProcessDesignStake.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import "src/rewards/UsageCounter.sol";
import "src/core/kernel/FigaroCore.sol";
import {MockERC1271Wallet} from "src/mocks/MockERC1271Wallet.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title The operation stream's cross-language lock, chain side
/// @notice `test/fixtures/operation-stream-vectors.json` is written by the
///         guest's encoder (`prover/lib/tests/operation_stream_vectors.rs`).
///         Each stream is fed to `settleBatch` under a proof the mock
///         accepts, and the verifier must emit, for every commit and resolve
///         entry, the events `FigaroCore` emits for the same commitment:
///         the same fields, and ids derived under THIS verifier's domain
///         (the one the batch's signatures were made under), and for every
///         attestation authorized by wallet code (`0x05`) the coordinator's
///         `Attestation` event, emitted only after the party's code, etched
///         as `MockERC1271Wallet`, validated the entry's bytes for the
///         digest the verifier derives. A byte the two readers disagree on
///         fails here or in the Rust test.
/// @dev The stream suite's state, setUp and helpers, with no test, so a suite that needs them (BatchVerifierStepsWriteNoStorageTest) inherits them without running this suite's tests again.
abstract contract OperationStreamVectorsFixture is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroBatchVerifier verifier;
    MockSP1Verifier sp1;
    UsageCounter counter;
    MembersRegistry members;
    FigaroCore core;
    MockERC20 token;

    string constant FIXTURE = "test/fixtures/operation-stream-vectors.json";
    bytes32 constant VKEY = bytes32(uint256(0xF16A20));
    /// @dev The deploy's period (`script/DeployBase.s.sol` `PERIOD`), from a genesis of 0.
    uint64 constant PERIOD_END = 365 days / 2;
    bytes32 nextRoot = keccak256("stream-root-0");

    function setUp() public {
        sp1 = new MockSP1Verifier();
        core = new FigaroCore();
        members = new MembersRegistry(0, 0);
        uint64[] memory periods = new uint64[](1);
        periods[0] = PERIOD_END;
        MockProcessDesignStake stakeGate = new MockProcessDesignStake();
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        counter = new UsageCounter(address(core), address(members), address(stakeGate), predicted, 0, 0, periods[0]);
        verifier = new FigaroBatchVerifier(address(sp1), VKEY, address(counter));
        vm.warp(PERIOD_END - 1000);
        token = new MockERC20("Mock", "MOCK");
    }

    // ── The ids FigaroCore derives, under the verifier's domain ──────

    function _ids(CommitmentTypes.Commitment memory c) internal view returns (bytes32 orderHash, bytes32 processId) {
        bytes32 structHash = c.hashStruct();
        processId = c.processId == bytes32(0)
            ? SigningTestHelper.typedDataHash(SigningTestHelper.domainOf(address(verifier)), structHash)
            : c.processId;
        orderHash = keccak256(abi.encodePacked(processId, structHash));
    }

    function _commitment(string memory json, string memory at)
        internal
        pure
        returns (CommitmentTypes.Commitment memory c)
    {
        c.processId = vm.parseJsonBytes32(json, string.concat(at, ".processId"));
        c.buyer = vm.parseJsonAddress(json, string.concat(at, ".buyer"));
        c.seller = vm.parseJsonAddress(json, string.concat(at, ".seller"));
        c.token = vm.parseJsonAddress(json, string.concat(at, ".token"));
        c.payment = _uint(json, string.concat(at, ".payment"));
        c.runningTotal = _uint(json, string.concat(at, ".runningTotal"));
        c.checkoutHash = vm.parseJsonBytes32(json, string.concat(at, ".checkoutHash"));
        c.salt = _uint(json, string.concat(at, ".salt"));
        c.commitDeadline = _uint(json, string.concat(at, ".commitDeadline"));
    }

    /// @dev The fixture writes numbers as decimal strings (a uint256 does not
    ///      fit JSON's number).
    function _uint(string memory json, string memory at) internal pure returns (uint256) {
        return vm.parseUint(vm.parseJsonString(json, at));
    }

    function _settle(bytes memory stream) internal {
        bytes32 prev = verifier.stateRoot();
        nextRoot = keccak256(abi.encode(nextRoot));
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        FigaroBatchVerifier.BatchUsageData memory usage;
        usage.uses = new IUsageCounter.BatchUse[](0);
        bytes memory pv = abi.encode(
            prev,
            nextRoot,
            uint64(block.chainid),
            address(verifier),
            keccak256(""),
            keccak256(""),
            keccak256(abi.encodePacked(uint8(0), bytes32(0), uint64(0))),
            uint64(block.timestamp),
            keccak256(stream)
        );
        verifier.settleBatch(hex"", pv, positions, events, usage, stream);
    }

    function _expectCommitted(CommitmentTypes.Commitment memory c) internal {
        (bytes32 orderHash, bytes32 processId) = _ids(c);
        // `FigaroCore.commit`'s order: `OrderCommitted`, then `OrderSeller`.
        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.OrderCommitted(
            orderHash,
            processId,
            c.buyer,
            c.seller,
            c.token,
            c.payment,
            c.runningTotal,
            c.checkoutHash,
            c.salt,
            c.commitDeadline
        );
        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.OrderSeller(orderHash, c.seller);
    }

    function _expectResolved(bytes32 processId, CommitmentTypes.Commitment memory c) internal {
        bytes32 orderHash = keccak256(abi.encodePacked(processId, c.hashStruct()));
        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.OrderResolved(orderHash, processId, c.runningTotal * 2 + c.payment, c.payment);
    }

    function _kindIs(string memory json, string memory eb, string memory kind) internal pure returns (bool) {
        return keccak256(bytes(vm.parseJsonString(json, string.concat(eb, ".kind")))) == keccak256(bytes(kind));
    }

    /// @dev Etch and approve the code of every party a fixture stream's
    ///      entries name as authorizing by wallet code: each wallet-code
    ///      resolve's buyer and each wallet-code attestation's party. Set
    ///      before any expectation, since an expectation binds the next call.
    ///      Returns the stream's entry count.
    function _approveFixtureWalletCode(string memory json, string memory sb) internal returns (uint256 entries) {
        entries = vm.parseJsonUint(json, string.concat(sb, ".entryCount"));
        for (uint256 e = 0; e < entries; e++) {
            string memory eb = string.concat(sb, ".entries[", vm.toString(e), "]");
            if (_kindIs(json, eb, "resolveByWalletCode")) {
                _approveWalletCode(json, eb);
            } else if (_kindIs(json, eb, "attestByWalletCode")) {
                (, address party, bytes32 digest) = _fixtureAttestation(json, eb);
                vm.etch(party, type(MockERC1271Wallet).runtimeCode);
                MockERC1271Wallet(party).approve(digest, vm.parseJsonBytes(json, string.concat(eb, ".authorization")));
            }
        }
    }

    /// @dev A fixture `0x05` entry's target, its party (the role's) and the
    ///      `AttestSeller` / `AttestBuyer` digest under the verifier's domain.
    function _fixtureAttestation(string memory json, string memory eb)
        internal
        view
        returns (CommitmentTypes.Commitment memory c, address party, bytes32 digest)
    {
        c = _commitment(json, string.concat(eb, ".target"));
        bool asSeller = keccak256(bytes(vm.parseJsonString(json, string.concat(eb, ".role")))) == keccak256("seller");
        party = asSeller ? c.seller : c.buyer;
        (bytes32 orderHash, bytes32 processId) = _ids(c);
        digest = _attestDigest(
            asSeller,
            orderHash,
            processId,
            vm.parseJsonBytes32(json, string.concat(eb, ".clauseId")),
            uint8(vm.parseJsonUint(json, string.concat(eb, ".stage"))),
            vm.parseJsonBytes32(json, string.concat(eb, ".contentRef"))
        );
    }

    function _expectFixtureAttestation(string memory json, string memory eb) internal {
        (CommitmentTypes.Commitment memory c, address party,) = _fixtureAttestation(json, eb);
        (bytes32 orderHash, bytes32 processId) = _ids(c);
        vm.expectEmit(true, true, true, true, address(verifier));
        emit FigaroBatchVerifier.Attestation(
            orderHash,
            processId,
            party,
            vm.parseJsonBytes32(json, string.concat(eb, ".clauseId")),
            uint8(vm.parseJsonUint(json, string.concat(eb, ".stage"))),
            vm.parseJsonBytes32(json, string.concat(eb, ".contentRef"))
        );
    }

    /// @dev The digest a party's code validates for a wallet-code attestation:
    ///      `AttestSeller` or `AttestBuyer` under the verifier's domain.
    function _attestDigest(
        bool asSeller,
        bytes32 orderHash,
        bytes32 processId,
        bytes32 clauseId,
        uint8 stage,
        bytes32 contentRef
    ) internal view returns (bytes32) {
        bytes32 structHash = asSeller
            ? keccak256(
                abi.encode(
                    keccak256("AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)"),
                    orderHash,
                    clauseId,
                    stage,
                    contentRef
                )
            )
            : keccak256(
                abi.encode(
                    keccak256(
                        "AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)"
                    ),
                    processId,
                    orderHash,
                    clauseId,
                    stage,
                    contentRef
                )
            );
        return SigningTestHelper.typedDataHash(SigningTestHelper.domainOf(address(verifier)), structHash);
    }

    /// @dev `ResolveProcess` over the entry's process and the sum of its listed
    ///      payments, under the verifier's domain, approved by mock code
    ///      etched at the listed orders' buyer.
    function _approveWalletCode(string memory json, string memory eb) internal {
        bytes32 processId = vm.parseJsonBytes32(json, string.concat(eb, ".processId"));
        address buyer = vm.parseJsonAddress(json, string.concat(eb, ".commitments[0].buyer"));
        uint256 runningTotal;
        for (uint256 i = 0; vm.keyExistsJson(json, string.concat(eb, ".commitments[", vm.toString(i), "]")); i++) {
            runningTotal += _uint(json, string.concat(eb, ".commitments[", vm.toString(i), "].payment"));
        }
        bytes32 digest = _resolveDigest(processId, runningTotal);
        vm.etch(buyer, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(buyer).approve(digest, vm.parseJsonBytes(json, string.concat(eb, ".authorization")));
    }

    function _settleCalldata(bytes32 prev, bytes32 next, bytes memory stream) internal view returns (bytes memory) {
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        FigaroBatchVerifier.BatchUsageData memory usage;
        usage.uses = new IUsageCounter.BatchUse[](0);
        bytes memory pv = abi.encode(
            prev,
            next,
            uint64(block.chainid),
            address(verifier),
            keccak256(""),
            keccak256(""),
            keccak256(abi.encodePacked(uint8(0), bytes32(0), uint64(0))),
            uint64(block.timestamp),
            keccak256(stream)
        );
        return abi.encodeCall(verifier.settleBatch, (hex"", pv, positions, events, usage, stream));
    }

    // ── The stream walk over generated streams ─────────────────────────
    //
    // The vectors above are the guest's encoder's bytes; these streams are
    // drawn from a fuzzed seed, in the format of `prover/lib/src/operation_stream.rs`:
    // zero to six commits and resolves (`0x01`, `0x02`, `0x04`), then zero to
    // three wallet-code attestations (`0x05`), then zero to four usage claims
    // (`0x03`), each a first order's (flag 0x01, with a proof of zero to four
    // words) or another order's (flag 0x00). Each one
    // goes through `settleBatch`, so the verifier's walk reads it twice: at
    // step 4 and at step 6.

    /// @dev One draw from the seed: a word for each `(seed, tag, i)`.
    function _draw(uint256 seed, bytes32 tag, uint256 i) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(seed, tag, i)));
    }

    /// @dev A commitment from the draw `h`. Its payment and expected cumulative
    ///      value stay below 2^128, so a resolve's listed payments sum without
    ///      overflow.
    function _drawCommitment(uint256 h, address buyer) internal pure returns (CommitmentTypes.Commitment memory c) {
        c.processId = h % 4 == 0 ? bytes32(0) : keccak256(abi.encode(h, 0));
        c.buyer = buyer;
        c.seller = address(uint160(uint256(keccak256(abi.encode(h, 2)))));
        c.token = address(uint160(uint256(keccak256(abi.encode(h, 3)))));
        c.payment = uint128(uint256(keccak256(abi.encode(h, 4))));
        c.runningTotal = uint128(uint256(keccak256(abi.encode(h, 5))));
        c.checkoutHash = keccak256(abi.encode(h, 6));
        c.salt = uint256(keccak256(abi.encode(h, 7)));
        c.commitDeadline = uint256(keccak256(abi.encode(h, 8)));
    }

    /// @dev A 65-byte signature `r ‖ s ‖ v` drawn from `(h, who)`; the walk
    ///      reads none of it.
    function _signature(uint256 h, bytes32 who) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encode(h, who, "r")), keccak256(abi.encode(h, who, "s")), uint8(h >> 40));
    }

    /// @dev `n` words from the draw `h`, count-prefixed.
    function _packWords(uint256 h, uint256 n) internal pure returns (bytes memory w) {
        w = abi.encodePacked(uint16(n));
        for (uint256 i = 0; i < n; i++) {
            w = bytes.concat(w, keccak256(abi.encode(h, "word", i)));
        }
    }

    /// @dev Generate the stream of `seed` and the offset where each entry ends.
    ///      With `expect` false, the code of every wallet-code resolve's buyer
    ///      and of every wallet-code attestation's party is etched to validate
    ///      the entry's bytes; with `expect` true, the events the walk must
    ///      emit are expected: each wallet-code attestation's `Attestation`
    ///      (step 4), then the Core's events (step 6), each in stream order.
    function _generate(uint256 seed, bool expect) internal returns (bytes memory s, uint256[] memory ends) {
        uint256 ops = seed % 7;
        uint256 atts = (seed >> 8) % 4;
        uint256 claims = (seed >> 16) % 5;
        ends = new uint256[](ops + atts + claims);
        // Step 4 emits before step 6, so the attestations are expected first.
        for (uint256 i = 0; expect && i < atts; i++) {
            _attestationEntry(_draw(seed, "attestation", i), true, false);
        }
        for (uint256 i = 0; i < ops; i++) {
            uint256 h = _draw(seed, "op", i);
            if (h % 3 == 0) {
                CommitmentTypes.Commitment memory c = _drawCommitment(h, address(uint160(h >> 96)));
                s = bytes.concat(
                    s, hex"01", SigningTestHelper.packCommitment(c), _signature(h, "buyer"), _signature(h, "seller")
                );
                if (expect) _expectCommitted(c);
            } else {
                s = bytes.concat(s, _resolveEntry(h, h % 3 == 2, expect));
            }
            ends[i] = s.length;
        }
        for (uint256 i = 0; i < atts; i++) {
            s = bytes.concat(s, _attestationEntry(_draw(seed, "attestation", i), false, !expect));
            ends[ops + i] = s.length;
        }
        for (uint256 i = 0; i < claims; i++) {
            uint256 h = _draw(seed, "claim", i);
            uint256 flag = h % 2;
            bytes memory claim = abi.encodePacked(
                hex"03", SigningTestHelper.packCommitment(_drawCommitment(h, address(uint160(h >> 96)))), uint8(flag)
            );
            if (flag == 1) {
                claim = bytes.concat(
                    claim,
                    keccak256(abi.encode(h, "agreement")),
                    keccak256(abi.encode(h, "process-design")),
                    _packWords(h, (h >> 8) % 5)
                );
            }
            s = bytes.concat(s, claim);
            ends[ops + atts + i] = s.length;
        }
    }

    /// @dev A wallet-code attestation (`0x05`) from the draw `h`, by the
    ///      order's seller or its buyer. With `expect` true its `Attestation`
    ///      is expected; with `validate` true the party's code is etched to
    ///      validate the entry's bytes for the role's digest.
    function _attestationEntry(uint256 h, bool expect, bool validate) internal returns (bytes memory e) {
        CommitmentTypes.Commitment memory c = _drawCommitment(h, address(uint160(h >> 96)));
        bool asSeller = h % 2 == 0;
        address party = asSeller ? c.seller : c.buyer;
        bytes32 clauseId = keccak256(abi.encode(h, "clause"));
        uint8 stage = uint8(h >> 8);
        bytes32 contentRef = keccak256(abi.encode(h, "content"));
        bytes memory authorization = _authorization(h);
        (bytes32 orderHash, bytes32 processId) = _ids(c);
        if (expect) {
            vm.expectEmit(true, true, true, true, address(verifier));
            emit FigaroBatchVerifier.Attestation(orderHash, processId, party, clauseId, stage, contentRef);
        }
        if (validate) {
            vm.etch(party, type(MockERC1271Wallet).runtimeCode);
            MockERC1271Wallet(party)
                .approve(_attestDigest(asSeller, orderHash, processId, clauseId, stage, contentRef), authorization);
        }
        return bytes.concat(
            abi.encodePacked(hex"05", uint8(asSeller ? 0 : 1), SigningTestHelper.packCommitment(c)),
            abi.encodePacked(clauseId, stage, contentRef),
            abi.encodePacked(uint16(authorization.length), authorization)
        );
    }

    /// @dev Authorization bytes of 0, 1, 17 or 300 bytes from the draw `h`.
    function _authorization(uint256 h) internal pure returns (bytes memory a) {
        uint256[4] memory lengths = [uint256(0), 1, 17, 300];
        a = new bytes(lengths[(h >> 32) % 4]);
        for (uint256 i = 0; i < a.length; i++) {
            a[i] = bytes1(uint8(uint256(keccak256(abi.encode(h, "auth", i)))));
        }
    }

    /// @dev A signed resolve (`0x02`) or a wallet-code resolve (`0x04`), each
    ///      listing one to three orders, from the draw `h`, every listed
    ///      order its process's buyer's. No resolve lists no order: the proof
    ///      program refuses one (`prover/lib/src/kernel.rs`), so no stream a
    ///      proof commits carries it.
    function _resolveEntry(uint256 h, bool byWalletCode, bool expect) internal returns (bytes memory e) {
        bytes32 processId = keccak256(abi.encode(h, "process"));
        address buyer = address(uint160(uint256(keccak256(abi.encode(h, "buyer")))));
        uint256 count = 1 + (h >> 8) % 3;
        bytes memory listed;
        uint256 sum;
        for (uint256 j = 0; j < count; j++) {
            CommitmentTypes.Commitment memory c = _drawCommitment(uint256(keccak256(abi.encode(h, "listed", j))), buyer);
            listed = bytes.concat(listed, SigningTestHelper.packCommitment(c));
            sum += c.payment;
            if (expect) _expectResolved(processId, c);
        }
        if (expect) {
            vm.expectEmit(true, true, true, true, address(verifier));
            emit FigaroBatchVerifier.ProcessResolved(processId, count == 0 ? address(0) : buyer, count);
        }
        if (!byWalletCode) {
            return bytes.concat(hex"02", processId, _signature(h, "resolve"), abi.encodePacked(uint16(count)), listed);
        }
        bytes memory authorization = _authorization(h);
        if (!expect) {
            vm.etch(buyer, type(MockERC1271Wallet).runtimeCode);
            MockERC1271Wallet(buyer).approve(_resolveDigest(processId, sum), authorization);
        }
        return bytes.concat(
            hex"04",
            processId,
            abi.encodePacked(uint16(authorization.length)),
            authorization,
            abi.encodePacked(uint16(count)),
            listed
        );
    }

    function _resolveDigest(bytes32 processId, uint256 runningTotal) internal view returns (bytes32) {
        return SigningTestHelper.typedDataHash(
            SigningTestHelper.domainOf(address(verifier)),
            keccak256(
                abi.encode(keccak256("ResolveProcess(bytes32 processId,uint256 runningTotal)"), processId, runningTotal)
            )
        );
    }

    /// @dev One first order's usage claim, whole: the order, the flag, the
    ///      agreement and the process design, then a proof of two words.
    ///      `tag` and `flag` are the two bytes the walk branches on.
    function _firstOrderClaimShape(uint8 tag, uint8 flag) internal pure returns (bytes memory) {
        uint256 h = uint256(keccak256("one-claim"));
        return bytes.concat(
            abi.encodePacked(
                tag,
                SigningTestHelper.packCommitment(_drawCommitment(h, address(uint160(h >> 96)))),
                flag,
                keccak256(abi.encode(h, "agreement")),
                keccak256(abi.encode(h, "process-design"))
            ),
            _packWords(h, 2)
        );
    }

    function _lands(bytes memory stream) internal returns (bool ok, bytes4 reason) {
        bytes memory ret;
        (ok, ret) = address(verifier).call(_settleCalldata(verifier.stateRoot(), keccak256("one-claim-root"), stream));
        reason = bytes4(ret);
    }

    /// @dev Require `stream` refused with exactly `MalformedOperationStream()`.
    function _refused(bytes memory stream, string memory what) internal {
        (bool ok, bytes memory reason) =
            address(verifier).call(_settleCalldata(verifier.stateRoot(), keccak256("refused-root"), stream));
        assertFalse(ok, string.concat(what, ": never lands"));
        assertEq(
            reason,
            abi.encodeWithSelector(FigaroBatchVerifier.MalformedOperationStream.selector),
            string.concat(what, ": refused as malformed, by its own check")
        );
    }

    /// @dev `b` without its last `k` bytes.
    function _short(bytes memory b, uint256 k) internal pure returns (bytes memory out) {
        out = new bytes(b.length - k);
        for (uint256 i = 0; i < out.length; i++) {
            out[i] = b[i];
        }
    }
}

contract OperationStreamVectorsTest is OperationStreamVectorsFixture {
    function test_everyStreamEmitsTheCoreEventsForItsEntries() public {
        string memory json = vm.readFile(FIXTURE);
        uint256 streams = vm.parseJsonUint(json, ".streamCount");
        assertGt(streams, 0, "the fixture carries streams");
        for (uint256 s = 0; s < streams; s++) {
            string memory sb = string.concat(".streams[", vm.toString(s), "]");
            bytes memory stream = vm.parseJsonBytes(json, string.concat(sb, ".stream"));
            uint256 entries = _approveFixtureWalletCode(json, sb);
            // Step 4 emits each wallet-code attestation's `Attestation` before
            // step 6 emits the Core's events, so those are expected first.
            for (uint256 e = 0; e < entries; e++) {
                string memory eb = string.concat(sb, ".entries[", vm.toString(e), "]");
                if (_kindIs(json, eb, "attestByWalletCode")) _expectFixtureAttestation(json, eb);
            }
            for (uint256 e = 0; e < entries; e++) {
                string memory eb = string.concat(sb, ".entries[", vm.toString(e), "]");
                if (_kindIs(json, eb, "attestByWalletCode")) continue;
                if (_kindIs(json, eb, "commit")) {
                    _expectCommitted(_commitment(json, string.concat(eb, ".commitment")));
                } else {
                    bytes32 processId = vm.parseJsonBytes32(json, string.concat(eb, ".processId"));
                    uint256 count = 0;
                    address buyer;
                    while (vm.keyExistsJson(json, string.concat(eb, ".commitments[", vm.toString(count), "]"))) {
                        CommitmentTypes.Commitment memory c =
                            _commitment(json, string.concat(eb, ".commitments[", vm.toString(count), "]"));
                        _expectResolved(processId, c);
                        buyer = c.buyer;
                        count++;
                    }
                    vm.expectEmit(true, true, true, true, address(verifier));
                    emit FigaroBatchVerifier.ProcessResolved(processId, buyer, count);
                }
            }
            _settle(stream);
            assertEq(
                verifier.stateRoot(),
                nextRoot,
                string.concat("stream landed: ", vm.parseJsonString(json, string.concat(sb, ".name")))
            );
        }
    }

    function test_theStreamIsInTheLogsWhateverTheCallPath() public {
        // A batch submitted through another contract: the stream is in this
        // verifier's logs all the same, so a rebuild reads no call trace.
        string memory json = vm.readFile(FIXTURE);
        bytes memory stream = vm.parseJsonBytes(json, ".streams[1].stream");
        Forwarder fwd = new Forwarder();
        bytes32 prev = verifier.stateRoot();
        bytes32 next = keccak256("via-forwarder");
        bytes memory data = _settleCalldata(prev, next, stream);
        vm.recordLogs();
        fwd.forward(address(verifier), data);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (
                logs[i].emitter == address(verifier)
                    && logs[i].topics[0] == FigaroBatchVerifier.BatchOperations.selector
            ) {
                (uint64 ts, uint8 period, bytes32 leaf, bytes memory ops) =
                    abi.decode(logs[i].data, (uint64, uint8, bytes32, bytes));
                assertEq(ts, uint64(block.timestamp), "the clock the guest checked");
                assertEq(period, 0);
                assertEq(leaf, bytes32(0));
                assertEq(keccak256(ops), keccak256(stream), "the logged stream is the bound one");
                found = true;
            }
        }
        assertTrue(found, "the verifier logs the stream");
        assertEq(verifier.stateRoot(), next);
    }

    function test_aStreamWhoseHashThePublicValuesDoNotBindIsRefused() public {
        string memory json = vm.readFile(FIXTURE);
        bytes memory stream = vm.parseJsonBytes(json, ".streams[0].stream");
        bytes memory other = bytes.concat(stream, hex"00");
        bytes32 prev = verifier.stateRoot();
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](0);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
        FigaroBatchVerifier.BatchUsageData memory usage;
        usage.uses = new IUsageCounter.BatchUse[](0);
        bytes memory pv = abi.encode(
            prev,
            keccak256("next"),
            uint64(block.chainid),
            address(verifier),
            keccak256(""),
            keccak256(""),
            keccak256(abi.encodePacked(uint8(0), bytes32(0), uint64(0))),
            uint64(block.timestamp),
            keccak256(stream)
        );
        vm.expectRevert(FigaroBatchVerifier.OperationsHashMismatch.selector);
        verifier.settleBatch(hex"", pv, positions, events, usage, other);
    }

    /// Every generated stream lands, and the walk emits the `Attestation` of
    /// each wallet-code attestation and the Core's events for each commit and
    /// resolve entry, in stream order, with the ids derived under this
    /// verifier's domain.
    function testFuzz_everyGeneratedStreamLandsAndEmitsItsEntries(uint256 seed) public {
        (bytes memory stream,) = _generate(seed, false);
        _generate(seed, true);
        _settle(stream);
        assertEq(verifier.stateRoot(), nextRoot, "the generated stream landed");
    }

    /// A generated stream cut inside any entry is refused by name
    /// (`MalformedOperationStream`), the proof committing the cut bytes.
    function testFuzz_aGeneratedStreamCutInsideAnEntryIsRefused(uint256 seed, uint256 cut) public {
        (bytes memory stream, uint256[] memory ends) = _generate(seed, false);
        vm.assume(stream.length > 1);
        cut = bound(cut, 1, stream.length - 1);
        for (uint256 i = 0; i < ends.length; i++) {
            // A cut on an entry's end is a whole stream; one byte on is
            // inside the next entry, which is at least two bytes long.
            if (ends[i] == cut) cut += 1;
        }
        bytes memory prefix = new bytes(cut);
        for (uint256 i = 0; i < cut; i++) {
            prefix[i] = stream[i];
        }
        (bool ok, bytes memory reason) =
            address(verifier).call(_settleCalldata(verifier.stateRoot(), keccak256("cut"), prefix));
        assertFalse(ok, "a cut stream never lands");
        assertEq(bytes4(reason), FigaroBatchVerifier.MalformedOperationStream.selector, "refused as malformed");
    }

    /// The generated streams meet every entry kind: a first order's claim,
    /// another order's claim, and a first order's claim carrying a non-empty
    /// proof among them.
    function test_theGeneratedStreamsMeetEveryEntryKind() public {
        uint256[7] memory seen;
        for (uint256 seed = 0; seed < 64; seed++) {
            (bytes memory s, uint256[] memory ends) = _generate(uint256(keccak256(abi.encode(seed))), false);
            uint256 start = 0;
            for (uint256 i = 0; i < ends.length; i++) {
                uint8 tag = uint8(s[start]);
                if (tag == 0x03) {
                    uint8 flag = uint8(s[start + 1 + 252]);
                    seen[4 + flag]++;
                    if (flag == 1) {
                        // The proof's count follows the agreement and the process design.
                        uint256 proofAt = start + 1 + 252 + 1 + 64;
                        if ((uint256(uint8(s[proofAt])) << 8 | uint8(s[proofAt + 1])) > 0) seen[6]++;
                    }
                } else {
                    seen[tag == 0x01 ? 0 : tag == 0x02 ? 1 : tag == 0x04 ? 2 : 3]++;
                }
                start = ends[i];
            }
        }
        string[7] memory names = [
            "commit",
            "signed resolve",
            "wallet-code resolve",
            "wallet-code attestation",
            "another order's claim (flag 0)",
            "a first order's claim (flag 1)",
            "a first order's claim with a proof"
        ];
        for (uint256 i = 0; i < 7; i++) {
            assertGt(seen[i], 0, names[i]);
        }
    }

    function test_theGenesisRootIsTheEmptyStatesAndNeverSupplied() public view {
        // The guest's state tree over no entries (`prover/lib/src/state_tree.rs`).
        assertEq(verifier.genesisRoot(), bytes32(0));
        assertEq(verifier.stateRoot(), verifier.genesisRoot());
    }

    function test_aVerifierWithoutACircuitHashIsRefused() public {
        // The gateway's shape: a contract with code but no VERIFIER_HASH().
        vm.expectRevert(FigaroBatchVerifier.VerifierNotPinned.selector);
        new FigaroBatchVerifier(address(token), VKEY, address(counter));
    }

    function test_aVerifierWhoseCircuitHashIsZeroIsRefused() public {
        // It answers VERIFIER_HASH(), so the call succeeds; the zero names no circuit.
        address zeroHash = address(new ZeroHashVerifier());
        vm.expectRevert(FigaroBatchVerifier.VerifierNotPinned.selector);
        new FigaroBatchVerifier(zeroHash, VKEY, address(counter));
    }

    /// An entry whose bytes are a whole usage claim lands under the claim's
    /// tag, and is refused by name under a tag the format does not define:
    /// the walk's last branch is the claim's alone, never a catch-all.
    function test_aWholeUsageClaimUnderAnUnknownTagIsRefused() public {
        uint256 snapshot = vm.snapshotState();
        (bool ok,) = _lands(_firstOrderClaimShape(0x03, 1));
        assertTrue(ok, "the claim lands under its own tag");
        vm.revertToState(snapshot);

        for (uint256 tag = 6; tag < 256; tag += 83) {
            (bool landed, bytes4 reason) = _lands(_firstOrderClaimShape(uint8(tag), 1));
            assertFalse(landed, "an unknown tag never lands");
            assertEq(reason, FigaroBatchVerifier.MalformedOperationStream.selector, "refused as malformed");
        }
        (bool zeroTag, bytes4 zeroReason) = _lands(_firstOrderClaimShape(0x00, 1));
        assertFalse(zeroTag, "the zero tag never lands");
        assertEq(zeroReason, FigaroBatchVerifier.MalformedOperationStream.selector, "refused as malformed");
    }

    /// A first order's claim lands under flag 0x01, and is refused by name
    /// under a flag beyond the two, whatever follows it.
    function test_aUsageClaimWithAnUnknownFlagIsRefused() public {
        uint256 snapshot = vm.snapshotState();
        (bool ok,) = _lands(_firstOrderClaimShape(0x03, 1));
        assertTrue(ok, "the claim lands under flag 0x01");
        vm.revertToState(snapshot);

        for (uint256 flag = 2; flag < 256; flag += 84) {
            (bool landed, bytes4 reason) = _lands(_firstOrderClaimShape(0x03, uint8(flag)));
            assertFalse(landed, "a flag beyond the two never lands");
            assertEq(reason, FigaroBatchVerifier.MalformedOperationStream.selector, "refused as malformed");
        }

        // The flag's own check, with nothing after it: a claim whose flag is
        // beyond the two and that ends the stream is refused by the flag
        // check alone, since read as another order's claim (flag 0x00) it
        // would end exactly at the stream's end.
        uint256 h = uint256(keccak256("one-claim"));
        bytes memory order = SigningTestHelper.packCommitment(_drawCommitment(h, address(uint160(h >> 96))));
        (bool flagZero,) = _lands(abi.encodePacked(hex"03", order, uint8(0)));
        assertTrue(flagZero, "the control: another order's claim with flag 0x00 lands");
        vm.revertToState(snapshot);
        _refused(abi.encodePacked(hex"03", order, uint8(2)), "a last claim with flag 0x02");
    }

    /// Each kind of entry cut short, or with a count its bytes do not hold,
    /// is refused by name, deterministically: one case for each of the
    /// walk's length checks, so a check removed lets its case through or
    /// fail for another reason. The fuzz above reaches them only by draw.
    function test_eachCutEntryIsRefusedByItsOwnLengthCheck() public {
        uint256 h = uint256(keccak256("cut-entries"));
        address buyer = address(uint160(uint256(keccak256(abi.encode(h, "buyer")))));
        CommitmentTypes.Commitment memory c = _drawCommitment(h, buyer);
        bytes memory order = SigningTestHelper.packCommitment(c);
        bytes memory sig = _signature(h, "sig");
        bytes32 processId = keccak256(abi.encode(h, "process"));
        bytes memory auth = _authorization(h | (uint256(3) << 32)); // 300 bytes

        // 0x01: a commit one byte short of its seller's signature.
        _refused(_short(bytes.concat(hex"01", order, sig, sig), 1), "a commit cut in its signature");
        // 0x01: a commit cut before its deadline, which would otherwise read
        // as zero and be refused as expired: the length is checked first.
        _refused(_short(bytes.concat(hex"01", order, sig, sig), 200), "a commit cut before its deadline");
        // 0x02: a signed resolve listing two orders, one byte short.
        _refused(
            _short(bytes.concat(hex"02", processId, sig, abi.encodePacked(uint16(2)), order, order), 1),
            "a signed resolve cut in its last order"
        );
        // 0x03: a claim that ends before its flag.
        _refused(bytes.concat(hex"03", order), "a claim cut before its flag");
        // 0x03: a first order's claim whose proof counts two words and holds one.
        _refused(
            bytes.concat(
                hex"03",
                order,
                hex"01",
                keccak256("agreement"),
                keccak256("process-design"),
                abi.encodePacked(uint16(2)),
                keccak256("one word")
            ),
            "a claim whose proof is cut"
        );
        // 0x04: an authorization longer than the bytes that follow it.
        _refused(
            bytes.concat(hex"04", processId, abi.encodePacked(uint16(auth.length)), _short(auth, 200)),
            "a wallet-code resolve cut in its authorization"
        );
        // 0x04: whole, but listing no order.
        _refused(
            bytes.concat(hex"04", processId, abi.encodePacked(uint16(auth.length)), auth, abi.encodePacked(uint16(0))),
            "a wallet-code resolve listing no order"
        );
        // 0x04: a count of two over one listed order.
        _refused(
            bytes.concat(
                hex"04", processId, abi.encodePacked(uint16(auth.length)), auth, abi.encodePacked(uint16(2)), order
            ),
            "a wallet-code resolve listing fewer orders than its count"
        );
        // 0x05: an attestation whose authorization runs past the stream.
        _refused(
            _short(
                bytes.concat(
                    abi.encodePacked(hex"05", uint8(0), order),
                    abi.encodePacked(keccak256("clause"), uint8(1), keccak256("content")),
                    abi.encodePacked(uint16(auth.length), auth)
                ),
                1
            ),
            "a wallet-code attestation cut in its authorization"
        );
        // 0x05: a role beyond the seller's and the buyer's.
        _refused(
            bytes.concat(
                abi.encodePacked(hex"05", uint8(2), order),
                abi.encodePacked(keccak256("clause"), uint8(1), keccak256("content")),
                abi.encodePacked(uint16(auth.length), auth)
            ),
            "a wallet-code attestation under a third role"
        );
    }

    /// The wallet-code resolve that lists no order is refused whatever the
    /// buyer's code would answer: the control lands the same entry listing
    /// one order, its buyer's code validating it.
    function test_aWalletCodeResolveListingNoOrderIsRefused_theSameEntryWithOneLands() public {
        uint256 h = uint256(keccak256("zero-order-resolve"));
        bytes32 processId = keccak256(abi.encode(h, "process"));
        address buyer = address(uint160(uint256(keccak256(abi.encode(h, "buyer")))));
        CommitmentTypes.Commitment memory c = _drawCommitment(h, buyer);
        bytes memory auth = _authorization(h | (uint256(2) << 32)); // 17 bytes
        vm.etch(buyer, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(buyer).approve(_resolveDigest(processId, c.payment), auth);

        uint256 snapshot = vm.snapshotState();
        bytes memory one = bytes.concat(
            hex"04",
            processId,
            abi.encodePacked(uint16(auth.length)),
            auth,
            abi.encodePacked(uint16(1)),
            SigningTestHelper.packCommitment(c)
        );
        (bool ok,) = _lands(one);
        assertTrue(ok, "the control: listing one order, the entry lands");
        vm.revertToState(snapshot);

        _refused(
            bytes.concat(hex"04", processId, abi.encodePacked(uint16(auth.length)), auth, abi.encodePacked(uint16(0))),
            "a wallet-code resolve listing no order"
        );
    }
}

/// @dev A contract that answers `VERIFIER_HASH()` with zero: it names no circuit.
contract ZeroHashVerifier {
    function VERIFIER_HASH() external pure returns (bytes32) {
        return bytes32(0);
    }
}

/// @dev Any contract that forwards a call: a multisig, a 7702-delegated
///      wallet, a batching relay.
contract Forwarder {
    function forward(address to, bytes calldata data) external {
        (bool ok, bytes memory ret) = to.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}
