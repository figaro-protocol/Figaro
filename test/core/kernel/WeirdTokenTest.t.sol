// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import {MockERC20} from "src/mocks/MockERC20.sol";
import {MockERC20NoReturn} from "src/mocks/MockERC20NoReturn.sol";
import {MockERC20Blocklist} from "src/mocks/MockERC20Blocklist.sol";
import {MockERC20Rebasing} from "src/mocks/MockERC20Rebasing.sol";
import {MockERC20SixDecimals} from "src/mocks/MockERC20SixDecimals.sol";
import {FigaroCoreFixture} from "test/helpers/FigaroCoreFixture.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title WeirdTokenTest — FigaroCore against the ERC-20 shapes beyond the
///        fee-on-transfer rejection
/// @notice The token is the parties' choice and its terms ride into the
///         process (`DESIGN_DECISIONS.md` #9). Four shapes: no return value
///         (settles, through SafeERC20), six decimals (settles exactly, the
///         FigaroCore never reads `decimals()`), an issuer blocklist (a blocked
///         party's leg holds the whole atomic resolution until the issuer
///         relents), and a rebase (upward: the surplus is stranded in the
///         FigaroCore; downward: resolution waits until the balance recovers).
contract WeirdTokenTest is FigaroCoreFixture {
    using CommitmentTypes for CommitmentTypes.Commitment;

    function setUp() public {
        _deployCoreAndFundParties();
    }

    // ── No return value, and six decimals ────────────────────────

    /// @dev One order of 100 `unit` in `bondToken`, committed and resolved:
    ///      both bonds are pulled in the token's own unit, the seller ends its
    ///      bond back plus the price, the buyer its bond back minus the price,
    ///      and the Core holds nothing.
    function _assertSettlesExactly(address bondToken, uint256 unit) internal {
        _fund(bondToken, buyer, 1_000 * unit);
        _fund(bondToken, seller1, 1_000 * unit);

        (bytes32 processId, CommitmentTypes.Commitment memory c) =
            _commitRoot(bondToken, seller1, SELLER1_KEY, 100 * unit, 1);
        assertEq(IERC20(bondToken).balanceOf(address(core)), 400 * unit, "both bonds pulled, in the token's own unit");

        _resolve(processId, c);
        assertEq(IERC20(bondToken).balanceOf(address(core)), 0, "FigaroCore empty");
        assertEq(IERC20(bondToken).balanceOf(seller1), 1_100 * unit, "seller: bond back plus the price");
        assertEq(IERC20(bondToken).balanceOf(buyer), 900 * unit, "buyer: bond back minus the price");
    }

    function test_noReturnToken_commitsAndResolves() public {
        _assertSettlesExactly(address(new MockERC20NoReturn()), 1 ether);
    }

    function test_sixDecimalToken_commitsAndResolvesExactly() public {
        _assertSettlesExactly(address(new MockERC20SixDecimals("Six", "SIX")), 1e6);
    }

    // ── Issuer blocklist ─────────────────────────────────────────

    /// A blocked seller's payout leg reverts, and resolution is atomic, so
    /// the process — every bond, the other seller's payout — waits on the
    /// issuer. Unblocked, the same call resolves it.
    function test_blocklistedSeller_holdsTheWholeProcessUntilUnblocked() public {
        MockERC20Blocklist blk = _blocklistToken();

        (bytes32 processId, CommitmentTypes.Commitment memory root) =
            _commitRoot(address(blk), seller1, SELLER1_KEY, 100 ether, 1);
        CommitmentTypes.Commitment memory sub =
            _commitSub(address(blk), processId, seller2, SELLER2_KEY, 50 ether, 150 ether, 2);
        uint256 held = blk.balanceOf(address(core));
        assertEq(held, 200 ether + 200 ether + 100 ether + 300 ether, "four bonds held");

        blk.setBlocked(seller2, true);
        CommitmentTypes.Commitment[] memory list = SigningTestHelper.listOf(root, sub);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(MockERC20Blocklist.Blocked.selector, seller2));
        core.resolveProcess(processId, list);
        assertEq(blk.balanceOf(address(core)), held, "nothing moved: seller1 unpaid, every bond held");

        blk.setBlocked(seller2, false);
        vm.prank(buyer);
        core.resolveProcess(processId, list);
        assertEq(blk.balanceOf(address(core)), 0, "resolved once the issuer relents");
    }

    function test_blocklistedBuyer_holdsTheProcessUntilUnblocked() public {
        MockERC20Blocklist blk = _blocklistToken();
        (bytes32 processId, CommitmentTypes.Commitment memory c) =
            _commitRoot(address(blk), seller1, SELLER1_KEY, 100 ether, 1);

        blk.setBlocked(buyer, true);
        CommitmentTypes.Commitment[] memory list = SigningTestHelper.listOf(c);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(MockERC20Blocklist.Blocked.selector, buyer));
        core.resolveProcess(processId, list);
        assertEq(blk.balanceOf(address(core)), 400 ether, "the buyer's own refund leg holds the process");

        blk.setBlocked(buyer, false);
        _resolve(processId, c);
        assertEq(blk.balanceOf(address(core)), 0);
    }

    // ── Rebase ───────────────────────────────────────────────────

    /// An upward rebase between commit and resolve leaves FigaroCore holding
    /// more than it owes; resolution pays the committed figures and the
    /// surplus stays in FigaroCore, which has no function that moves it.
    function test_rebasingToken_upwardRebaseStrandsTheSurplus() public {
        MockERC20Rebasing rbs = _rebasingToken();
        (bytes32 processId, CommitmentTypes.Commitment memory c) =
            _commitRoot(address(rbs), seller1, SELLER1_KEY, 100 ether, 1);
        assertEq(rbs.balanceOf(address(core)), 400 ether, "exact at multiplier 1");

        rbs.rebase(2e18);
        assertEq(rbs.balanceOf(address(core)), 800 ether, "FigaroCore's balance doubled");

        _resolve(processId, c);
        assertEq(rbs.balanceOf(address(core)), 400 ether, "the surplus is stranded");
    }

    /// At a multiplier other than 1 the rebasing token, like stETH, rounds a
    /// transfer down by a share: the Core receives one unit less than it
    /// pulled and refuses the commit as fee-on-transfer. A party bonding in
    /// such a token is refused at the commit, before any bond is locked.
    function test_rebasingToken_aCommitAtARebasedRateIsRefused() public {
        MockERC20Rebasing rbs = _rebasingToken();
        rbs.rebase(1.1e18);
        CommitmentTypes.Commitment memory c = _rootCommitment(100 ether + 1, 1);
        c.token = address(rbs);

        vm.expectRevert(ExactPull.FeeOnTransferDetected.selector);
        _commitSigned(c, SELLER1_KEY);
    }

    /// A downward rebase leaves FigaroCore short; resolution reverts on the
    /// transfer out and the process waits until the balance recovers.
    function test_rebasingToken_downwardRebaseHoldsTheProcess() public {
        MockERC20Rebasing rbs = _rebasingToken();
        (bytes32 processId, CommitmentTypes.Commitment memory c) =
            _commitRoot(address(rbs), seller1, SELLER1_KEY, 100 ether, 1);

        rbs.rebase(0.5e18);
        assertEq(rbs.balanceOf(address(core)), 200 ether, "FigaroCore is short");
        CommitmentTypes.Commitment[] memory list = SigningTestHelper.listOf(c);
        vm.prank(buyer);
        vm.expectRevert(bytes("RBS: balance"));
        core.resolveProcess(processId, list);

        rbs.rebase(1e18);
        _resolve(processId, c);
        assertEq(rbs.balanceOf(address(core)), 0, "resolves once the balance is back");
    }

    // ── A balance that shrinks, taken to its limit ───────────────

    /// The guard in `resolveProcess` that refuses a running total above a
    /// third of the largest value. A token that keeps FigaroCore's balance
    /// can never bring a process there: an order locks four times its
    /// running total or more, so the balance would pass the largest value
    /// first. Only a token whose balance for FigaroCore shrinks between two
    /// commits lets such a total be committed, and then the guard is what
    /// stops the resolution, before any transfer. The shrinking is set here
    /// with `deal`, a downward rebase taken to its limit.
    function test_shrunkBalance_aRunningTotalPastAThirdIsRefusedAtResolution() public {
        MockERC20 tok = new MockERC20("Shrinking", "SHR");
        address[3] memory parties = [buyer, seller1, seller2];
        for (uint256 i = 0; i < parties.length; i++) {
            vm.prank(parties[i]);
            tok.approve(address(core), type(uint256).max);
        }

        uint256 rootPayment = type(uint256).max / 4;
        deal(address(tok), buyer, rootPayment * 2);
        deal(address(tok), seller1, rootPayment * 2);
        (bytes32 processId, CommitmentTypes.Commitment memory root) =
            _commitRoot(address(tok), seller1, SELLER1_KEY, rootPayment, 1);

        deal(address(tok), address(core), 0);

        uint256 total = type(uint256).max / 3 + 1;
        uint256 payment = total - rootPayment;
        deal(address(tok), buyer, payment * 2);
        deal(address(tok), seller2, total * 2);
        CommitmentTypes.Commitment memory sub =
            _commitSub(address(tok), processId, seller2, SELLER2_KEY, payment, total, 2);

        CommitmentTypes.Commitment[] memory list = SigningTestHelper.listOf(sub, root);
        vm.prank(buyer);
        vm.expectRevert(bytes("RunningTotalOverflow"));
        core.resolveProcess(processId, list);
    }

    // ── Helpers ──────────────────────────────────────────────────

    function _blocklistToken() internal returns (MockERC20Blocklist blk) {
        blk = new MockERC20Blocklist("Blocklist", "BLK");
        _fund(address(blk), buyer, 1_000 ether);
        _fund(address(blk), seller1, 1_000 ether);
        _fund(address(blk), seller2, 1_000 ether);
    }

    function _rebasingToken() internal returns (MockERC20Rebasing rbs) {
        rbs = new MockERC20Rebasing();
        _fund(address(rbs), buyer, 1_000 ether);
        _fund(address(rbs), seller1, 1_000 ether);
    }

    /// @dev The fixture's first order, in `bondToken` and with `seller`.
    function _commitRoot(address bondToken, address seller, uint256 sellerKey, uint256 payment, uint256 salt)
        internal
        returns (bytes32 processId, CommitmentTypes.Commitment memory c)
    {
        c = _rootCommitment(payment, salt);
        c.seller = seller;
        c.token = bondToken;
        (processId,) = _commitSigned(c, sellerKey);
    }

    /// @dev The fixture's later order, in `bondToken`.
    function _commitSub(
        address bondToken,
        bytes32 processId,
        address seller,
        uint256 sellerKey,
        uint256 payment,
        uint256 expectedCum,
        uint256 salt
    ) internal returns (CommitmentTypes.Commitment memory c) {
        c = _subCommitment(processId, seller, payment, expectedCum, salt);
        c.token = bondToken;
        _commitSigned(c, sellerKey);
    }

    function _resolve(bytes32 processId, CommitmentTypes.Commitment memory c) internal {
        CommitmentTypes.Commitment[] memory list = SigningTestHelper.listOf(c);
        vm.prank(buyer);
        core.resolveProcess(processId, list);
    }
}
