// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "forge-std/Test.sol";
import {BatchHashes} from "test/helpers/BatchHashes.sol";
import {MockProcessDesignStake} from "test/helpers/MockProcessDesignStake.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/core/attestation/AttestationCoordinator.sol";
import "src/core/verifier/FigaroBatchVerifier.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import "src/mocks/MockSP1Verifier.sol";
import "src/mocks/MockERC20.sol";
import {MockERC1271Wallet} from "src/mocks/MockERC1271Wallet.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title The Core and the batch path, replayed from the model's own behaviors
/// @notice `test/fixtures/tlc-traces.json` is TLC's: `scripts/export-tlc-traces.sh`
///         runs the FigaroCore model (`formal/FigaroCore.tla`, `formal/MC.cfg`'s
///         constants) in random simulation and writes every behavior it walks,
///         one row per step — the action (CommitRoot, CommitSub, ResolveProcess)
///         and the model's state after it. Each trace runs twice from one
///         snapshot: through `FigaroCore` (with `AttestationCoordinator` and a
///         `UsageCounter`), and through `FigaroBatchVerifier` under the mock SP1
///         verifier (with its own `UsageCounter`), the steps grouped into batches
///         of one to three. Beside each commit both parties attest on the new
///         order, each attestation in one of two forms: the party's ECDSA
///         signature, or its wallet's code (on the Core both are a call from the
///         party's own address; on the batch path the first is a signed
///         attestation and the second the stream's `0x05` entry, which the
///         party's code validates under ERC-1271). Each resolution alternates
///         between the buyer's ECDSA signature and its wallet's code in the same
///         way, and claims a use of every order for designer rewards: the
///         first order with the provenance leaf naming the process design,
///         every other under the stored attribution.
///
///         Compared, per row of `docs/VERIFICATION_MAP.md` § E-13's table: every
///         wallet and each contract's holding against the model and against the
///         other path (the Core after every step, the batch path after every
///         batch); the Core's process record against the model; and the whole
///         ordered sequence of the Core's events on each path, `OrderCommitted`,
///         `OrderSeller`, `OrderResolved`, `ProcessResolved`, `Attestation`,
///         `ProcessAttributed` and `UsageRecorded`, each id checked against its own path's EIP-712
///         derivation and then read as the model's order and process index.
///
///         The one normalization, for what cannot be equal by construction. Ids
///         are derived under each contract's own domain, so each is read as the
///         model's index. A batch is one transaction: the verifier asks each
///         wallet-code attestation's code while it walks the stream, before any
///         token moves, emits the signed attestations after the transfers, then
///         the batch's order events, and hands the batch's uses to its counter
///         last. So the Core's events of the steps one batch carries are put in
///         that order before they are compared: the wallet-code attestations,
///         then the signed ones, then the order events, then the counter's
///         `ProcessAttributed` and `UsageRecorded`,
///         each group in the order the Core emitted it. Any other difference,
///         in an event, its fields or its place, fails the run.
///
///         What the normalization does not check: the placement of the groups
///         themselves, which it sets. Within one batch a wallet-code
///         `Attestation` is logged before its own order's `OrderCommitted`, so
///         a reader that needs the commit first matches the two by their ids,
///         never by log order. Each Core attestation is filed under the role
///         its call carried, in call order, never under the role its
///         attester's address suggests.
///
///         The batch path's inputs a guest would compute — the net positions,
///         the attestation events, the uses and the stream — are computed here
///         from the guest's rules (`prover/lib/src/kernel.rs`,
///         `prover/lib/src/operation_stream.rs`); the guest itself is held to the
///         Core by `KernelDifferentialFuzzTest` with `prover/lib/tests/fuzz_stream.rs`.
///         `EQUIVALENCE_BREAK=payout` moves one token of each batched resolution's
///         buyer payout to its seller: the run must then fail on tokens.
contract CoreBatchEquivalenceTest is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    /// @dev The observable the two paths, or a path and the model, disagree on.
    error ObservableDiverges(string observable, uint256 trace, uint256 at);

    string internal constant TRACES = "test/fixtures/tlc-traces.json";
    bytes32 internal constant CLAUSE = keccak256("equivalence-clause");
    /// @dev Every order's agreement holds the attested clause and the
    ///      provenance leaf naming `AGREEMENT` and `PROCESS_DESIGN`.
    bytes32 internal constant AGREEMENT = keccak256("equivalence-agreement");
    bytes32 internal constant PROCESS_DESIGN = keccak256("equivalence-process-design");
    bytes32 internal constant PROVENANCE_LEAF = keccak256("figaro-agreement-provenance");
    uint8 internal constant STAGE = 1;
    uint256 internal constant PARTIES = 4; // b1, b2, s1, s2, as the fixture's `parties`

    // Row columns, as the fixture's `columns`.
    uint256 internal constant C_ACTION = 0;
    uint256 internal constant C_PID = 1;
    uint256 internal constant C_BUYER = 2;
    uint256 internal constant C_SELLER = 3;
    uint256 internal constant C_PAYMENT = 4;
    uint256 internal constant C_CUMULATIVE = 5;
    uint256 internal constant C_WALLETS = 6;
    uint256 internal constant C_CONTRACT = 10;
    uint256 internal constant C_PROCESSES = 11;

    // The event kinds compared, one sequence each per path.
    uint256 internal constant E_COMMITTED = 0;
    uint256 internal constant E_SELLER = 1;
    uint256 internal constant E_RESOLVED = 2;
    uint256 internal constant E_PROCESS = 3;
    uint256 internal constant E_ATTESTATION = 4;
    uint256 internal constant E_USAGE = 5;
    uint256 internal constant E_ATTRIBUTED = 6;
    uint256 internal constant E_KINDS = 7;
    uint256 internal constant DIRECT = 0;
    uint256 internal constant BATCH = 1;

    uint256[PARTIES] internal keys = [uint256(0xB1), 0xB2, 0x51, 0x52];
    address[PARTIES] internal party;

    // ── The direct path ─────────────────────────────────────────────
    FigaroCore internal core;
    AttestationCoordinator internal coordinator;
    UsageCounter internal counterD;
    MockERC20 internal tokenD;

    // ── The batch path ──────────────────────────────────────────────
    FigaroBatchVerifier internal verifier;
    UsageCounter internal counterB;
    MockERC20 internal tokenB;

    MembersRegistry internal members;
    MockProcessDesignStake internal stake;
    uint256 internal initialBalance;

    // ── Per trace (reset by the snapshot) ───────────────────────────
    struct Order {
        CommitmentTypes.Commitment d; // as signed for FigaroCore's domain
        CommitmentTypes.Commitment b; // as signed for the verifier's domain
        bytes32 dataHash;
        bytes32 sibling;
    }

    mapping(uint256 => Order) internal orders; // by the model's order index
    mapping(uint256 => uint256[]) internal processOrders; // by the model's process index
    mapping(uint256 => bytes32[2]) internal processIdOf; // [DIRECT, BATCH]
    mapping(bytes32 => uint256) internal oidOf; // either path's orderHash → model order index
    mapping(bytes32 => uint256) internal pidOf; // either path's processId → model process index
    uint256 internal nextOid;
    uint256 internal resolveCount;
    /// @dev The two bonds of every order committed and not yet resolved,
    ///      summed from the signed commitments alone: each pool, FigaroCore
    ///      after every step and the verifier after every batch, holds
    ///      exactly this, whatever the model says.
    uint256 internal openBonds;

    // The batch being built: what the guest would output for it.
    bytes internal opsStream;
    bytes internal claimStream;
    FigaroBatchVerifier.AttestationData[] internal pendingAttestations;
    IUsageCounter.BatchUse[] internal pendingUses;
    mapping(address => uint256) internal deposited;
    mapping(address => uint256) internal paidOut;
    address[] internal touched;
    bytes32 internal nextRoot;

    // The folded event sequences: the batch path's as emitted, the Core's put
    // in the normalization's order at each batch boundary (the header).
    bytes32[] internal seqDirect;
    bytes32[] internal seqBatch;
    bytes32[] internal heldWalletCode; // the Core's, since the last batch: wallet-code attestations
    bytes32[] internal heldSigned; // signed attestations
    bytes32[] internal heldOther; // the order events
    bytes32[] internal heldUsage; // the counter's `ProcessAttributed` and `UsageRecorded`
    bool[] internal directAttestRoles; // each Core attestation's role, in call order (true: seller)
    uint256 internal directAttestNext; // the next of them a folded `Attestation` takes
    uint256[E_KINDS][2] internal count;

    // Totals over the run, for the report.
    uint256 internal totalSteps;
    uint256 internal totalBatches;
    uint256 internal totalWalletCodeResolves;
    uint256 internal totalSignedResolves;
    uint256 internal totalWalletCodeAttestations;
    uint256 internal totalSignedAttestations;

    bool internal breakPayout;
    bool internal breakOrder;
    bool internal mixKinds;
    // Batches whose guest order lists a payout before the pull that funds it
    // (one pass in that order would push more than the verifier holds).
    uint256 internal totalPaysBeforeItPulls;
    uint256 internal constant MIXED_BATCHES_WANTED = 3;

    function setUp() public {
        string memory json = vm.readFile(TRACES);
        initialBalance = vm.parseJsonUint(json, ".initialBalance");
        string[] memory names = vm.parseJsonStringArray(json, ".parties");
        assertEq(names.length, PARTIES, "the model's four parties");

        stake = new MockProcessDesignStake();
        members = new MembersRegistry(0, 0);
        uint64[] memory periods = new uint64[](1);
        periods[0] = uint64(block.timestamp + 365 days);

        core = new FigaroCore();
        coordinator = new AttestationCoordinator(address(core));
        counterD =
            new UsageCounter(address(core), address(members), address(stake), address(0xBA7C4), 1, 0, 0, periods[0]);

        FigaroCore unusedCore = new FigaroCore();
        MockSP1Verifier sp1 = new MockSP1Verifier();
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        counterB =
            new UsageCounter(address(unusedCore), address(members), address(stake), predicted, 1, 0, 0, periods[0]);
        verifier = new FigaroBatchVerifier(address(sp1), keccak256("vkey"), address(counterB));
        assertEq(address(verifier), predicted, "the counter names this verifier");

        tokenD = new MockERC20("Direct", "D");
        tokenB = new MockERC20("Batch", "B");
        for (uint256 i = 0; i < PARTIES; i++) {
            party[i] = vm.addr(keys[i]);
            tokenD.mint(party[i], initialBalance);
            tokenB.mint(party[i], initialBalance);
            vm.startPrank(party[i]);
            tokenD.approve(address(core), type(uint256).max);
            tokenB.approve(address(verifier), type(uint256).max);
            if (i >= 2) members.register("ipfs://seller");
            vm.stopPrank();
        }
        // Every party's wallet carries code that answers ERC-1271 for the batch
        // path's second resolve form and second attestation form; their keys
        // still sign as before.
        for (uint256 i = 0; i < PARTIES; i++) {
            vm.etch(party[i], type(MockERC1271Wallet).runtimeCode);
        }
    }

    // ── The run ─────────────────────────────────────────────────────

    // The run, in four parts: one test's gas cannot hold every trace.
    uint256 internal constant PARTS = 4;

    function test_everyTlcTraceIsTheSameOnBothPathsAndTheModel_part1() public {
        _run(0);
    }

    function test_everyTlcTraceIsTheSameOnBothPathsAndTheModel_part2() public {
        _run(1);
    }

    function test_everyTlcTraceIsTheSameOnBothPathsAndTheModel_part3() public {
        _run(2);
    }

    function test_everyTlcTraceIsTheSameOnBothPathsAndTheModel_part4() public {
        _run(3);
    }

    function _run(uint256 part) internal {
        breakPayout = keccak256(bytes(vm.envOr("EQUIVALENCE_BREAK", string("")))) == keccak256("payout");
        uint256 traces = vm.parseJsonUint(vm.readFile(TRACES), ".traceCount");
        assertGt(traces, 0, "TLC wrote traces");
        uint256 from = traces * part / PARTS;
        uint256 to = traces * (part + 1) / PARTS;
        for (uint256 t = from; t < to; t++) {
            uint256 snap = vm.snapshotState();
            _replay(t);
            (uint256 steps, uint256 batches, uint256 wc, uint256 signed) =
                (totalSteps, totalBatches, totalWalletCodeResolves, totalSignedResolves);
            (uint256 wcAtt, uint256 signedAtt) = (totalWalletCodeAttestations, totalSignedAttestations);
            vm.revertToState(snap);
            (totalSteps, totalBatches, totalWalletCodeResolves, totalSignedResolves) = (steps, batches, wc, signed);
            (totalWalletCodeAttestations, totalSignedAttestations) = (wcAtt, signedAtt);
        }
        console.log("traces", from, "to", to);
        console.log("steps", totalSteps);
        console.log("batches", totalBatches);
        console.log("resolves by signature / by wallet code", totalSignedResolves, totalWalletCodeResolves);
        console.log("attestations by signature / by wallet code", totalSignedAttestations, totalWalletCodeAttestations);
        assertGt(totalWalletCodeResolves, 0, "both resolve forms ran");
        assertGt(totalSignedResolves, 0, "both resolve forms ran");
        assertGt(totalWalletCodeAttestations, 0, "both attestation forms ran");
        assertGt(totalSignedAttestations, 0, "both attestation forms ran");
    }

    /// @dev The comparison is not vacuous: a batch path that pays one token
    ///      of a buyer's payout to its seller diverges, and on tokens.
    function test_aBrokenPayoutDivergesOnTokens() public {
        breakPayout = true;
        try this.replayOne(0) {
            fail();
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), ObservableDiverges.selector, "a divergence, not another revert");
            bytes memory args = new bytes(reason.length - 4);
            for (uint256 i = 0; i < args.length; i++) {
                args[i] = reason[i + 4];
            }
            (string memory observable,,) = abi.decode(args, (string, uint256, uint256));
            assertEq(observable, "tokens: batch wallet");
        }
    }

    /// @dev The guest lists a batch's net positions ascending by (token, user)
    ///      address (`TokenTracker::net_positions`), so a commit and the resolve
    ///      of its process in one batch, with the seller's address below the
    ///      buyer's, lists the seller's payout before the buyer's pull that
    ///      funds it. The verifier moves every pull before any payout
    ///      (`_executePositions`), so every such batch lands, and every wallet
    ///      and the verifier's holding after it are the model's, which the Core
    ///      matched step by step in the same replay.
    function test_aBatchThatPaysBeforeItPullsLandsAsTheCoreDoes() public {
        mixKinds = true;
        uint256 traces = vm.parseJsonUint(vm.readFile(TRACES), ".traceCount");
        uint256 paysFirst;
        for (uint256 t = 0; t < traces; t++) {
            uint256 snap = vm.snapshotState();
            _replay(t);
            uint256 found = totalPaysBeforeItPulls;
            vm.revertToState(snap);
            totalPaysBeforeItPulls = found;
            if (found > paysFirst) {
                paysFirst = found;
                if (paysFirst >= MIXED_BATCHES_WANTED) break;
            }
        }
        console.log("batches whose guest order pays before it pulls, landed as the Core did", paysFirst);
        assertGe(paysFirst, MIXED_BATCHES_WANTED, "the run reached batches that pay before they pull");
    }

    /// @dev The sequence comparison is not vacuous: two adjacent events of the
    ///      batch path swapped, every token and every event otherwise the
    ///      same, diverge on the sequence.
    function test_aSwappedEventOrderDivergesOnTheSequence() public {
        breakOrder = true;
        try this.replayOne(0) {
            fail();
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), ObservableDiverges.selector, "a divergence, not another revert");
            bytes memory args = new bytes(reason.length - 4);
            for (uint256 i = 0; i < args.length; i++) {
                args[i] = reason[i + 4];
            }
            (string memory observable,,) = abi.decode(args, (string, uint256, uint256));
            assertEq(observable, "events: the ordered sequence");
        }
    }

    function replayOne(uint256 t) external {
        _replay(t);
    }

    function _replay(uint256 t) internal {
        uint256[][] memory rows = abi.decode(
            vm.parseJson(vm.readFile(TRACES), string.concat(".traces[", vm.toString(t), "].rows")), (uint256[][])
        );
        vm.recordLogs();
        uint256 pending;
        bool pendingResolves;
        for (uint256 j = 0; j < rows.length; j++) {
            uint256[] memory row = rows[j];
            bool resolves = row[C_ACTION] == 2;
            // A batch carries commits or resolutions, never both, unless the
            // run mixes them on purpose (`test_aBatchThatPaysBeforeItPulls…`).
            if (!mixKinds && pending > 0 && resolves != pendingResolves) {
                _settleAndCheck(t, j - 1, rows[j - 1]);
                pending = 0;
            }
            if (resolves) _resolve(t, row);
            else _commit(t, row);
            _foldLogs(t);
            _checkDirect(t, j, row);
            pending++;
            pendingResolves = resolves;
            if ((j + t) % 3 == 2 || j + 1 == rows.length) {
                _settleAndCheck(t, j, row);
                pending = 0;
            }
        }
        totalSteps += rows.length;
        _compareEvents(t);
    }

    function _settleAndCheck(uint256 t, uint256 step, uint256[] memory row) internal {
        _settle(t);
        _foldLogs(t);
        _releaseHeld();
        _checkBatch(t, step, row);
    }

    /// @dev The batch boundary: the Core's events of the steps this batch
    ///      carried join its sequence in the normalization's order (the header).
    function _releaseHeld() internal {
        for (uint256 i = 0; i < heldWalletCode.length; i++) {
            seqDirect.push(heldWalletCode[i]);
        }
        for (uint256 i = 0; i < heldSigned.length; i++) {
            seqDirect.push(heldSigned[i]);
        }
        for (uint256 i = 0; i < heldOther.length; i++) {
            seqDirect.push(heldOther[i]);
        }
        for (uint256 i = 0; i < heldUsage.length; i++) {
            seqDirect.push(heldUsage[i]);
        }
        delete heldWalletCode;
        delete heldSigned;
        delete heldOther;
        delete heldUsage;
    }

    // ── Commit, and the two attestations beside it ───────────────────

    function _commit(uint256 t, uint256[] memory row) internal {
        uint256 oid = ++nextOid;
        uint256 pid = row[C_PID];
        Order storage o = orders[oid];
        o.dataHash = keccak256(abi.encode("data", t, oid));
        o.sibling = CommitmentTypes.clauseLeaf(
            PROVENANCE_LEAF,
            keccak256(
                abi.encodePacked(
                    '{"agreementHash":"',
                    vm.toString(AGREEMENT),
                    '","processDesignHash":"',
                    vm.toString(PROCESS_DESIGN),
                    '"}'
                )
            )
        );
        bytes32 leaf = CommitmentTypes.clauseLeaf(CLAUSE, o.dataHash);
        bytes32 checkout = leaf < o.sibling
            ? keccak256(abi.encodePacked(leaf, o.sibling))
            : keccak256(abi.encodePacked(o.sibling, leaf));

        CommitmentTypes.Commitment memory c;
        c.buyer = party[row[C_BUYER]];
        c.seller = party[row[C_SELLER]];
        c.payment = row[C_PAYMENT];
        c.runningTotal = row[C_CUMULATIVE];
        c.checkoutHash = checkout;
        c.salt = uint256(keccak256(abi.encode("salt", t, oid)));
        c.commitDeadline = block.timestamp + 1 days;
        bool root = row[C_ACTION] == 0;

        c.token = address(tokenD);
        c.processId = root ? bytes32(0) : processIdOf[pid][DIRECT];
        o.d = c;
        _commitDirect(oid, pid, row);

        c.token = address(tokenB);
        c.processId = root ? bytes32(0) : processIdOf[pid][BATCH];
        o.b = c;
        _commitBatch(oid, pid, row);
        processOrders[pid].push(oid);
        openBonds += 2 * c.payment + 2 * c.runningTotal;
    }

    function _commitDirect(uint256 oid, uint256 pid, uint256[] memory row) internal {
        Order storage o = orders[oid];
        bytes32 digest = SigningTestHelper.typedDataHash(core.DOMAIN_SEPARATOR(), o.d.hashStruct());
        (bytes32 processId, bytes32 orderHash) = core.commit(
            o.d, SigningTestHelper.sign(keys[row[C_BUYER]], digest), SigningTestHelper.sign(keys[row[C_SELLER]], digest)
        );
        _bind(DIRECT, oid, pid, processId, orderHash);

        bytes32[] memory proof = new bytes32[](1);
        proof[0] = o.sibling;
        bytes32 contentRef = keccak256(abi.encode("content", oid));
        vm.prank(o.d.seller);
        coordinator.attestAsSeller(o.d, CLAUSE, STAGE, o.dataHash, proof, contentRef);
        directAttestRoles.push(true);
        vm.prank(o.d.buyer);
        coordinator.attestAsBuyer(o.d, CLAUSE, STAGE, o.dataHash, proof, contentRef);
        directAttestRoles.push(false);
    }

    /// @dev The guest's `apply_commit` and `apply_attest_as_*` outputs: the
    ///      stream's `0x01` entry, the two bonds as deposits, the two events.
    function _commitBatch(uint256 oid, uint256 pid, uint256[] memory row) internal {
        Order storage o = orders[oid];
        bytes32 structHash = o.b.hashStruct();
        bytes32 digest = SigningTestHelper.typedDataHash(SigningTestHelper.domainOf(address(verifier)), structHash);
        bytes32 processId = o.b.processId == bytes32(0) ? digest : o.b.processId;
        bytes32 orderHash = keccak256(abi.encodePacked(processId, structHash));
        _bind(BATCH, oid, pid, processId, orderHash);

        opsStream = bytes.concat(
            opsStream,
            hex"01",
            SigningTestHelper.packCommitment(o.b),
            SigningTestHelper.sign(keys[row[C_BUYER]], digest),
            SigningTestHelper.sign(keys[row[C_SELLER]], digest)
        );
        _deposit(o.b.buyer, 2 * o.b.payment);
        _deposit(o.b.seller, 2 * o.b.runningTotal);

        _attestBatch(oid, true, processId, orderHash);
        _attestBatch(oid, false, processId, orderHash);
    }

    /// @dev Which form a party's attestation on an order takes: its wallet's
    ///      code, or its signature. Drawn per order and per role, so a batch
    ///      mixes both forms.
    function _attestsByWalletCode(uint256 oid, bool asSeller) internal pure returns (bool) {
        return uint256(keccak256(abi.encode("attestation form", oid, asSeller))) % 2 == 0;
    }

    /// @dev One party's attestation on the batch path, in its form: the
    ///      guest's `0x05` entry, after the order's commit in the stream, with
    ///      the party's code approving the role's digest; or a signed
    ///      attestation among the batch's attestation events.
    function _attestBatch(uint256 oid, bool asSeller, bytes32 processId, bytes32 orderHash) internal {
        Order storage o = orders[oid];
        bytes32 contentRef = keccak256(abi.encode("content", oid));
        address attester = asSeller ? o.b.seller : o.b.buyer;
        if (!_attestsByWalletCode(oid, asSeller)) {
            pendingAttestations.push(
                FigaroBatchVerifier.AttestationData(orderHash, processId, attester, CLAUSE, STAGE, contentRef)
            );
            totalSignedAttestations++;
            return;
        }
        bytes memory authorization = abi.encode("wallet-code attestation", oid, asSeller);
        MockERC1271Wallet(attester)
            .approve(
                SigningTestHelper.typedDataHash(
                    SigningTestHelper.domainOf(address(verifier)),
                    _attestStructHash(asSeller, processId, orderHash, contentRef)
                ),
                authorization
            );
        opsStream = bytes.concat(
            opsStream,
            hex"05",
            asSeller ? bytes1(0x00) : bytes1(0x01),
            SigningTestHelper.packCommitment(o.b),
            CLAUSE,
            bytes1(STAGE),
            contentRef,
            bytes2(uint16(authorization.length)),
            authorization
        );
        totalWalletCodeAttestations++;
    }

    /// @dev The role's attestation struct the party's code validates: the
    ///      guest's `AttestSeller` / `AttestBuyer`.
    function _attestStructHash(bool asSeller, bytes32 processId, bytes32 orderHash, bytes32 contentRef)
        internal
        pure
        returns (bytes32)
    {
        if (asSeller) {
            return keccak256(
                abi.encode(
                    keccak256("AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)"),
                    orderHash,
                    CLAUSE,
                    STAGE,
                    contentRef
                )
            );
        }
        return keccak256(
            abi.encode(
                keccak256(
                    "AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)"
                ),
                processId,
                orderHash,
                CLAUSE,
                STAGE,
                contentRef
            )
        );
    }

    function _bind(uint256 path, uint256 oid, uint256 pid, bytes32 processId, bytes32 orderHash) internal {
        if (processIdOf[pid][path] == bytes32(0)) processIdOf[pid][path] = processId;
        if (processIdOf[pid][path] != processId) revert ObservableDiverges("ids: processId", path, oid);
        oidOf[orderHash] = oid;
        pidOf[processId] = pid;
    }

    // ── Resolve, and the usage claim after it ─────────────────────────

    function _resolve(uint256 t, uint256[] memory row) internal {
        uint256 pid = row[C_PID];
        uint256[] storage oids = processOrders[pid];
        bool byWalletCode = (t + resolveCount++) % 2 == 1;
        address buyer = party[row[C_BUYER]];

        CommitmentTypes.Commitment[] memory listD = new CommitmentTypes.Commitment[](oids.length);
        for (uint256 i = 0; i < oids.length; i++) {
            listD[i] = orders[oids[i]].d;
            openBonds -= 2 * listD[i].payment + 2 * listD[i].runningTotal;
        }
        // The Core's one form: a call from the buyer's address, by its key or
        // by code its wallet installed (DESIGN_DECISIONS § 4); either is this.
        vm.prank(buyer);
        core.resolveProcess(processIdOf[pid][DIRECT], listD);

        // Every order of the process is presented, in its commit sequence:
        // the first attributes the process with its provenance leaf, whose
        // one sibling is the attested clause's leaf; every other counts under
        // that attribution. A use is one seller of one process, so an order
        // whose seller the process has already counted adds nothing and is
        // not sent.
        for (uint256 i = 0; i < oids.length; i++) {
            Order storage o = orders[oids[i]];
            if (counterD.sellerCounted(processIdOf[pid][DIRECT], o.d.seller)) continue;
            if (i == 0) {
                bytes32[] memory proof = new bytes32[](1);
                proof[0] = CommitmentTypes.clauseLeaf(CLAUSE, o.dataHash);
                counterD.recordUse(o.d, AGREEMENT, PROCESS_DESIGN, proof);
            } else {
                counterD.recordUse(o.d, bytes32(0), bytes32(0), new bytes32[](0));
            }
        }

        _resolveBatch(t, pid, row, byWalletCode);
    }

    /// @dev The guest's `apply_resolve` output in the form the buyer picked,
    ///      the payouts as the guest's `resolution_payouts`, and the usage
    ///      claim the guest proves after every operation.
    function _resolveBatch(uint256 t, uint256 pid, uint256[] memory row, bool byWalletCode) internal {
        uint256[] storage oids = processOrders[pid];
        bytes32 processId = processIdOf[pid][BATCH];
        bytes memory listed;
        for (uint256 i = 0; i < oids.length; i++) {
            CommitmentTypes.Commitment storage c = orders[oids[i]].b;
            listed = bytes.concat(listed, SigningTestHelper.packCommitment(c));
            uint256 sellerPayout = 2 * c.runningTotal + c.payment;
            uint256 buyerPayout = c.payment;
            if (breakPayout) (sellerPayout, buyerPayout) = (sellerPayout + 1, buyerPayout - 1);
            _payout(c.seller, sellerPayout);
            _payout(c.buyer, buyerPayout);
        }
        bytes32 digest = SigningTestHelper.typedDataHash(
            SigningTestHelper.domainOf(address(verifier)),
            keccak256(
                abi.encode(
                    keccak256("ResolveProcess(bytes32 processId,uint256 runningTotal)"), processId, row[C_CUMULATIVE]
                )
            )
        );
        bytes2 n = bytes2(uint16(oids.length));
        if (byWalletCode) {
            bytes memory authorization = abi.encode("wallet-code", t, pid);
            MockERC1271Wallet(party[row[C_BUYER]]).approve(digest, authorization);
            opsStream = bytes.concat(
                opsStream, hex"04", processId, bytes2(uint16(authorization.length)), authorization, n, listed
            );
            totalWalletCodeResolves++;
        } else {
            opsStream = bytes.concat(
                opsStream, hex"02", processId, SigningTestHelper.sign(keys[row[C_BUYER]], digest), n, listed
            );
            totalSignedResolves++;
        }

        // The guest's `apply_usage_claims`: every order's claim is in the
        // stream, and the uses are one for each seller of the process, in
        // the sequence of the claims.
        for (uint256 i = 0; i < oids.length; i++) {
            Order storage o = orders[oids[i]];
            if (i == 0) {
                claimStream = bytes.concat(
                    claimStream,
                    hex"03",
                    SigningTestHelper.packCommitment(o.b),
                    hex"01",
                    AGREEMENT,
                    PROCESS_DESIGN,
                    hex"0001",
                    CommitmentTypes.clauseLeaf(CLAUSE, o.dataHash)
                );
            } else {
                claimStream = bytes.concat(claimStream, hex"03", SigningTestHelper.packCommitment(o.b), hex"00");
            }
            bool sellerClaimed;
            for (uint256 j = 0; j < i; j++) {
                if (orders[oids[j]].b.seller == o.b.seller) sellerClaimed = true;
            }
            if (!sellerClaimed) {
                pendingUses.push(IUsageCounter.BatchUse(i == 0 ? PROCESS_DESIGN : bytes32(0), processId, o.b.seller));
            }
        }
    }

    // ── The batch, landed ────────────────────────────────────────────

    function _settle(uint256 t) internal {
        FigaroBatchVerifier.NetPosition[] memory positions = _positions();
        FigaroBatchVerifier.BatchEventData memory events;
        events.attestations = pendingAttestations;
        FigaroBatchVerifier.BatchUsageData memory usage;
        usage.period = counterB.currentPeriod();
        usage.provenanceLeaf = counterB.provenanceLeaf();
        usage.uses = pendingUses;
        bytes memory operations = bytes.concat(opsStream, claimStream);

        nextRoot = keccak256(abi.encode(nextRoot, t, totalBatches));
        bytes memory pv = abi.encode(
            verifier.stateRoot(),
            nextRoot,
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            BatchHashes.attestations(events.attestations),
            BatchHashes.usage(usage),
            uint64(block.timestamp),
            keccak256(operations)
        );
        if (_paysBeforeItPulls(positions)) totalPaysBeforeItPulls++;
        verifier.settleBatch(hex"", pv, positions, events, usage, operations);
        totalBatches++;

        delete opsStream;
        delete claimStream;
        delete pendingAttestations;
        delete pendingUses;
        for (uint256 i = 0; i < touched.length; i++) {
            delete deposited[touched[i]];
            delete paidOut[touched[i]];
        }
        delete touched;
    }

    /// @dev Whether one pass in the guest's order would push a payout the
    ///      verifier does not yet hold: the batch the two passes exist for.
    function _paysBeforeItPulls(FigaroBatchVerifier.NetPosition[] memory ps) internal view returns (bool) {
        uint256 held = tokenB.balanceOf(address(verifier));
        for (uint256 i = 0; i < ps.length; i++) {
            if (ps[i].deposit > ps[i].payout) {
                held += ps[i].deposit - ps[i].payout;
            } else {
                uint256 net = ps[i].payout - ps[i].deposit;
                if (net > held) return true;
                held -= net;
            }
        }
        return false;
    }

    function _deposit(address user, uint256 amount) internal {
        _touch(user);
        deposited[user] += amount;
    }

    function _payout(address user, uint256 amount) internal {
        _touch(user);
        paidOut[user] += amount;
    }

    function _touch(address user) internal {
        if (deposited[user] == 0 && paidOut[user] == 0) {
            for (uint256 i = 0; i < touched.length; i++) {
                if (touched[i] == user) return;
            }
            touched.push(user);
        }
    }

    /// @dev The guest's `TokenTracker::net_positions`: one entry per
    ///      (token, user) the batch touched, ascending, deposit and payout summed.
    function _positions() internal view returns (FigaroBatchVerifier.NetPosition[] memory ps) {
        address[] memory users = touched;
        for (uint256 i = 1; i < users.length; i++) {
            for (uint256 k = i; k > 0 && users[k - 1] > users[k]; k--) {
                (users[k - 1], users[k]) = (users[k], users[k - 1]);
            }
        }
        ps = new FigaroBatchVerifier.NetPosition[](users.length);
        for (uint256 i = 0; i < users.length; i++) {
            ps[i] = FigaroBatchVerifier.NetPosition(address(tokenB), users[i], deposited[users[i]], paidOut[users[i]]);
        }
    }

    // ── The observables ──────────────────────────────────────────────

    /// @dev The Core after every step: every wallet, the Core's holding and
    ///      the process records, against the model.
    function _checkDirect(uint256 t, uint256 step, uint256[] memory row) internal view {
        for (uint256 i = 0; i < PARTIES; i++) {
            if (tokenD.balanceOf(party[i]) != row[C_WALLETS + i]) {
                revert ObservableDiverges("tokens: direct wallet", t, step);
            }
        }
        if (tokenD.balanceOf(address(core)) != openBonds) {
            revert ObservableDiverges("tokens: FigaroCore against its open bonds", t, step);
        }
        if (tokenD.balanceOf(address(core)) != row[C_CONTRACT]) {
            revert ObservableDiverges("tokens: FigaroCore", t, step);
        }
        for (uint256 p = 1; p <= 2; p++) {
            if (processIdOf[p][DIRECT] == bytes32(0)) continue;
            (,, uint256 cumulative, uint256 active) = core.processes(processIdOf[p][DIRECT]);
            uint256 at = C_PROCESSES + 2 * (p - 1);
            if (cumulative != row[at] || active != row[at + 1]) revert ObservableDiverges("state: process", t, step);
        }
    }

    /// @dev The batch path after every batch: every wallet and the verifier's
    ///      holding, against the model and so against the Core.
    function _checkBatch(uint256 t, uint256 step, uint256[] memory row) internal view {
        // The verifier pools every open batched bond across batches: after
        // each batch it holds exactly the bonds of the orders committed and
        // not yet resolved on the batch path, two processes open at once in
        // most traces.
        if (tokenB.balanceOf(address(verifier)) != openBonds) {
            revert ObservableDiverges("tokens: FigaroBatchVerifier against its open bonds", t, step);
        }
        for (uint256 i = 0; i < PARTIES; i++) {
            if (tokenB.balanceOf(party[i]) != row[C_WALLETS + i]) {
                revert ObservableDiverges("tokens: batch wallet", t, step);
            }
        }
        if (tokenB.balanceOf(address(verifier)) != row[C_CONTRACT]) {
            revert ObservableDiverges("tokens: FigaroBatchVerifier", t, step);
        }
    }

    /// @dev Fold the logs since the last call into the per-kind sequences of
    ///      the path that emitted them, each id read as the model's index.
    function _foldLogs(uint256 t) internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            Vm.Log memory l = logs[i];
            uint256 path;
            if (l.emitter == address(core) || l.emitter == address(coordinator) || l.emitter == address(counterD)) {
                path = DIRECT;
            } else if (l.emitter == address(verifier) || l.emitter == address(counterB)) {
                path = BATCH;
            } else {
                continue; // token transfers and approvals: compared as balances
            }
            // The verifier's own batch events have no counterpart on the direct path: a batch
            // exists only there. Any other event nobody listed here is a divergence.
            if (
                l.emitter == address(verifier)
                    && (l.topics[0] == FigaroBatchVerifier.BatchOperations.selector
                        || l.topics[0] == FigaroBatchVerifier.BatchSettled.selector
                        || l.topics[0] == FigaroBatchVerifier.BatchAccrualSkipped.selector)
            ) continue;
            (bool known, uint256 kind, bytes memory record) = _normalize(t, path, l);
            if (!known) revert ObservableDiverges("events: an event this test does not list", t, uint256(l.topics[0]));
            bytes32 entry = keccak256(abi.encode(kind, record));
            count[path][kind]++;
            if (path == BATCH) {
                seqBatch.push(entry);
            } else if (kind == E_USAGE || kind == E_ATTRIBUTED) {
                heldUsage.push(entry);
            } else if (kind != E_ATTESTATION) {
                heldOther.push(entry);
            } else {
                // The role is the one the call carried, in call order, never
                // read from the attester's address: a party on both sides of
                // an order would otherwise be filed under the wrong role.
                uint256 oid = _oid(t, l.topics[1]);
                bool asSeller = directAttestRoles[directAttestNext++];
                if (_attestsByWalletCode(oid, asSeller)) heldWalletCode.push(entry);
                else heldSigned.push(entry);
            }
        }
    }

    function _normalize(uint256 t, uint256 path, Vm.Log memory l) internal view returns (bool, uint256, bytes memory) {
        bytes32 sig = l.topics[0];
        address token = path == DIRECT ? address(tokenD) : address(tokenB);
        if (sig == FigaroCore.OrderCommitted.selector) {
            return (true, E_COMMITTED, _committedRecord(t, path, l, token));
        }
        if (sig == FigaroCore.OrderSeller.selector) {
            return (true, E_SELLER, abi.encode(_oid(t, l.topics[1]), l.topics[2]));
        }
        if (sig == FigaroCore.OrderResolved.selector) {
            return (true, E_RESOLVED, abi.encode(_oid(t, l.topics[1]), _pid(t, l.topics[2]), l.data));
        }
        if (sig == FigaroCore.ProcessResolved.selector) {
            return (true, E_PROCESS, abi.encode(_pid(t, l.topics[1]), l.topics[2], l.data));
        }
        if (sig == AttestationCoordinator.Attestation.selector) {
            return (true, E_ATTESTATION, abi.encode(_oid(t, l.topics[1]), _pid(t, l.topics[2]), l.topics[3], l.data));
        }
        if (sig == UsageCounter.UsageRecorded.selector) {
            // data: seller, c, d, score — no id
            return (true, E_USAGE, abi.encode(l.topics[1], l.topics[2], _pid(t, l.topics[3]), l.data));
        }
        if (sig == UsageCounter.ProcessAttributed.selector) {
            return (true, E_ATTRIBUTED, abi.encode(_pid(t, l.topics[1]), l.topics[2]));
        }
        return (false, 0, "");
    }

    /// @dev `OrderCommitted` with its ids read as the model's indices and its
    ///      token (the path's own token, checked) taken out of the data.
    function _committedRecord(uint256 t, uint256 path, Vm.Log memory l, address token)
        internal
        view
        returns (bytes memory)
    {
        bytes memory data = l.data; // seller, token, payment, runningTotal, checkoutHash, salt, commitDeadline
        address committedToken;
        assembly ("memory-safe") {
            committedToken := mload(add(data, 64))
            mstore(add(data, 64), 0)
        }
        if (committedToken != token) revert ObservableDiverges("events: OrderCommitted token", t, path);
        return abi.encode(_oid(t, l.topics[1]), _pid(t, l.topics[2]), l.topics[3], data);
    }

    function _oid(uint256 t, bytes32 orderHash) internal view returns (uint256 oid) {
        oid = oidOf[orderHash];
        if (oid == 0) revert ObservableDiverges("ids: an orderHash neither path derived", t, uint256(orderHash));
    }

    function _pid(uint256 t, bytes32 processId) internal view returns (uint256 pid) {
        pid = pidOf[processId];
        if (pid == 0) revert ObservableDiverges("ids: a processId neither path derived", t, uint256(processId));
    }

    /// @dev Every kind ran on the Core as often as on the batch path, and the
    ///      two ordered sequences are one, event for event.
    function _compareEvents(uint256 t) internal {
        string[E_KINDS] memory names = [
            "events: OrderCommitted",
            "events: OrderSeller",
            "events: OrderResolved",
            "events: ProcessResolved",
            "events: Attestation",
            "events: UsageRecorded",
            "events: ProcessAttributed"
        ];
        for (uint256 k = 0; k < E_KINDS; k++) {
            if (count[DIRECT][k] == 0 || count[DIRECT][k] != count[BATCH][k]) {
                revert ObservableDiverges(names[k], t, k);
            }
        }
        if (breakOrder) (seqBatch[0], seqBatch[1]) = (seqBatch[1], seqBatch[0]);
        if (seqDirect.length != seqBatch.length) {
            revert ObservableDiverges("events: the ordered sequence", t, seqDirect.length);
        }
        for (uint256 i = 0; i < seqDirect.length; i++) {
            if (seqDirect[i] != seqBatch[i]) revert ObservableDiverges("events: the ordered sequence", t, i);
        }
    }

    // ── Encoding ─────────────────────────────────────────────────────
}
