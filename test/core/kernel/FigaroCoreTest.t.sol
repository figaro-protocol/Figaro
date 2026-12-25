// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/mocks/MockPermitToken.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";
import {FigaroCoreFixture} from "test/helpers/FigaroCoreFixture.sol";

/// @title FigaroCoreTest — Core invariant tests for the enforcement-only FigaroCore
contract FigaroCoreTest is FigaroCoreFixture {
    using CommitmentTypes for CommitmentTypes.Commitment;

    function setUp() public {
        // A fixed start time keeps block.timestamp concrete, so a symbolic-execution
        // prover (Kontrol) can evaluate the deadlines and the digests that vm.sign signs.
        vm.warp(1_700_000_000);
        _deployCoreAndFundParties();
    }

    // ═══════════════════════════════════════════════════════════════
    // 1: Root order sets accumulator correctly
    // ═══════════════════════════════════════════════════════════════

    function test_rootOrder_setsAccumulator() public {
        uint256 payment = 50 ether;
        (bytes32 processId,,) = _commitRoot(payment, 1);

        (address rootBuyer, IERC20 token_, uint256 cumValue, uint256 activeCount) = core.processes(processId);
        assertEq(rootBuyer, buyer, "root buyer");
        assertEq(address(token_), address(token), "token set by root");
        assertEq(cumValue, payment, "cumulative == payment for root");
        assertEq(activeCount, 1, "one active order");
    }

    // ═══════════════════════════════════════════════════════════════
    // 4: Three sub-orders — accumulator advances correctly
    // ═══════════════════════════════════════════════════════════════

    function test_threeSubOrders_accumulatorAdvancesCorrectly() public {
        (bytes32 processId,,) = _commitRoot(10 ether, 1);

        _commitSub(processId, seller2, 20 ether, 30 ether, SELLER2_KEY, 2);
        (,, uint256 cumValue, uint256 activeCount) = core.processes(processId);
        assertEq(cumValue, 30 ether, "accumulator advanced by the first sub-order");
        assertEq(activeCount, 2, "two active orders");

        _commitSub(processId, seller3, 15 ether, 45 ether, SELLER3_KEY, 3);
        _commitSub(processId, seller1, 5 ether, 50 ether, SELLER1_KEY, 4);

        (,, cumValue, activeCount) = core.processes(processId);
        assertEq(cumValue, 50 ether, "cumulative: 10+20+15+5");
        assertEq(activeCount, 4, "four active orders");
    }

    // ═══════════════════════════════════════════════════════════════
    // 4b: Two sellers' sub-orders signed for one running total race
    //     (docs/THREAT_MODEL.md C-10)
    // ═══════════════════════════════════════════════════════════════

    function test_subOrder_staleRunningTotal_reverts() public {
        (bytes32 processId,,) = _commitRoot(50 ether, 1);

        // Two sellers each sign a sub-order for the running total 80.
        _commitSub(processId, seller2, 30 ether, 80 ether, SELLER2_KEY, 2);

        // The second finds the process at 80 already: it would bring it to 110.
        uint256 seller3Before = token.balanceOf(seller3);
        CommitmentTypes.Commitment memory late = _subCommitment(processId, seller3, 30 ether, 80 ether, 3);
        vm.expectRevert(abi.encodeWithSelector(FigaroCore.RunningTotalMismatch.selector, 80 ether, 110 ether));
        _commitSigned(late, SELLER3_KEY);

        (,, uint256 cumValue, uint256 activeCount) = core.processes(processId);
        assertEq(cumValue, 80 ether, "the refused order moved no running total");
        assertEq(activeCount, 2, "the refused order is not active");
        assertEq(token.balanceOf(seller3), seller3Before, "the refused seller bonded nothing");

        // Signed again for the running total the process now reaches, it commits.
        _commitSub(processId, seller3, 30 ether, 110 ether, SELLER3_KEY, 3);
        (,, cumValue, activeCount) = core.processes(processId);
        assertEq(cumValue, 110 ether, "the order signed again advanced the running total");
        assertEq(activeCount, 3, "three active orders");
    }

    // ═══════════════════════════════════════════════════════════════
    // 5: Seller bond scales with cumulative value
    // ═══════════════════════════════════════════════════════════════

    function test_sellerBond_scalesWithRunningTotal() public {
        (bytes32 processId,,) = _commitRoot(10 ether, 1);

        uint256 seller2Before = token.balanceOf(seller2);
        _commitSub(processId, seller2, 20 ether, 30 ether, SELLER2_KEY, 2);
        uint256 seller2After = token.balanceOf(seller2);

        // seller2 bonds 2 × cumValue = 2 × 30 = 60
        assertEq(seller2Before - seller2After, 60 ether, "seller bonds 2x cumulative");
    }

    // ═══════════════════════════════════════════════════════════════
    // 7: Root buyer can resolve
    // ═══════════════════════════════════════════════════════════════

    /// @dev Resolving pays each seller twice its running total plus its
    ///      payment, refunds the buyer the rest of its bond, marks every order
    ///      resolved, closes the process, and emits one `OrderResolved` per
    ///      order and one `ProcessResolved`. Two orders, so the second seller's
    ///      running total (80) differs from its payment (30).
    function test_rootBuyer_canResolve() public {
        (bytes32 processId, bytes32 rootHash, CommitmentTypes.Commitment memory rootC) = _commitRoot(50 ether, 1);
        (bytes32 subHash, CommitmentTypes.Commitment memory subC) =
            _commitSub(processId, seller2, 30 ether, 80 ether, SELLER2_KEY, 2);

        CommitmentTypes.Commitment[] memory commitments = SigningTestHelper.listOf(rootC, subC);

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 s1Before = token.balanceOf(seller1);
        uint256 s2Before = token.balanceOf(seller2);
        uint256 coreBefore = token.balanceOf(address(core));
        assertEq(coreBefore, 2 * 50 ether + 2 * 50 ether + 2 * 30 ether + 2 * 80 ether, "the four bonds are held");

        vm.expectEmit(true, true, false, true, address(core));
        emit OrderEvents.OrderResolved(rootHash, processId, 2 * 50 ether + 50 ether, 50 ether);
        vm.expectEmit(true, true, false, true, address(core));
        emit OrderEvents.OrderResolved(subHash, processId, 2 * 80 ether + 30 ether, 30 ether);
        vm.expectEmit(true, true, false, true, address(core));
        emit OrderEvents.ProcessResolved(processId, buyer, 2);

        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        assertEq(token.balanceOf(seller1) - s1Before, 150 ether, "seller 1: 2 x running total + payment");
        assertEq(token.balanceOf(seller2) - s2Before, 190 ether, "seller 2: 2 x running total + payment");
        assertEq(token.balanceOf(buyer) - buyerBefore, 80 ether, "buyer: its bond less the payments");
        assertEq(token.balanceOf(address(core)), 0, "the Core keeps nothing");
        assertEq(core.orderStatus(rootHash), 2, "root order resolved");
        assertEq(core.orderStatus(subHash), 2, "sub-order resolved");
        (,,, uint256 activeOrderCount) = core.processes(processId);
        assertEq(activeOrderCount, 0, "the process is closed");
    }

    // ═══════════════════════════════════════════════════════════════
    // 8: Outsider cannot resolve
    // ═══════════════════════════════════════════════════════════════

    function test_outsider_cannotResolve() public {
        (bytes32 processId,, CommitmentTypes.Commitment memory rootC) = _commitRoot(50 ether, 1);

        CommitmentTypes.Commitment[] memory commitments = SigningTestHelper.listOf(rootC);

        vm.prank(outsider);
        vm.expectRevert(FigaroCore.NotProcessBuyer.selector);
        core.resolveProcess(processId, commitments);
    }

    // ═══════════════════════════════════════════════════════════════
    // 11: Sub-order bonds use process token
    // ═══════════════════════════════════════════════════════════════

    function test_subOrder_bondsUseProcessToken() public {
        (bytes32 processId,,) = _commitRoot(50 ether, 1);

        // Create a second token but commit sub in the correct token
        MockPermitToken otherToken = new MockPermitToken();
        otherToken.mint(buyer, INITIAL_BALANCE);
        otherToken.mint(seller2, INITIAL_BALANCE);

        uint256 buyerTokenBefore = token.balanceOf(buyer);
        uint256 buyerOtherBefore = otherToken.balanceOf(buyer);

        _commitSub(processId, seller2, 20 ether, 70 ether, SELLER2_KEY, 2);

        // Only process token was pulled
        assertEq(buyerTokenBefore - token.balanceOf(buyer), 40 ether, "process token pulled");
        assertEq(otherToken.balanceOf(buyer), buyerOtherBefore, "other token untouched");
    }

    // ═══════════════════════════════════════════════════════════════
    // 14: Order status transitions (0 → 1 → 2)
    // ═══════════════════════════════════════════════════════════════

    function test_orderStatus_transitions() public {
        CommitmentTypes.Commitment memory c = _rootCommitment(50 ether, 1);
        (, bytes32 expectedOrderHash) = SigningTestHelper.orderIds(coreDomain, c);

        assertEq(core.orderStatus(expectedOrderHash), 0, "before commit: unknown");

        (bytes32 processId, bytes32 orderHash) = _commitSigned(c, SELLER1_KEY);
        assertEq(orderHash, expectedOrderHash, "orderHash matches prediction");
        assertEq(core.orderStatus(orderHash), 1, "after commit: committed");

        CommitmentTypes.Commitment[] memory commitments = SigningTestHelper.listOf(c);
        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        assertEq(core.orderStatus(orderHash), 2, "after resolve: resolved");
    }

    // ═══════════════════════════════════════════════════════════════
    // 16: A signature made for another chain is refused
    // ═══════════════════════════════════════════════════════════════

    /// A commitment signed for this FigaroCore on another chain is refused here.
    /// The EIP-712 domain binds block.chainid, so the same signature bytes
    /// recover to a stranger once the chain changes — the signature is first
    /// shown valid where it was made, then replayed and refused.
    ///
    /// The domain is read from FigaroCore by external call, never from
    /// block.chainid in this frame: under --via-ir the optimizer folds every
    /// CHAINID read in a frame into one (the opcode is invariant within a
    /// real transaction), which would move a read past the cheatcode.
    function test_commit_signatureFromAnotherChain_reverts() public {
        uint256 home = 31337;
        vm.chainId(home);
        bytes32 homeDomain = core.DOMAIN_SEPARATOR();

        vm.chainId(home + 1);
        bytes32 awayDomain = core.DOMAIN_SEPARATOR();
        assertTrue(awayDomain != homeDomain, "the domain moves with the chain id");
        CommitmentTypes.Commitment memory accepted = _rootCommitment(50 ether, 1);
        core.commit(
            accepted,
            SigningTestHelper.signCommitment(awayDomain, accepted, BUYER_KEY),
            SigningTestHelper.signCommitment(awayDomain, accepted, SELLER1_KEY)
        );

        CommitmentTypes.Commitment memory replayed = _rootCommitment(50 ether, 2);
        bytes memory buyerSig = SigningTestHelper.signCommitment(awayDomain, replayed, BUYER_KEY);
        bytes memory sellerSig = SigningTestHelper.signCommitment(awayDomain, replayed, SELLER1_KEY);

        vm.chainId(home);
        assertEq(core.DOMAIN_SEPARATOR(), homeDomain, "back home");
        vm.expectRevert(FigaroCore.InvalidBuyerSignature.selector);
        core.commit(replayed, buyerSig, sellerSig);

        // The same struct, signed for this chain, is a valid order here.
        core.commit(
            replayed,
            SigningTestHelper.signCommitment(homeDomain, replayed, BUYER_KEY),
            SigningTestHelper.signCommitment(homeDomain, replayed, SELLER1_KEY)
        );
    }

    // ═══════════════════════════════════════════════════════════════
    // 21: Self-deal is harmless (net-zero operation)
    // ═══════════════════════════════════════════════════════════════

    /// Every universal payout proof above is single-order (Certora's
    /// `resolveSingleOrderPayout`, Halmos's root-only `check_resolutionPayouts`,
    /// the TLA+ model's two sub-orders). This fuzz walks the N-order loop the
    /// proofs stop short of: N orders (1..12) with random payments, sellers
    /// cycling over three wallets, and asserts, per seller, that resolution
    /// pays exactly the sum over its orders of 2 × cumulative value at that
    /// link plus the payment — the bond back and the price — and, for the
    /// buyer, exactly the sum of payments; FigaroCore holds nothing after.
    function testFuzz_resolve_paysEveryOrderItsBondPlusPayment(uint8 nRaw, uint256 seed) public {
        uint256 n = 1 + (nRaw % 12);
        address[3] memory sellers = [seller1, seller2, seller3];
        uint256[3] memory sellerKeys = [SELLER1_KEY, SELLER2_KEY, SELLER3_KEY];
        uint256[3] memory expectedSellerPayout;
        uint256 expectedBuyerPayout;

        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](n);
        bytes32 processId;
        uint256 cumulative;
        for (uint256 i = 0; i < n; i++) {
            uint256 payment = 1 + (uint256(keccak256(abi.encodePacked(seed, i))) % 100 ether);
            cumulative += payment;
            uint256 who = i % 3;
            if (i == 0) {
                CommitmentTypes.Commitment memory root = _rootCommitment(payment, 1);
                (processId,) = _commitSigned(root, SELLER1_KEY);
                commitments[0] = root;
            } else {
                (, commitments[i]) = _commitSub(processId, sellers[who], payment, cumulative, sellerKeys[who], i + 1);
            }
            expectedSellerPayout[who] += 2 * cumulative + payment;
            expectedBuyerPayout += payment;
        }

        uint256[3] memory sellerAfterCommit =
            [token.balanceOf(seller1), token.balanceOf(seller2), token.balanceOf(seller3)];
        uint256 buyerAfterCommit = token.balanceOf(buyer);

        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        assertEq(token.balanceOf(seller1) - sellerAfterCommit[0], expectedSellerPayout[0], "seller1 paid exactly");
        assertEq(token.balanceOf(seller2) - sellerAfterCommit[1], expectedSellerPayout[1], "seller2 paid exactly");
        assertEq(token.balanceOf(seller3) - sellerAfterCommit[2], expectedSellerPayout[2], "seller3 paid exactly");
        assertEq(token.balanceOf(buyer) - buyerAfterCommit, expectedBuyerPayout, "buyer refunded exactly");
        assertEq(token.balanceOf(address(core)), 0, "FigaroCore holds nothing after");
        (,,, uint256 active) = core.processes(processId);
        assertEq(active, 0, "process closed");
    }

    function test_selfDeal_isNetZero() public {
        uint256 payment = 50 ether;

        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: buyer,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("self-deal"),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });

        bytes memory sig = SigningTestHelper.signCommitment(coreDomain, c, BUYER_KEY);
        uint256 balBefore = token.balanceOf(buyer);

        (bytes32 processId,) = core.commit(c, sig, sig);

        // Buyer bonds 2×payment + seller bonds 2×cumValue = 4×payment from same address
        assertEq(token.balanceOf(buyer), balBefore - 4 * payment, "self bonds 4x");

        CommitmentTypes.Commitment[] memory commitments = SigningTestHelper.listOf(c);

        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        // sellerPayout (150) + buyerPayout (50) = 200 = 4×payment back to same address
        assertEq(token.balanceOf(buyer), balBefore, "net zero after self-deal");
    }

    // ═══════════════════════════════════════════════════════════════
    // 22: Sub-order on a resolved process reverts (ProcessAlreadyResolved)
    //
    // Process closure semantics: resolveProcess resolves every order in the
    // process atomically (activeOrderCount = 0). The processId is closed —
    // a new sub-order cannot extend it. Parties wanting a follow-on
    // bonded relationship sign a fresh root commitment, getting a new
    // processId.
    // ═══════════════════════════════════════════════════════════════

    function test_subOrder_onResolvedProcess_reverts() public {
        // Commit root + resolve the process.
        (bytes32 processId,, CommitmentTypes.Commitment memory rootC) = _commitRoot(10 ether, 1);

        CommitmentTypes.Commitment[] memory commitments = SigningTestHelper.listOf(rootC);
        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        // Confirm process is fully resolved (activeOrderCount cleared).
        (,,, uint256 activeCount) = core.processes(processId);
        assertEq(activeCount, 0, "process resolved");

        // Attempt a sub-order on the resolved processId — must revert.
        // runningTotal persists at 10 ether from the resolved round, so
        // a sub-order paying 5 ether would expect cumulative 15 ether. The
        // gate trips before the cumulative-value check.
        CommitmentTypes.Commitment memory subC = _subCommitment(processId, seller2, 5 ether, 15 ether, 99);
        bytes memory bSig = SigningTestHelper.signCommitment(coreDomain, subC, BUYER_KEY);
        bytes memory sSig = SigningTestHelper.signCommitment(coreDomain, subC, SELLER2_KEY);

        vm.expectRevert(FigaroCore.ProcessAlreadyResolved.selector);
        core.commit(subC, bSig, sSig);
    }

    // ═══════════════════════════════════════════════════════════════
    // 23: A resolve list names every open order of its process once
    //
    // resolveProcess checks the list's length against activeOrderCount,
    // then, per listed order, that its status is 1, pays it and sets it to
    // 2 inside the loop: a second listing of one order reads status 2 and
    // is refused (OrderNotCommitted). A list longer than the open orders is
    // refused by the length check first (IncompleteOrderList). Every refusal
    // moves no token and leaves every order committed.
    // ═══════════════════════════════════════════════════════════════

    /// A process of `n` orders (2 or 3): a root of 10 to seller1, then 20 to
    /// seller2 (running total 30) and 30 to seller3 (running total 60).
    function _openProcess(uint256 n, uint256 salt)
        internal
        returns (bytes32 processId, CommitmentTypes.Commitment[] memory orders, bytes32[] memory hashes)
    {
        orders = new CommitmentTypes.Commitment[](n);
        hashes = new bytes32[](n);
        (processId, hashes[0], orders[0]) = _commitRoot(10 ether, salt);
        (hashes[1], orders[1]) = _commitSub(processId, seller2, 20 ether, 30 ether, SELLER2_KEY, salt * 100 + 1);
        if (n == 3) {
            (hashes[2], orders[2]) = _commitSub(processId, seller3, 30 ether, 60 ether, SELLER3_KEY, salt * 100 + 2);
        }
    }

    function _pick(CommitmentTypes.Commitment[] memory orders, uint256[] memory at)
        internal
        pure
        returns (CommitmentTypes.Commitment[] memory list)
    {
        list = new CommitmentTypes.Commitment[](at.length);
        for (uint256 i = 0; i < at.length; i++) {
            list[i] = orders[at[i]];
        }
    }

    function _idx(uint256 a, uint256 b) internal pure returns (uint256[] memory at) {
        at = new uint256[](2);
        (at[0], at[1]) = (a, b);
    }

    function _idx(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory at) {
        at = new uint256[](3);
        (at[0], at[1], at[2]) = (a, b, c);
    }

    function _idx(uint256 a, uint256 b, uint256 c, uint256 d) internal pure returns (uint256[] memory at) {
        at = new uint256[](4);
        (at[0], at[1], at[2], at[3]) = (a, b, c, d);
    }

    /// The buyer's resolve over `list` reverts with `reason`; no wallet and
    /// not FigaroCore changes balance, every order stays committed, and the
    /// process keeps its open-order count.
    function _expectRefused(
        bytes32 processId,
        bytes32[] memory hashes,
        CommitmentTypes.Commitment[] memory list,
        bytes memory reason
    ) internal {
        address[5] memory wallets = [buyer, seller1, seller2, seller3, address(core)];
        uint256[5] memory before;
        for (uint256 i = 0; i < wallets.length; i++) {
            before[i] = token.balanceOf(wallets[i]);
        }
        (,,, uint256 openBefore) = core.processes(processId);

        vm.prank(buyer);
        vm.expectRevert(reason);
        core.resolveProcess(processId, list);

        for (uint256 i = 0; i < wallets.length; i++) {
            assertEq(token.balanceOf(wallets[i]), before[i], "no token moved");
        }
        for (uint256 i = 0; i < hashes.length; i++) {
            assertEq(core.orderStatus(hashes[i]), 1, "every order still committed");
        }
        (,,, uint256 openAfter) = core.processes(processId);
        assertEq(openAfter, openBefore, "the open-order count is unchanged");
    }

    function _notCommitted(bytes32 orderHash) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(FigaroCore.OrderNotCommitted.selector, orderHash);
    }

    function _incomplete(uint256 required, uint256 provided) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(FigaroCore.IncompleteOrderList.selector, required, provided);
    }

    function _resolveAll(bytes32 processId, CommitmentTypes.Commitment[] memory list) internal {
        vm.prank(buyer);
        core.resolveProcess(processId, list);
        (,,, uint256 open) = core.processes(processId);
        assertEq(open, 0, "the true list resolves");
        assertEq(token.balanceOf(address(core)), 0, "FigaroCore holds nothing after");
    }

    function test_resolve_listRepeatingAnOrder_twoOrders_reverts() public {
        (bytes32 pid, CommitmentTypes.Commitment[] memory o, bytes32[] memory h) = _openProcess(2, 1);

        // At the true length: the first listing is paid in the loop, the
        // second reads status 2, and the whole call reverts.
        _expectRefused(pid, h, _pick(o, _idx(0, 0)), _notCommitted(h[0]));
        _expectRefused(pid, h, _pick(o, _idx(1, 1)), _notCommitted(h[1]));
        // Longer than the open orders: the length check refuses it first.
        _expectRefused(pid, h, _pick(o, _idx(0, 1, 0)), _incomplete(2, 3));
        _expectRefused(pid, h, _pick(o, _idx(0, 1, 1)), _incomplete(2, 3));

        _resolveAll(pid, o);
    }

    function test_resolve_listRepeatingAnOrder_threeOrders_reverts() public {
        (bytes32 pid, CommitmentTypes.Commitment[] memory o, bytes32[] memory h) = _openProcess(3, 1);

        _expectRefused(pid, h, _pick(o, _idx(0, 0, 2)), _notCommitted(h[0])); // the first, twice
        _expectRefused(pid, h, _pick(o, _idx(0, 1, 1)), _notCommitted(h[1])); // a middle one, twice
        _expectRefused(pid, h, _pick(o, _idx(2, 1, 2)), _notCommitted(h[2])); // the last, twice
        _expectRefused(pid, h, _pick(o, _idx(0, 1, 2, 0)), _incomplete(3, 4));
        _expectRefused(pid, h, _pick(o, _idx(0, 1, 2, 1)), _incomplete(3, 4));
        _expectRefused(pid, h, _pick(o, _idx(0, 1, 2, 2)), _incomplete(3, 4));

        _resolveAll(pid, o);
    }

    function test_resolve_listMissingAnOrderOrEmpty_reverts() public {
        (bytes32 pid, CommitmentTypes.Commitment[] memory o, bytes32[] memory h) = _openProcess(3, 1);

        _expectRefused(pid, h, _pick(o, _idx(1, 2)), _incomplete(3, 2)); // the first dropped
        _expectRefused(pid, h, _pick(o, _idx(0, 2)), _incomplete(3, 2)); // a middle one dropped
        _expectRefused(pid, h, _pick(o, _idx(0, 1)), _incomplete(3, 2)); // the last dropped
        _expectRefused(pid, h, new CommitmentTypes.Commitment[](0), _incomplete(3, 0));

        _resolveAll(pid, o);
    }

    /// An order of another process in the place of one of this process's own,
    /// at the true length: hashed under this process it names no committed
    /// order. The other process's orders stay committed.
    function test_resolve_listWithAnotherProcesssOrderInPlaceOfItsOwn_reverts() public {
        (bytes32 pid, CommitmentTypes.Commitment[] memory o, bytes32[] memory h) = _openProcess(3, 1);
        (bytes32 otherPid, CommitmentTypes.Commitment[] memory other, bytes32[] memory otherHashes) = _openProcess(2, 2);
        assertTrue(pid != otherPid, "two processes");

        for (uint256 place = 0; place < 3; place++) {
            CommitmentTypes.Commitment[] memory list = _pick(o, _idx(0, 1, 2));
            CommitmentTypes.Commitment memory foreign = other[place % 2];
            list[place] = foreign;
            _expectRefused(pid, h, list, _notCommitted(keccak256(abi.encodePacked(pid, foreign.hashStruct()))));
        }
        assertEq(core.orderStatus(otherHashes[0]), 1, "the other root still committed");
        assertEq(core.orderStatus(otherHashes[1]), 1, "the other sub-order still committed");

        vm.prank(buyer);
        core.resolveProcess(pid, o);
        (,,, uint256 open) = core.processes(pid);
        assertEq(open, 0, "the true list resolves");
    }

    /// The sequence of the list is free: the code checks and pays each listed
    /// order on its own, and nothing compares a listed order to its place.
    /// A correct set in another sequence resolves, pays each party what the
    /// committed sequence pays, and emits OrderResolved in the list's sequence.
    function test_resolve_correctSetInAnotherSequence_resolves() public {
        (bytes32 pid, CommitmentTypes.Commitment[] memory o, bytes32[] memory h) = _openProcess(3, 1);
        uint256[4] memory before =
            [token.balanceOf(buyer), token.balanceOf(seller1), token.balanceOf(seller2), token.balanceOf(seller3)];

        uint256[] memory at = _idx(2, 0, 1);
        for (uint256 i = 0; i < at.length; i++) {
            CommitmentTypes.Commitment memory c = o[at[i]];
            vm.expectEmit(true, true, false, true, address(core));
            emit OrderEvents.OrderResolved(h[at[i]], pid, 2 * c.runningTotal + c.payment, c.payment);
        }
        vm.prank(buyer);
        core.resolveProcess(pid, _pick(o, at));

        // seller1: 2×10 + 10; seller2: 2×30 + 20; seller3: 2×60 + 30; buyer: 10 + 20 + 30.
        assertEq(token.balanceOf(seller1) - before[1], 30 ether, "seller1 paid as in sequence");
        assertEq(token.balanceOf(seller2) - before[2], 80 ether, "seller2 paid as in sequence");
        assertEq(token.balanceOf(seller3) - before[3], 150 ether, "seller3 paid as in sequence");
        assertEq(token.balanceOf(buyer) - before[0], 60 ether, "buyer paid as in sequence");
        assertEq(token.balanceOf(address(core)), 0, "FigaroCore holds nothing after");
    }

    // ═══════════════════════════════════════════════════════════════
    // 24: The Core reads no term (docs/OPEN_WORLD.md § "Where a composed
    // contract may stand", placement 1, the Core's half)
    //
    // The terms reach the Core only as `checkoutHash`, a fingerprint the
    // parties sign. Two processes whose commitments differ in nothing but
    // that fingerprint pull the same bonds, write the same accumulator and
    // statuses, and pay the same amounts at resolution: only their ids differ.
    // ═══════════════════════════════════════════════════════════════

    /// What one run of a two-order process under one terms fingerprint did.
    struct TermsRun {
        bytes32 processId;
        uint256[4] pulled;
        uint256[4] paid;
        address rootBuyer;
        address processToken;
        uint256 runningTotal;
        uint256 openAfterCommit;
        uint256 openAfterResolve;
        uint8[2] statusAfterCommit;
        uint8[2] statusAfterResolve;
    }

    function _wallets() internal view returns (address[4] memory) {
        return [buyer, seller1, seller2, address(core)];
    }

    function _balancesOf(address[4] memory w) internal view returns (uint256[4] memory b) {
        for (uint256 i = 0; i < 4; i++) {
            b[i] = token.balanceOf(w[i]);
        }
    }

    /// Commits a root of 10 to seller1 and a sub-order of 20 to seller2, both
    /// carrying `terms` as their checkoutHash, then resolves the process.
    function _runUnderTerms(bytes32 terms) internal returns (TermsRun memory r) {
        address[4] memory w = _wallets();
        uint256[4] memory start = _balancesOf(w);

        CommitmentTypes.Commitment memory root = _rootCommitment(10 ether, 1);
        root.checkoutHash = terms;
        bytes32 rootHash;
        (r.processId, rootHash) = _commitSigned(root, SELLER1_KEY);
        CommitmentTypes.Commitment memory sub = _subCommitment(r.processId, seller2, 20 ether, 30 ether, 2);
        sub.checkoutHash = terms;
        (, bytes32 subHash) = _commitSigned(sub, SELLER2_KEY);

        uint256[4] memory committed = _balancesOf(w);
        for (uint256 i = 0; i < 3; i++) {
            r.pulled[i] = start[i] - committed[i];
        }
        r.pulled[3] = committed[3] - start[3];
        (r.rootBuyer, r.processToken, r.runningTotal, r.openAfterCommit) = _processOf(r.processId);
        r.statusAfterCommit = [core.orderStatus(rootHash), core.orderStatus(subHash)];

        vm.prank(buyer);
        core.resolveProcess(r.processId, SigningTestHelper.listOf(root, sub));

        uint256[4] memory resolved = _balancesOf(w);
        for (uint256 i = 0; i < 3; i++) {
            r.paid[i] = resolved[i] - committed[i];
        }
        r.paid[3] = committed[3] - resolved[3];
        (,,, r.openAfterResolve) = _processOf(r.processId);
        r.statusAfterResolve = [core.orderStatus(rootHash), core.orderStatus(subHash)];
    }

    function _processOf(bytes32 processId) internal view returns (address, address, uint256, uint256) {
        (address rootBuyer, IERC20 processToken, uint256 runningTotal, uint256 open) = core.processes(processId);
        return (rootBuyer, address(processToken), runningTotal, open);
    }

    function testFuzz_theCoreTreatsAnyTwoTermsFingerprintsAlike(bytes32 termsA, bytes32 termsB) public {
        vm.assume(termsA != termsB);
        uint256 snap = vm.snapshotState();
        TermsRun memory a = _runUnderTerms(termsA);
        vm.revertToState(snap);
        TermsRun memory b = _runUnderTerms(termsB);

        assertTrue(a.processId != b.processId, "the ids differ, since the fingerprint is signed");
        for (uint256 i = 0; i < 4; i++) {
            assertEq(a.pulled[i], b.pulled[i], "the same bonds are pulled");
            assertEq(a.paid[i], b.paid[i], "the same amounts are paid out");
        }
        assertEq(a.rootBuyer, b.rootBuyer, "the same root buyer");
        assertEq(a.processToken, b.processToken, "the same token");
        assertEq(a.runningTotal, b.runningTotal, "the same accumulator");
        assertEq(a.openAfterCommit, b.openAfterCommit, "the same open-order count");
        assertEq(a.openAfterResolve, b.openAfterResolve, "the same count after resolution");
        for (uint256 i = 0; i < 2; i++) {
            assertEq(a.statusAfterCommit[i], b.statusAfterCommit[i], "the same status at commit");
            assertEq(a.statusAfterResolve[i], b.statusAfterResolve[i], "the same status at resolution");
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // 25: A contract that reads the Core after resolution never sits in the
    // payment leg (docs/OPEN_WORLD.md § "Where a composed contract may
    // stand", placement 4)
    //
    // A consequence contract reads the Core's getters and acts on what it
    // reads. Its presence changes no transfer of the resolution, it holds no
    // token, and neither of the Core's two state-changing functions moves a
    // bond of the process when it calls them.
    // ═══════════════════════════════════════════════════════════════

    function _tokenTransfers(Vm.Log[] memory logs) internal view returns (bytes32) {
        bytes memory acc;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(token)) acc = abi.encode(acc, logs[i].topics, logs[i].data);
        }
        return keccak256(acc);
    }

    /// The token transfers of the buyer's resolve of a three-order process,
    /// with or without a reader deployed beside it.
    function _resolveRecording(bytes32 processId, CommitmentTypes.Commitment[] memory list)
        internal
        returns (bytes32 transfers)
    {
        vm.recordLogs();
        vm.prank(buyer);
        core.resolveProcess(processId, list);
        transfers = _tokenTransfers(vm.getRecordedLogs());
    }

    function test_aReaderOfTheResolutionNeverSitsInThePaymentLeg() public {
        uint256 snap = vm.snapshotState();
        (bytes32 pid, CommitmentTypes.Commitment[] memory o,) = _openProcess(3, 1);
        bytes32 without = _resolveRecording(pid, o);
        vm.revertToState(snap);

        ResolutionReader reader = new ResolutionReader(core);
        bytes32[] memory h;
        (pid, o, h) = _openProcess(3, 1);
        uint256 held = token.balanceOf(address(core));

        // While the process is open, the reader cannot resolve it.
        (bool ok, bytes memory ret) = reader.tryResolve(pid, o);
        assertFalse(ok, "the reader's resolve is refused");
        assertEq(bytes4(ret), FigaroCore.NotProcessBuyer.selector, "refused as not the buyer");
        assertEq(token.balanceOf(address(core)), held, "the bonds stay in the Core");

        assertEq(_resolveRecording(pid, o), without, "the resolution's transfers are the same with the reader present");

        reader.read(pid, h[0]);
        assertEq(reader.statusRead(), 2, "the reader sees the order resolved");
        assertEq(reader.openRead(), 0, "and the process closed");
        assertEq(token.balanceOf(address(reader)), 0, "the reader received no token");

        // After resolution: neither state-changing function moves anything for it.
        (ok, ret) = reader.tryResolve(pid, o);
        assertFalse(ok, "a second resolve is refused");
        assertEq(bytes4(ret), FigaroCore.NotProcessBuyer.selector, "refused as not the buyer");
        (ok, ret) = reader.tryCommit(
            o[0],
            SigningTestHelper.signCommitment(coreDomain, o[0], BUYER_KEY),
            SigningTestHelper.signCommitment(coreDomain, o[0], SELLER1_KEY)
        );
        assertFalse(ok, "a replayed root commit is refused");
        assertEq(bytes4(ret), FigaroCore.ProcessAlreadyExists.selector, "refused as an existing process");
        CommitmentTypes.Commitment memory late = _subCommitment(pid, seller2, 5 ether, 65 ether, 77);
        (ok, ret) = reader.tryCommit(
            late,
            SigningTestHelper.signCommitment(coreDomain, late, BUYER_KEY),
            SigningTestHelper.signCommitment(coreDomain, late, SELLER2_KEY)
        );
        assertFalse(ok, "a sub-order on the resolved process is refused");
        assertEq(bytes4(ret), FigaroCore.ProcessAlreadyResolved.selector, "refused as resolved");
        assertEq(token.balanceOf(address(core)), 0, "the Core holds nothing of the process");
        assertEq(token.balanceOf(address(reader)), 0, "the reader holds no token");
    }
}

/// A consequence contract: it reads the Core's two getters after a
/// resolution, and tries the Core's two state-changing functions from its own
/// address, returning what each answered.
contract ResolutionReader {
    FigaroCore public immutable core;
    uint8 public statusRead;
    uint256 public openRead;

    constructor(FigaroCore core_) {
        core = core_;
    }

    function read(bytes32 processId, bytes32 orderHash) external {
        statusRead = core.orderStatus(orderHash);
        (,,, openRead) = core.processes(processId);
    }

    function tryResolve(bytes32 processId, CommitmentTypes.Commitment[] calldata list)
        external
        returns (bool ok, bytes memory ret)
    {
        (ok, ret) = address(core).call(abi.encodeCall(FigaroCore.resolveProcess, (processId, list)));
    }

    function tryCommit(CommitmentTypes.Commitment calldata c, bytes calldata buyerSig, bytes calldata sellerSig)
        external
        returns (bool ok, bytes memory ret)
    {
        (ok, ret) = address(core).call(abi.encodeCall(FigaroCore.commit, (c, buyerSig, sellerSig)));
    }
}
