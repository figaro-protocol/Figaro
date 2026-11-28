// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {MockERC20} from "src/mocks/MockERC20.sol";
import {AgreementTestHelper} from "test/helpers/AgreementTestHelper.sol";
import {MockProcessDesignStake} from "test/helpers/MockProcessDesignStake.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @notice UsageCounter — a resolved process is one use of the one process
///         design its first order names, counted when it happens. Every test
///         here is a property of that count: nothing is trusted but the proof
///         and the chain's own state, a process is attributed once and never
///         again, a seller of a process counts once ever, breadth counts
///         distinct live and seasoned sellers, a process design counts only
///         while its stake is live and seasoned, it scores nothing below the
///         floor, and a period's numbers stop moving when it ends.
contract UsageCounterTest is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore core;
    MembersRegistry members;
    UsageCounter counter;
    MockERC20 token;
    MockProcessDesignStake stake;

    uint256 constant BUYER_KEY = 0xB0;
    uint256 constant BUYER2_KEY = 0xB1;
    uint256 constant SELLER1_KEY = 0x51;
    uint256 constant SELLER2_KEY = 0x52;
    uint256 constant SELLER3_KEY = 0x53;
    uint256 constant SELLER4_KEY = 0x54;

    address buyer;
    address buyer2;
    address seller1;
    address seller2;
    address seller3;
    address seller4;

    /// @dev Two process designs (the roots of their trees, taken as given
    ///      here: the counter never opens a process design's tree).
    bytes32 constant DESIGN = keccak256("a-process-design");
    bytes32 constant DESIGN2 = keccak256("another-process-design");
    /// @dev The registered agreement each order instantiates.
    bytes32 constant AGR = keccak256("an-agreement");
    /// @dev A clause every order's agreement also commits: no clause counts.
    bytes32 constant CARGO_KEY = keccak256('{"clauseId":"figaro-cargo","version":1}');
    bytes constant CLAUSE_DATA = hex"c0ffee";

    bytes32 constant PROVENANCE_LEAF = keccak256("figaro-agreement-provenance");

    /// @dev The schedule: periods of half a year from GENESIS, and the
    ///      mainnet seasoning of 90 days.
    uint64 constant GENESIS = 1;
    uint64 constant PERIOD = 182 days;
    uint64 constant SEASONING = 90 days;
    /// @dev When the fixture's sellers stake.
    uint64 constant STAKED_AT = 1000;
    /// @dev The first instant every fixture seller is seasoned.
    uint64 constant SEASONED = STAKED_AT + SEASONING;

    /// @dev Stands in for FigaroBatchVerifier — the batch path's only
    ///      writer. A plain address on purpose: what the counter enforces is
    ///      `msg.sender`; the verifier's own leg is in FigaroBatchVerifierTest.
    address constant batchVerifier = address(0xBA7C);

    function setUp() public {
        buyer = vm.addr(BUYER_KEY);
        buyer2 = vm.addr(BUYER2_KEY);
        seller1 = vm.addr(SELLER1_KEY);
        seller2 = vm.addr(SELLER2_KEY);
        seller3 = vm.addr(SELLER3_KEY);
        seller4 = vm.addr(SELLER4_KEY);

        core = new FigaroCore();
        token = new MockERC20("Test", "TST");
        members = new MembersRegistry(0, 0);
        stake = new MockProcessDesignStake();

        vm.warp(STAKED_AT);
        address[4] memory s = [seller1, seller2, seller3, seller4];
        for (uint256 i = 0; i < s.length; i++) {
            vm.prank(s[i]);
            members.register("ipfs://seller");
        }

        // minSellers = 1: the floor is disabled in the main fixture so each
        // test isolates its own property; the floor has its own section on a
        // counter at the mainnet value of 3.
        counter = _newCounter(1);

        address[6] memory ppl = [buyer, buyer2, seller1, seller2, seller3, seller4];
        for (uint256 i = 0; i < ppl.length; i++) {
            token.mint(ppl[i], 1_000_000 ether);
            vm.prank(ppl[i]);
            token.approve(address(core), type(uint256).max);
        }

        // Every fixture seller and every process design is seasoned, in period 0.
        vm.warp(SEASONED);
    }

    function _newCounter(uint64 minSellers) internal returns (UsageCounter) {
        return new UsageCounter(
            address(core), address(members), address(stake), batchVerifier, minSellers, SEASONING, GENESIS, PERIOD
        );
    }

    // ── Helpers ─────────────────────────────────────────────────────

    /// @dev An order's agreement: the cargo clause and the provenance leaf
    ///      naming `AGR` and `design`.
    function _leaves(bytes32 design) internal pure returns (bytes32[] memory leaves) {
        leaves = new bytes32[](2);
        leaves[0] = AgreementTestHelper.leafFor(CARGO_KEY, CLAUSE_DATA);
        leaves[1] = AgreementTestHelper.leafFor(PROVENANCE_LEAF, AgreementTestHelper.provenanceLeaf(AGR, design));
    }

    function _proof(bytes32 design) internal pure returns (bytes32[] memory) {
        return AgreementTestHelper.proofFor(_leaves(design), 1);
    }

    /// @dev A resolved process of one buyer and `sellers.length` orders, in
    ///      that order, every order's agreement committing `checkoutHash`.
    function _resolve(
        address b,
        uint256 bKey,
        address[] memory sellers,
        uint256[] memory keys,
        bytes32 checkoutHash,
        uint256 salt
    ) internal returns (CommitmentTypes.Commitment[] memory o) {
        o = new CommitmentTypes.Commitment[](sellers.length);
        bytes32 processId = bytes32(0);
        for (uint256 i = 0; i < sellers.length; ++i) {
            o[i] = CommitmentTypes.Commitment({
                processId: processId,
                buyer: b,
                seller: sellers[i],
                token: address(token),
                payment: 100 ether,
                runningTotal: 100 ether * (i + 1),
                checkoutHash: checkoutHash,
                salt: salt + i,
                commitDeadline: block.timestamp + 1 hours
            });
            (bytes32 pid,) = core.commit(
                o[i],
                SigningTestHelper.signCommitment(address(core), o[i], bKey),
                SigningTestHelper.signCommitment(address(core), o[i], keys[i])
            );
            processId = pid;
        }
        vm.prank(b);
        core.resolveProcess(processId, o);
    }

    function _keyOf(address s) internal view returns (uint256) {
        if (s == seller1) return SELLER1_KEY;
        if (s == seller2) return SELLER2_KEY;
        if (s == seller3) return SELLER3_KEY;
        return SELLER4_KEY;
    }

    /// @dev A resolved process under `design`, `buyer` buying from `sellers`.
    function _process(bytes32 design, address[] memory sellers, uint256 salt)
        internal
        returns (CommitmentTypes.Commitment[] memory)
    {
        return _processOf(buyer, BUYER_KEY, design, sellers, salt);
    }

    function _processOf(address b, uint256 bKey, bytes32 design, address[] memory sellers, uint256 salt)
        internal
        returns (CommitmentTypes.Commitment[] memory)
    {
        uint256[] memory keys = new uint256[](sellers.length);
        for (uint256 i = 0; i < sellers.length; ++i) {
            keys[i] = _keyOf(sellers[i]);
        }
        return _resolve(b, bKey, sellers, keys, AgreementTestHelper.rootFor(_leaves(design)), salt);
    }

    function _list(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _list(address a, address b) internal pure returns (address[] memory l) {
        l = new address[](2);
        (l[0], l[1]) = (a, b);
    }

    function _list(address a, address b, address c) internal pure returns (address[] memory l) {
        l = new address[](3);
        (l[0], l[1], l[2]) = (a, b, c);
    }

    /// @dev The root order attributes its process to `design` and counts its seller.
    function _recordRoot(UsageCounter target, CommitmentTypes.Commitment memory root, bytes32 design) internal {
        target.recordUse(root, AGR, design, _proof(design));
    }

    /// @dev Any order of an attributed process counts its seller, with no proof.
    function _recordSeller(UsageCounter target, CommitmentTypes.Commitment memory o) internal {
        target.recordUse(o, bytes32(0), bytes32(0), new bytes32[](0));
    }

    function _pid(CommitmentTypes.Commitment memory root) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", core.DOMAIN_SEPARATOR(), CommitmentTypes.hashStruct(root)));
    }

    function _assertAccrual(UsageCounter target, bytes32 design, uint8 period, uint64 uses, uint64 breadth)
        internal
        view
    {
        (uint64 c, uint64 d, uint256 score) = target.accrualOf(design, period);
        assertEq(c, uses, "the uses");
        assertEq(d, breadth, "the breadth");
        assertEq(score, _score(target, c, d), "the score is the score of (c, d)");
    }

    /// @dev `_score(c, d)` as the counter computes it, floor included.
    function _score(UsageCounter target, uint64 c, uint64 d) internal view returns (uint256) {
        if (c == 0 || d < target.minSellers()) return 0;
        return target.icbrt(uint256(c) * uint256(d) * uint256(d) * 1e18);
    }

    // ── Recording ───────────────────────────────────────────────────

    function test_recordsAResolvedProcessAsOneUseOfItsProcessDesign() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 1);
        _recordRoot(counter, o[0], DESIGN);
        _assertAccrual(counter, DESIGN, 0, 1, 1);
        assertEq(counter.totalScoreIn(0), _score(counter, 1, 1));
        assertEq(counter.scoreOf(DESIGN, 0), _score(counter, 1, 1), "scoreOf reads the accrual");
    }

    function test_recordIsPermissionless() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 2);
        vm.prank(address(0xDEAD));
        _recordRoot(counter, o[0], DESIGN);
        vm.prank(address(0xBEEF));
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 1, 2);
    }

    function test_revertsWhenTheOrderIsStillOpen() public {
        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller1,
            token: address(token),
            payment: 100 ether,
            runningTotal: 100 ether,
            checkoutHash: AgreementTestHelper.rootFor(_leaves(DESIGN)),
            salt: 3,
            commitDeadline: block.timestamp + 1 hours
        });
        core.commit(
            c,
            SigningTestHelper.signCommitment(address(core), c, BUYER_KEY),
            SigningTestHelper.signCommitment(address(core), c, SELLER1_KEY)
        );
        vm.expectRevert(UsageCounter.OrderNotResolved.selector);
        _recordRoot(counter, c, DESIGN);
    }

    function test_revertsOnAnUnknownOrder() public {
        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller1,
            token: address(token),
            payment: 100 ether,
            runningTotal: 100 ether,
            checkoutHash: AgreementTestHelper.rootFor(_leaves(DESIGN)),
            salt: 4,
            commitDeadline: block.timestamp + 1 hours
        });
        vm.expectRevert(UsageCounter.UnknownOrder.selector);
        _recordRoot(counter, c, DESIGN);
    }

    /// The provenance leaf's bytes are reproduced from the two keys claimed,
    /// so a proof opens only for the pair the order signed.
    function test_aProvenanceProofOpensOnlyForThePairTheOrderSigned() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 5);
        bytes32[] memory proof = _proof(DESIGN);

        vm.expectRevert(UsageCounter.InvalidInclusionProof.selector);
        counter.recordUse(o[0], AGR, DESIGN2, proof);
        vm.expectRevert(UsageCounter.InvalidInclusionProof.selector);
        counter.recordUse(o[0], keccak256("another-agreement"), DESIGN, proof);
        vm.expectRevert(UsageCounter.InvalidInclusionProof.selector);
        counter.recordUse(o[0], AGR, DESIGN, new bytes32[](0));

        counter.recordUse(o[0], AGR, DESIGN, proof);
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    /// The provenance leaf is keyed by the format's constant, never by a
    /// key a caller names, so no clause whose bytes happen to name the two
    /// keys can stand in for it.
    function test_provenanceLeafIsAConstantOfTheFormat() public view {
        assertEq(counter.provenanceLeaf(), PROVENANCE_LEAF);
    }

    // ── E-27: one process, one process design ───────────────────────

    /// The first order fixes the process design for good: its attribution
    /// is stored once and announced by `ProcessAttributed`.
    function test_rootOrderFixesTheProcessDesign() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 10);
        bytes32 pid = _pid(o[0]);

        vm.expectEmit(true, true, false, false, address(counter));
        emit UsageCounter.ProcessAttributed(pid, DESIGN);
        _recordRoot(counter, o[0], DESIGN);

        (bytes32 design, bool counted, uint8 period) = counter.processUse(pid);
        assertEq(design, DESIGN, "the process is attributed to the design its first order names");
        assertTrue(counted, "and is a use");
        assertEq(period, 0, "in the open period");

        _recordSeller(counter, o[1]);
        (design,,) = counter.processUse(pid);
        assertEq(design, DESIGN, "a later count changes nothing of it");
    }

    /// An order whose signed `processId` is not zero cannot attribute, even
    /// with a valid proof of its own provenance leaf.
    function test_nonRootOrderCannotAttribute() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 11);
        vm.expectRevert(UsageCounter.NotRootOrder.selector);
        counter.recordUse(o[1], AGR, DESIGN, _proof(DESIGN));
        (bytes32 design,,) = counter.processUse(_pid(o[0]));
        assertEq(design, bytes32(0), "nothing is attributed");
    }

    /// A first order whose agreement holds a second provenance leaf, naming
    /// another process design, credits only the one presented first; the
    /// other is refused on the direct path and skipped on the batch path.
    function test_secondProcessDesignNeverCredited() public {
        bytes32[] memory leaves = new bytes32[](3);
        leaves[0] = AgreementTestHelper.leafFor(CARGO_KEY, CLAUSE_DATA);
        leaves[1] = AgreementTestHelper.leafFor(PROVENANCE_LEAF, AgreementTestHelper.provenanceLeaf(AGR, DESIGN));
        leaves[2] = AgreementTestHelper.leafFor(PROVENANCE_LEAF, AgreementTestHelper.provenanceLeaf(AGR, DESIGN2));
        uint256[] memory keys = new uint256[](1);
        keys[0] = SELLER1_KEY;
        CommitmentTypes.Commitment[] memory o =
            _resolve(buyer, BUYER_KEY, _list(seller1), keys, AgreementTestHelper.rootFor(leaves), 12);
        bytes32 pid = _pid(o[0]);

        counter.recordUse(o[0], AGR, DESIGN, AgreementTestHelper.proofFor(leaves, 1));

        vm.expectRevert(abi.encodeWithSelector(UsageCounter.AttributedElsewhere.selector, pid, DESIGN));
        counter.recordUse(o[0], AGR, DESIGN2, AgreementTestHelper.proofFor(leaves, 2));

        UsageCounter.BatchUse[] memory u = new UsageCounter.BatchUse[](1);
        u[0] = UsageCounter.BatchUse(DESIGN2, pid, seller2);
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, u);

        _assertAccrual(counter, DESIGN, 0, 1, 1);
        _assertAccrual(counter, DESIGN2, 0, 0, 0);
        (bytes32 design,,) = counter.processUse(pid);
        assertEq(design, DESIGN, "the attribution never changes");
    }

    /// Before its first order has attributed it, a process's other orders
    /// have nothing to count under, and are refused; once it is attributed
    /// they count with no proof.
    function test_nonRootBeforeAttributionReverts() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 13);
        bytes32 pid = _pid(o[0]);

        vm.expectRevert(abi.encodeWithSelector(UsageCounter.ProcessNotAttributed.selector, pid));
        _recordSeller(counter, o[1]);

        _recordRoot(counter, o[0], DESIGN);
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 1, 2);
    }

    /// The first order may be counted again with no proof once its process
    /// is attributed; the attribution alone is what the proof was for.
    function test_theRootOrderCountsWithoutAProofOnceAttributed() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller4), 14);
        vm.warp(SEASONED + 10);
        // seller4 restakes, so its count is refused but the attribution stands.
        vm.prank(seller4);
        members.requestWithdrawal();
        vm.prank(seller4);
        members.register("ipfs://again");

        _recordRoot(counter, o[0], DESIGN);
        (bytes32 design, bool counted,) = counter.processUse(_pid(o[0]));
        assertEq(design, DESIGN, "the attribution is kept when the count is refused");
        assertFalse(counted, "and no use is counted yet");
        _assertAccrual(counter, DESIGN, 0, 0, 0);

        vm.warp(SEASONED + 10 + SEASONING);
        _recordSeller(counter, o[0]);
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    // ── E-26: seasoning ─────────────────────────────────────────────

    /// A seller whose stake has not stood for the seasoning time adds no
    /// breadth: its count is refused, and it counts once seasoned.
    function test_unseasonedSellerAddsNoBreadth() public {
        address fresh = vm.addr(0x55);
        vm.prank(fresh);
        members.register("ipfs://fresh");
        uint64 freshSince = uint64(block.timestamp);

        address[] memory sellers = _list(seller1, fresh);
        uint256[] memory keys = new uint256[](2);
        (keys[0], keys[1]) = (SELLER1_KEY, 0x55);
        token.mint(fresh, 1_000_000 ether);
        vm.prank(fresh);
        token.approve(address(core), type(uint256).max);
        CommitmentTypes.Commitment[] memory o =
            _resolve(buyer, BUYER_KEY, sellers, keys, AgreementTestHelper.rootFor(_leaves(DESIGN)), 20);

        _recordRoot(counter, o[0], DESIGN);
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.SellerNotSeasoned.selector, fresh));
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 1, 1);

        vm.warp(freshSince + SEASONING - 1);
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.SellerNotSeasoned.selector, fresh));
        _recordSeller(counter, o[1]);

        vm.warp(freshSince + SEASONING);
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 1, 2);
    }

    /// A stake withdrawn and begun again seasons again from its new start.
    function test_reRegisterRestartsSeasoning() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 21);
        _recordRoot(counter, o[0], DESIGN);

        vm.prank(seller2);
        members.requestWithdrawal();
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.SellerNotStaked.selector, seller2));
        _recordSeller(counter, o[1]);

        vm.prank(seller2);
        members.register("ipfs://again");
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.SellerNotSeasoned.selector, seller2));
        _recordSeller(counter, o[1]);

        vm.warp(block.timestamp + SEASONING);
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 1, 2);
    }

    /// A process design registered less than the seasoning time ago counts
    /// nothing; the first order still attributes its process to it.
    function test_unseasonedProcessDesignCountsNothing() public {
        stake.setRegisteredAt(DESIGN, uint64(block.timestamp));
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 22);

        _recordRoot(counter, o[0], DESIGN);
        (bytes32 design, bool counted,) = counter.processUse(_pid(o[0]));
        assertEq(design, DESIGN, "attributed");
        assertFalse(counted, "but not a use");
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.ProcessDesignNotSeasoned.selector, DESIGN));
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 0, 0);
        assertEq(counter.totalScoreIn(0), 0);

        vm.warp(block.timestamp + SEASONING);
        _recordSeller(counter, o[0]);
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 1, 2);
    }

    /// The process design's seasoning, at its boundary: refused one second
    /// before `registeredAt + seasoning`, counted at it.
    function test_aProcessDesignSeasonsAtItsBoundary() public {
        uint64 at = uint64(block.timestamp);
        stake.setRegisteredAt(DESIGN, at);
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 25);
        _recordRoot(counter, o[0], DESIGN);
        vm.warp(at + SEASONING - 1);
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.ProcessDesignNotSeasoned.selector, DESIGN));
        _recordSeller(counter, o[0]);
        vm.warp(at + SEASONING);
        _recordSeller(counter, o[0]);
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    /// A process design with no live stake counts nothing.
    function test_aProcessDesignWithNoLiveStakeCountsNothing() public {
        stake.kill(DESIGN);
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 23);
        _recordRoot(counter, o[0], DESIGN);
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.ProcessDesignNotLive.selector, DESIGN));
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 0, 0);
    }

    /// The seasoning is read at the count, from the block's time: the same
    /// use refused before the boundary counts at it.
    function test_seasoningIsReadAtTheCount() public {
        vm.warp(STAKED_AT);
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 24);
        _recordRoot(counter, o[0], DESIGN);
        _assertAccrual(counter, DESIGN, 0, 0, 0);
        vm.warp(SEASONED - 1);
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.SellerNotSeasoned.selector, seller1));
        _recordSeller(counter, o[0]);
        vm.warp(SEASONED);
        _recordSeller(counter, o[0]);
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    function test_seasoningIsADeployConstant() public view {
        assertEq(counter.seasoning(), SEASONING);
    }

    // ── Counting once, and the period rule ──────────────────────────

    function test_aSellerOfAProcessCountsOnce() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 30);
        _recordRoot(counter, o[0], DESIGN);
        vm.expectRevert(UsageCounter.AlreadyCounted.selector);
        _recordSeller(counter, o[0]);
    }

    /// One buyer buys one process: a process is one use of its process
    /// design however many sellers it has, and every seller is breadth.
    function test_aProcessIsOneUse_andEverySellerIsBreadth() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2, seller3), 31);
        _recordRoot(counter, o[0], DESIGN);
        _recordSeller(counter, o[2]);
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 1, 3);
    }

    /// Two orders of one seller in one process are one use and one seller.
    function test_twoOrdersOfOneSellerInOneProcessAreOneSeller() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller1), 32);
        _recordRoot(counter, o[0], DESIGN);
        vm.expectRevert(UsageCounter.AlreadyCounted.selector);
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    /// The tally of a process does not depend on the sequence its non-first
    /// orders are presented in.
    function testFuzz_theTallyIsTheSameInEverySequence(bool reversed) public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2, seller3), 33);
        _recordRoot(counter, o[0], DESIGN);
        if (reversed) {
            _recordSeller(counter, o[2]);
            _recordSeller(counter, o[1]);
        } else {
            _recordSeller(counter, o[1]);
            _recordSeller(counter, o[2]);
        }
        _assertAccrual(counter, DESIGN, 0, 1, 3);
    }

    function test_aSecondProcessIsASecondUse() public {
        CommitmentTypes.Commitment[] memory a = _process(DESIGN, _list(seller1), 34);
        CommitmentTypes.Commitment[] memory b = _process(DESIGN, _list(seller1), 35);
        _recordRoot(counter, a[0], DESIGN);
        _recordRoot(counter, b[0], DESIGN);
        _assertAccrual(counter, DESIGN, 0, 2, 1);
    }

    function test_manyBuyersOneSellerIsVolumeNotBreadth() public {
        CommitmentTypes.Commitment[] memory a = _processOf(buyer, BUYER_KEY, DESIGN, _list(seller1), 36);
        CommitmentTypes.Commitment[] memory b = _processOf(buyer2, BUYER2_KEY, DESIGN, _list(seller1), 37);
        _recordRoot(counter, a[0], DESIGN);
        _recordRoot(counter, b[0], DESIGN);
        _assertAccrual(counter, DESIGN, 0, 2, 1);
    }

    /// Processes under two process designs never share a tally.
    function test_twoProcessDesignsKeepTwoTallies() public {
        CommitmentTypes.Commitment[] memory a = _process(DESIGN, _list(seller1, seller2), 38);
        CommitmentTypes.Commitment[] memory b = _process(DESIGN2, _list(seller3), 39);
        _recordRoot(counter, a[0], DESIGN);
        _recordSeller(counter, a[1]);
        _recordRoot(counter, b[0], DESIGN2);
        _assertAccrual(counter, DESIGN, 0, 1, 2);
        _assertAccrual(counter, DESIGN2, 0, 1, 1);
        assertEq(counter.totalScoreIn(0), _score(counter, 1, 2) + _score(counter, 1, 1), "the total is their sum");
    }

    /// A process belongs whole to the period its first counted seller was
    /// counted in: a later seller of it adds nothing in a later period.
    function test_aProcessCountedInAnEarlierPeriodAddsNothingLater() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 40);
        _recordRoot(counter, o[0], DESIGN);
        vm.warp(GENESIS + PERIOD);
        assertEq(counter.currentPeriod(), 1);
        vm.expectRevert(UsageCounter.AlreadyCounted.selector);
        _recordSeller(counter, o[1]);
        _assertAccrual(counter, DESIGN, 1, 0, 0);
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    /// A process attributed but not yet a use in one period becomes a use in
    /// the period its first seller is counted in.
    function test_aProcessAttributedInOnePeriodIsAUseWhereItsFirstSellerCounts() public {
        stake.setRegisteredAt(DESIGN, uint64(block.timestamp));
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 41);
        _recordRoot(counter, o[0], DESIGN);
        vm.warp(GENESIS + PERIOD);
        _recordSeller(counter, o[0]);
        _assertAccrual(counter, DESIGN, 0, 0, 0);
        _assertAccrual(counter, DESIGN, 1, 1, 1);
    }

    // ── Periods, by arithmetic ──────────────────────────────────────

    function test_periodsAreArithmetic() public {
        assertEq(counter.periodCount(), 256, "256 periods");
        assertEq(counter.genesis(), GENESIS);
        assertEq(counter.periodLength(), PERIOD);

        vm.warp(GENESIS);
        assertEq(counter.currentPeriod(), 0);
        vm.warp(GENESIS + PERIOD - 1);
        assertEq(counter.currentPeriod(), 0);
        assertFalse(counter.periodClosed(0));
        vm.warp(GENESIS + PERIOD);
        assertEq(counter.currentPeriod(), 1);
        assertTrue(counter.periodClosed(0));
        assertFalse(counter.periodClosed(1));
        assertEq(counter.periodEnd(0), GENESIS + PERIOD);
        assertEq(counter.periodEnd(255), uint256(GENESIS) + 256 * uint256(PERIOD));

        vm.warp(uint256(GENESIS) + 255 * uint256(PERIOD));
        assertEq(counter.currentPeriod(), 255, "the last period");
        vm.warp(uint256(GENESIS) + 256 * uint256(PERIOD));
        assertTrue(counter.periodClosed(255));
        vm.expectRevert(UsageCounter.AccrualClosed.selector);
        counter.currentPeriod();
    }

    function test_noPeriodIsOpenBeforeGenesis() public {
        UsageCounter later = new UsageCounter(
            address(core), address(members), address(stake), batchVerifier, 1, SEASONING, 10_000_000, PERIOD
        );
        vm.expectRevert(UsageCounter.AccrualNotOpen.selector);
        later.currentPeriod();
        assertFalse(later.periodClosed(0));
    }

    function test_usageBucketsIntoTheOpenPeriod() public {
        vm.warp(GENESIS + PERIOD + 5);
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 50);
        _recordRoot(counter, o[0], DESIGN);
        _assertAccrual(counter, DESIGN, 1, 1, 1);
        _assertAccrual(counter, DESIGN, 0, 0, 0);
    }

    function test_aClosedPeriodStopsMoving() public {
        CommitmentTypes.Commitment[] memory a = _process(DESIGN, _list(seller1), 51);
        _recordRoot(counter, a[0], DESIGN);
        uint256 closedTotal = counter.totalScoreIn(0);
        vm.warp(GENESIS + PERIOD);
        CommitmentTypes.Commitment[] memory b = _process(DESIGN, _list(seller2), 52);
        _recordRoot(counter, b[0], DESIGN);
        assertEq(counter.totalScoreIn(0), closedTotal, "period 0 no longer moves");
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    function test_accrualClosesAfterTheLastPeriod() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 53);
        vm.warp(uint256(GENESIS) + 256 * uint256(PERIOD));
        vm.expectRevert(UsageCounter.AccrualClosed.selector);
        _recordRoot(counter, o[0], DESIGN);
    }

    // ── Scoring ─────────────────────────────────────────────────────

    function test_icbrtMatchesCubes() public view {
        assertEq(counter.icbrt(0), 0);
        assertEq(counter.icbrt(1), 1);
        assertEq(counter.icbrt(7), 1);
        assertEq(counter.icbrt(8), 2);
        assertEq(counter.icbrt(26), 2);
        assertEq(counter.icbrt(27), 3);
        assertEq(counter.icbrt(1e18), 1e6);
        assertEq(counter.icbrt(type(uint256).max), 48740834812604276470692694);
    }

    /// The defining property, over the whole uint256 domain the function accepts.
    function testFuzz_icbrtIsFloorCubeRoot(uint256 n) public view {
        uint256 root = counter.icbrt(n);
        assertLe(root * root * root, n);
        if (root + 1 <= 48740834812604276470692694) {
            assertGt((root + 1) * (root + 1) * (root + 1), n);
        }
    }

    /// @dev A seller beyond the fixture's, staked long enough to be seasoned.
    function _staked(uint256 i) internal returns (address who) {
        who = address(uint160(0x5E11E000 + i));
        if (!members.registered(who)) {
            // The cheatcode, not `block.timestamp`: the IR build may read the
            // opcode again after the warp, and the clock would never come back.
            uint256 now_ = vm.getBlockTimestamp();
            vm.warp(STAKED_AT);
            vm.prank(who);
            members.register("ipfs://a-staked-seller");
            vm.warp(now_);
        }
    }

    /// @dev `c` processes of `design` on the batch path, each attributed by
    ///      its own first use, carried by `d` distinct seasoned sellers.
    function _cd(bytes32 design, uint64 c, uint64 d, uint256 seed) internal returns (UsageCounter.BatchUse[] memory u) {
        require(c >= d && d > 0, "c >= d > 0");
        u = new UsageCounter.BatchUse[](c);
        for (uint256 i = 0; i < c; ++i) {
            u[i] =
                UsageCounter.BatchUse(design, keccak256(abi.encode("batch-process", seed, i)), _staked(i < d ? i : 0));
        }
    }

    /// @dev Count `c` uses of `design` by `d` sellers on the batch route, in
    ///      chunks of 1,000, and return the score the counter stored.
    function _scoreAfter(bytes32 design, uint64 c, uint64 d, uint256 seed) internal returns (uint256) {
        UsageCounter.BatchUse[] memory all = _cd(design, c, d, seed);
        for (uint256 from = 0; from < all.length; from += 1000) {
            uint256 to = from + 1000 < all.length ? from + 1000 : all.length;
            UsageCounter.BatchUse[] memory chunk = new UsageCounter.BatchUse[](to - from);
            for (uint256 i = from; i < to; ++i) {
                chunk[i - from] = all[i];
            }
            vm.prank(batchVerifier);
            counter.applyBatchAccrual(0, PROVENANCE_LEAF, chunk);
        }
        (uint64 cc, uint64 dd, uint256 score) = counter.accrualOf(design, 0);
        assertEq(cc, c, "the counter counted every use");
        assertEq(dd, d, "the counter counted every seller once");
        return score;
    }

    /// Real usage never saturates: each figure is the cube root of
    /// `c · d² · 1e18`, written out, never computed by the counter.
    function test_scoreDoesNotSaturateAtRealUsage() public {
        assertEq(_scoreAfter(keccak256("s-4-2"), 4, 2, 1), 2519842);
        assertEq(_scoreAfter(keccak256("s-5-2"), 5, 2, 2), 2714417);
        assertEq(_scoreAfter(keccak256("s-100-10"), 100, 10, 3), 21544346);
        assertEq(_scoreAfter(keccak256("s-1000-50"), 1000, 50, 4), 135720880);
    }

    /// One more use by a counted seller raises the score; one more by a new
    /// seller raises it further.
    function testFuzz_scoreSeparatesRealUsage(uint64 c, uint64 d) public {
        c = uint64(bound(c, 1, 32));
        d = uint64(bound(d, 1, c));
        bytes32 design = keccak256(abi.encode("separation", c, d));
        uint256 base = _scoreAfter(design, c, d, 6);

        UsageCounter.BatchUse[] memory one = new UsageCounter.BatchUse[](1);
        one[0] = UsageCounter.BatchUse(design, keccak256(abi.encode("one-more", c, d)), _staked(0));
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, one);
        uint256 moreUse = counter.scoreOf(design, 0);
        assertGt(moreUse, base, "one more use raises the score");

        one[0] = UsageCounter.BatchUse(design, keccak256(abi.encode("a-new-seller", c, d)), _staked(d));
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, one);
        uint256 moreSeller = counter.scoreOf(design, 0);
        assertGt(moreSeller - moreUse, moreUse - base, "a new seller's use raises the score more than a repeat");
    }

    // ── The minimum-support floor ───────────────────────────────────

    function test_floor_belowFloorAccruesButScoresZero() public {
        UsageCounter floored = _newCounter(3);
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 60);
        _recordRoot(floored, o[0], DESIGN);
        _recordSeller(floored, o[1]);
        (uint64 c, uint64 d, uint256 score) = floored.accrualOf(DESIGN, 0);
        assertEq(c, 1);
        assertEq(d, 2);
        assertEq(score, 0, "two sellers are below the floor of three");
        assertEq(floored.totalScoreIn(0), 0);
    }

    function test_floor_crossingSpringsTheFullScore() public {
        UsageCounter floored = _newCounter(3);
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2, seller3), 61);
        _recordRoot(floored, o[0], DESIGN);
        _recordSeller(floored, o[1]);
        _recordSeller(floored, o[2]);
        (,, uint256 score) = floored.accrualOf(DESIGN, 0);
        assertEq(score, floored.icbrt(1 * 9 * 1e18), "the full score at the third seller");
        assertEq(floored.totalScoreIn(0), score);
    }

    function test_floor_isMetBySellersOnEitherRoute() public {
        UsageCounter floored = new UsageCounter(
            address(core), address(members), address(stake), address(this), 3, SEASONING, GENESIS, PERIOD
        );
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1, seller2), 62);
        _recordRoot(floored, o[0], DESIGN);
        _recordSeller(floored, o[1]);
        UsageCounter.BatchUse[] memory u = new UsageCounter.BatchUse[](1);
        u[0] = UsageCounter.BatchUse(DESIGN, keccak256("a-batch-process"), seller3);
        floored.applyBatchAccrual(0, PROVENANCE_LEAF, u);
        (uint64 c, uint64 d, uint256 score) = floored.accrualOf(DESIGN, 0);
        assertEq(c, 2);
        assertEq(d, 3, "three distinct sellers across both routes");
        assertEq(score, floored.icbrt(2 * 9 * 1e18));
    }

    function test_floor_isADeployConstant() public {
        assertEq(counter.minSellers(), 1);
        assertEq(_newCounter(3).minSellers(), 3);
    }

    // ── The worked example (plan § A) ───────────────────────────────

    /// Process design D composes two agreements. P1: buyer B, seller S1
    /// first, then S2 and S3. P2: S1 first, then S2 and S4. Floor 3. Only
    /// D counts: after P1 it is (c 1, d 3, score cbrt 9); after P2 it is
    /// (c 2, d 4, score cbrt 32), or (c 2, d 3, score cbrt 18) while S4 is
    /// not yet seasoned. No clause and no registered agreement is counted.
    function test_theWorkedExample() public {
        UsageCounter floored = _newCounter(3);
        CommitmentTypes.Commitment[] memory p1 = _process(DESIGN, _list(seller1, seller2, seller3), 70);
        _recordRoot(floored, p1[0], DESIGN);
        _recordSeller(floored, p1[1]);
        _recordSeller(floored, p1[2]);
        (uint64 c, uint64 d, uint256 score) = floored.accrualOf(DESIGN, 0);
        assertEq(c, 1);
        assertEq(d, 3);
        assertEq(score, 2_080_083, "cbrt(9e18)");

        // S4 restakes now, so it is not seasoned for the second process.
        vm.prank(seller4);
        members.requestWithdrawal();
        vm.prank(seller4);
        members.register("ipfs://again");
        uint256 snap = vm.snapshotState();

        CommitmentTypes.Commitment[] memory p2 = _process(DESIGN, _list(seller1, seller2, seller4), 80);
        _recordRoot(floored, p2[0], DESIGN);
        _recordSeller(floored, p2[1]);
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.SellerNotSeasoned.selector, seller4));
        _recordSeller(floored, p2[2]);
        (c, d, score) = floored.accrualOf(DESIGN, 0);
        assertEq(c, 2);
        assertEq(d, 3);
        assertEq(score, 2_620_741, "cbrt(18e18): S4 not yet seasoned");

        vm.revertToState(snap);
        vm.warp(block.timestamp + SEASONING);
        p2 = _process(DESIGN, _list(seller1, seller2, seller4), 80);
        _recordRoot(floored, p2[0], DESIGN);
        _recordSeller(floored, p2[1]);
        _recordSeller(floored, p2[2]);
        (c, d, score) = floored.accrualOf(DESIGN, 0);
        assertEq(c, 2);
        assertEq(d, 4);
        assertEq(score, 3_174_802, "cbrt(32e18)");
        assertEq(floored.totalScoreIn(0), score, "the period holds the process design's score alone");
    }

    // ── The batch path ──────────────────────────────────────────────

    function _one(bytes32 design, bytes32 processId, address seller)
        internal
        pure
        returns (UsageCounter.BatchUse[] memory u)
    {
        u = new UsageCounter.BatchUse[](1);
        u[0] = UsageCounter.BatchUse(design, processId, seller);
    }

    function test_batch_onlyTheBatchVerifierWrites() public {
        UsageCounter.BatchUse[] memory u = _one(DESIGN, keccak256("p"), seller1);
        vm.expectRevert(UsageCounter.NotBatchVerifier.selector);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, u);
    }

    function test_batch_requiresTheOpenPeriod() public {
        UsageCounter.BatchUse[] memory u = _one(DESIGN, keccak256("p"), seller1);
        vm.prank(batchVerifier);
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.PeriodMismatch.selector, uint8(0), uint8(1)));
        counter.applyBatchAccrual(1, PROVENANCE_LEAF, u);
    }

    function test_batch_rejectsAForeignProvenanceLeaf() public {
        UsageCounter.BatchUse[] memory u = _one(DESIGN, keccak256("p"), seller1);
        vm.prank(batchVerifier);
        vm.expectRevert(
            abi.encodeWithSelector(UsageCounter.ProvenanceLeafMismatch.selector, PROVENANCE_LEAF, bytes32(uint256(1)))
        );
        counter.applyBatchAccrual(0, bytes32(uint256(1)), u);
    }

    /// A use naming a process design is the guest's proof that the process's
    /// first order names it: it attributes, and counts.
    function test_batch_aFirstUseAttributes() public {
        bytes32 pid = keccak256("a-batch-process");
        vm.prank(batchVerifier);
        vm.expectEmit(true, true, false, false, address(counter));
        emit UsageCounter.ProcessAttributed(pid, DESIGN);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, pid, seller1));
        (bytes32 design,,) = counter.processUse(pid);
        assertEq(design, DESIGN);
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    /// A use naming no process design counts under the stored attribution,
    /// and is skipped while there is none.
    function test_batch_aSellerUseCountsUnderTheStoredAttribution() public {
        bytes32 pid = keccak256("a-batch-process");
        vm.startPrank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(bytes32(0), pid, seller2));
        _assertAccrual(counter, DESIGN, 0, 0, 0);
        assertFalse(counter.sellerCounted(pid, seller2), "skipped while unattributed");

        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, pid, seller1));
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(bytes32(0), pid, seller2));
        vm.stopPrank();
        _assertAccrual(counter, DESIGN, 0, 1, 2);
    }

    function test_batch_unseasonedSellerIsSkipped() public {
        address fresh = address(0xF4E5);
        vm.prank(fresh);
        members.register("ipfs://fresh");
        bytes32 pid = keccak256("a-batch-process");
        vm.startPrank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, pid, seller1));
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(bytes32(0), pid, fresh));
        vm.stopPrank();
        _assertAccrual(counter, DESIGN, 0, 1, 1);
        assertFalse(counter.sellerCounted(pid, fresh));
    }

    function test_batch_unseasonedProcessDesignIsSkipped_butAttributed() public {
        stake.setRegisteredAt(DESIGN, uint64(block.timestamp));
        bytes32 pid = keccak256("a-batch-process");
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, pid, seller1));
        (bytes32 design, bool counted,) = counter.processUse(pid);
        assertEq(design, DESIGN, "attributed");
        assertFalse(counted, "not a use");
        _assertAccrual(counter, DESIGN, 0, 0, 0);
    }

    function test_batch_anUnstakedSellerIsSkipped() public {
        bytes32 pid = keccak256("a-batch-process");
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, pid, address(0x0123)));
        _assertAccrual(counter, DESIGN, 0, 0, 0);
    }

    function test_batch_aRepeatIsSkipped() public {
        bytes32 pid = keccak256("a-batch-process");
        vm.startPrank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, pid, seller1));
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, pid, seller1));
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(bytes32(0), pid, seller1));
        vm.stopPrank();
        _assertAccrual(counter, DESIGN, 0, 1, 1);
    }

    function test_batch_aLaterPeriodAddsNothingForAnEarlierPeriodsProcess() public {
        bytes32 pid = keccak256("a-batch-process");
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, pid, seller1));
        vm.warp(GENESIS + PERIOD);
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(1, PROVENANCE_LEAF, _one(bytes32(0), pid, seller2));
        _assertAccrual(counter, DESIGN, 1, 0, 0);
        assertFalse(counter.sellerCounted(pid, seller2));
    }

    /// A use is a use whichever route brought it: one tally, one seller set.
    function test_oneTally_aSellerOnBothRoutesIsOneSeller() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 90);
        _recordRoot(counter, o[0], DESIGN);
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, keccak256("a-batch-process"), seller1));
        _assertAccrual(counter, DESIGN, 0, 2, 1);
    }

    function test_batch_anEmptyBatchSettlesAfterAccrualCloses() public {
        vm.warp(uint256(GENESIS) + 256 * uint256(PERIOD));
        vm.prank(batchVerifier);
        counter.applyBatchAccrual(7, PROVENANCE_LEAF, new UsageCounter.BatchUse[](0));
    }

    function test_batch_revertsOnceAccrualClosesIfItCarriesUses() public {
        vm.warp(uint256(GENESIS) + 256 * uint256(PERIOD));
        vm.prank(batchVerifier);
        vm.expectRevert(UsageCounter.AccrualClosed.selector);
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _one(DESIGN, keccak256("p"), seller1));
    }

    // ── The constructor ─────────────────────────────────────────────

    function test_constructor_rejectsZeroAddresses() public {
        vm.expectRevert(UsageCounter.ZeroAddress.selector);
        new UsageCounter(address(0), address(members), address(stake), batchVerifier, 1, SEASONING, GENESIS, PERIOD);
        vm.expectRevert(UsageCounter.ZeroAddress.selector);
        new UsageCounter(address(core), address(0), address(stake), batchVerifier, 1, SEASONING, GENESIS, PERIOD);
        vm.expectRevert(UsageCounter.ZeroAddress.selector);
        new UsageCounter(address(core), address(members), address(0), batchVerifier, 1, SEASONING, GENESIS, PERIOD);
        vm.expectRevert(UsageCounter.ZeroAddress.selector);
        new UsageCounter(address(core), address(members), address(stake), address(0), 1, SEASONING, GENESIS, PERIOD);
    }

    function test_constructor_rejectsZeroMinSellers() public {
        vm.expectRevert(UsageCounter.ZeroMinSellers.selector);
        new UsageCounter(address(core), address(members), address(stake), batchVerifier, 0, SEASONING, GENESIS, PERIOD);
    }

    function test_constructor_rejectsAZeroPeriodLength() public {
        vm.expectRevert(UsageCounter.ZeroPeriodLength.selector);
        new UsageCounter(address(core), address(members), address(stake), batchVerifier, 1, SEASONING, GENESIS, 0);
    }

    // ── Gas anchor ──────────────────────────────────────────────────

    /// @notice The execution gas of one first-order `recordUse`, cold: the
    ///         attribution, the provenance proof, the two registry reads and
    ///         the count. A drift alarm, not a micro-benchmark: it excludes
    ///         the transaction's base cost and calldata.
    uint256 internal constant RECORD_USE_GAS = 280_000; // measured 264,338 at its first run

    function test_Gas_recordUseStaysAtItsAnchor() public {
        CommitmentTypes.Commitment[] memory o = _process(DESIGN, _list(seller1), 0xA45);
        bytes32[] memory proof = _proof(DESIGN);
        uint256 before = gasleft();
        counter.recordUse(o[0], AGR, DESIGN, proof);
        uint256 used = before - gasleft();
        emit log_named_uint("recordUse_exec_gas", used);
        assertGe(used, 60_000, "recordUse got unexpectedly cheap - did a gate get dropped?");
        assertLe(used, RECORD_USE_GAS, "recordUse exceeded its anchor - re-measure");
    }
}
