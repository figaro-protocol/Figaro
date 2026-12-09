// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/mocks/MockPermitToken.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title HalmosFigaroCore — Symbolic verification of FigaroCore invariants
/// @notice Uses Halmos symbolic execution to prove properties hold for ALL inputs,
///         not just concrete test vectors. Function names use `check_` prefix
///         (Halmos convention) instead of `test_`.
contract HalmosFigaroCore is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore internal core;
    MockPermitToken internal token;

    uint256 internal constant BUYER_KEY = 0xB0B;
    uint256 internal constant SELLER_KEY = 0x5E11;

    address internal buyer;
    address internal seller;

    uint256 internal constant INITIAL_BALANCE = type(uint128).max;

    function setUp() public {
        buyer = vm.addr(BUYER_KEY);
        seller = vm.addr(SELLER_KEY);

        token = new MockPermitToken();
        core = new FigaroCore();

        token.mint(buyer, INITIAL_BALANCE);
        token.mint(seller, INITIAL_BALANCE);
        vm.prank(buyer);
        token.approve(address(core), type(uint256).max);
        vm.prank(seller);
        token.approve(address(core), type(uint256).max);
    }

    // ── The symbolic model's premises ─────────────────────────────
    //
    // Halmos (0.3.3, `cheatcodes.py`) models two cheatcodes more loosely than
    // the EVM runs them, and a property that reads balances or asserts a
    // commit succeeds must state the three facts the model leaves open:
    //
    // 1. `vm.addr(key)` is an uninterpreted address, kept distinct from other
    //    `vm.addr` results only. On the EVM the buyer and the seller are the
    //    wallets of two keys, never the Core, the token, this harness or the
    //    third wallet; in the model the solver may make the buyer the third
    //    wallet, whose balance then moves.
    // 2. `vm.sign(key, digest)` returns an `s` anywhere in (0, n), n the order
    //    of secp256k1, and models the malleable twin (v ^ 1, r, n - s) as
    //    recovering to the same signer. Foundry's `vm.sign`, like every
    //    signer that follows EIP-2, returns the low form, s <= n / 2. The
    //    Core recovers through OpenZeppelin's `ECDSA`, which refuses the high
    //    form with `ECDSAInvalidSignatureS`; `check_aHighSSignatureIsRefused`
    //    states that refusal.
    // 3. The `ecrecover` precompile is an uninterpreted function in the model,
    //    so a low-`s` signature from `vm.sign` may recover to another address
    //    or to none. On the EVM a signature made with a key recovers that
    //    key's address. The third run's trace showed `check_reach_aCommitSucceeds`
    //    failing on exactly these paths (`InvalidBuyerSignature`,
    //    `InvalidSellerSignature`, `ECDSAInvalidSignature`).

    /// @dev n / 2 for secp256k1: the largest `s` OpenZeppelin's `ECDSA` accepts.
    uint256 internal constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    // The premises are written without a loop: Halmos unrolls a loop to its
    // `--loop` bound, 2 by default and in `scripts/test-halmos.sh`, and drops
    // every path that runs past it, so a loop of four checks here would end
    // every path before the commit.

    /// @dev Premise 1: the two key wallets are none of the contracts or the
    ///      third wallet.
    function _assumeDistinctWallets() internal view {
        vm.assume(buyer != address(core) && seller != address(core));
        vm.assume(buyer != address(token) && seller != address(token));
        vm.assume(buyer != address(this) && seller != address(this));
        vm.assume(buyer != BYSTANDER && seller != BYSTANDER);
    }

    /// @dev Premises 2 and 3: `key`'s signature of `c` under the Core's domain,
    ///      its `v`, `r` and `s` taken from `vm.sign` itself, with `s` in the
    ///      low half, recovering to `key`'s address. Nothing is decoded from
    ///      signature bytes.
    function _signLow(CommitmentTypes.Commitment memory c, uint256 key)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 digest = SigningTestHelper.typedDataHash(core.DOMAIN_SEPARATOR(), c.hashStruct());
        (v, r, s) = vm.sign(key, digest);
        vm.assume(uint256(s) <= HALF_N);
        vm.assume(ecrecover(digest, v, r, s) == vm.addr(key));
    }

    /// @dev Both parties' signatures of `c`, packed `r ‖ s ‖ v`, under the premises.
    function _signedOnTheEvm(CommitmentTypes.Commitment memory c)
        internal
        view
        returns (bytes memory buyerSig, bytes memory sellerSig)
    {
        _assumeDistinctWallets();
        (uint8 v, bytes32 r, bytes32 s) = _signLow(c, BUYER_KEY);
        buyerSig = abi.encodePacked(r, s, v);
        (v, r, s) = _signLow(c, SELLER_KEY);
        sellerSig = abi.encodePacked(r, s, v);
    }

    // ── Helpers ───────────────────────────────────────────────────

    /// @dev `_commitRoot` under the EVM's premises.
    function _commitRootOnTheEvm(uint256 payment) internal returns (bytes32 processId) {
        CommitmentTypes.Commitment memory c = _rootOf(payment);
        (bytes memory buyerSig, bytes memory sellerSig) = _signedOnTheEvm(c);
        (processId,) = core.commit(c, buyerSig, sellerSig);
    }

    function _rootOf(uint256 payment) internal view returns (CommitmentTypes.Commitment memory) {
        return CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("test"),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });
    }

    function _commitRoot(uint256 payment) internal returns (bytes32 processId) {
        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("test"),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });

        bytes memory buyerSig = SigningTestHelper.signCommitment(address(core), c, BUYER_KEY);
        bytes memory sellerSig = SigningTestHelper.signCommitment(address(core), c, SELLER_KEY);

        (processId,) = core.commit(c, buyerSig, sellerSig);
    }

    // ── INVARIANT 1: Token Conservation ──────────────────────────
    //
    // For any payment amount, a commit moves tokens only from the two
    // parties who signed, and only into the Core: what the Core gains is
    // exactly what the buyer and the seller lose, and a third wallet that
    // holds tokens and has approved the Core loses nothing. The ERC-20 alone
    // does not give this: a Core that pulled from the approving third wallet
    // would conserve the supply and fail here.

    address internal constant BYSTANDER = address(0xB157A4D);

    //
    // The range is the whole range the parties' funding admits: each holds
    // INITIAL_BALANCE and bonds twice the payment, so a payment up to
    // INITIAL_BALANCE / 2 commits; above it the token refuses the pull
    // (`check_aBondAboveTheBalanceIsRefused`). The commit runs under the
    // EVM's premises (`_assumeDistinctWallets`, `_signLow`).

    function check_tokenConservation_afterCommit(uint256 payment) public {
        vm.assume(payment > 0 && payment <= INITIAL_BALANCE / 2);

        token.mint(BYSTANDER, INITIAL_BALANCE);
        vm.prank(BYSTANDER);
        token.approve(address(core), type(uint256).max);

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 coreBefore = token.balanceOf(address(core));
        uint256 bystanderBefore = token.balanceOf(BYSTANDER);

        _commitRootOnTheEvm(payment);

        uint256 coreGain = token.balanceOf(address(core)) - coreBefore;
        uint256 partiesLoss = (buyerBefore - token.balanceOf(buyer)) + (sellerBefore - token.balanceOf(seller));
        assert(coreGain == partiesLoss);
        assert(coreGain == payment * 4);
        assert(token.balanceOf(BYSTANDER) == bystanderBefore);
    }

    // ── Reachability ─────────────────────────────────────────────
    //
    // Halmos counts a path that reverts as no counterexample, so a property
    // whose commit always reverted would hold vacuously. This check sends the
    // same commit every property here sends, by a low-level call, and
    // asserts that it succeeds and leaves the order committed: it fails when
    // the commit is unreachable.
    //
    // On the EVM the commit succeeds at every payment in the range, the top
    // and 2^126 among them (a concrete run of this function). Under Halmos it
    // failed on paths where the model's `ecrecover` gave another signer or
    // none, which premise 3 now rules out. It keeps Halmos's per-function
    // option `-vv`, so a counterexample prints the trace of the call that
    // reverted.

    /// @custom:halmos -vv
    function check_reach_aCommitSucceeds(uint256 payment) public {
        vm.assume(payment > 0 && payment <= INITIAL_BALANCE / 2);
        CommitmentTypes.Commitment memory c = _rootOf(payment);
        (bytes memory buyerSig, bytes memory sellerSig) = _signedOnTheEvm(c);

        (bool ok, bytes memory ret) = address(core).call(abi.encodeCall(core.commit, (c, buyerSig, sellerSig)));
        assert(ok);
        (, bytes32 orderHash) = abi.decode(ret, (bytes32, bytes32));
        assert(core.orderStatus(orderHash) == 1);
    }

    // ── Beyond the premises and the range ────────────────────────
    //
    // The high form of a valid signature, (v ^ 1, r, n - s), recovers to the
    // same signer, and the Core refuses it by OpenZeppelin's own check before
    // any token moves: `ECDSAInvalidSignatureS` naming the high `s`.

    function check_aHighSSignatureIsRefused(uint256 payment) public {
        vm.assume(payment > 0 && payment <= INITIAL_BALANCE / 2);
        CommitmentTypes.Commitment memory c = _rootOf(payment);
        _assumeDistinctWallets();
        (uint8 v, bytes32 r, bytes32 s) = _signLow(c, BUYER_KEY);
        (uint8 sv, bytes32 sr, bytes32 ss) = _signLow(c, SELLER_KEY);
        bytes memory sellerSig = abi.encodePacked(sr, ss, sv);

        uint256 highS = SECP256K1_N - uint256(s);
        bytes memory high = abi.encodePacked(r, bytes32(highS), v ^ 1);
        uint256 coreBefore = token.balanceOf(address(core));

        (bool ok, bytes memory reason) = address(core).call(abi.encodeCall(core.commit, (c, high, sellerSig)));
        assert(!ok);
        assert(
            keccak256(reason) == keccak256(abi.encodeWithSignature("ECDSAInvalidSignatureS(bytes32)", bytes32(highS)))
        );
        assert(token.balanceOf(address(core)) == coreBefore);
    }

    // A bond above a party's balance is refused by the token, and the commit
    // with it: a payment above INITIAL_BALANCE / 2 never commits, and the
    // Core's balance does not move.

    function check_aBondAboveTheBalanceIsRefused(uint256 payment) public {
        vm.assume(payment > INITIAL_BALANCE / 2 && payment <= type(uint256).max / 4);
        CommitmentTypes.Commitment memory c = _rootOf(payment);
        (bytes memory buyerSig, bytes memory sellerSig) = _signedOnTheEvm(c);
        uint256 coreBefore = token.balanceOf(address(core));

        (bool ok,) = address(core).call(abi.encodeCall(core.commit, (c, buyerSig, sellerSig)));
        assert(!ok);
        assert(token.balanceOf(address(core)) == coreBefore);
    }

    // ── INVARIANT 2: Contract Solvency ───────────────────────────
    //
    // After commit, the contract holds exactly buyer_bond + seller_bond.
    // For a root order: 2*payment + 2*payment = 4*payment.

    function check_contractSolvency_afterCommit(uint256 payment) public {
        vm.assume(payment > 0 && payment <= type(uint128).max / 4);
        vm.assume(payment * 2 <= INITIAL_BALANCE);

        _commitRoot(payment);

        uint256 contractBalance = token.balanceOf(address(core));
        // Root order: buyer bonds 2P, seller bonds 2*runningTotal = 2P
        assert(contractBalance == payment * 4);
    }

    // ── INVARIANT 3: Correct Bond Amounts ────────────────────────
    //
    // After commit, buyer loses exactly 2*payment and seller loses
    // exactly 2*runningTotal (= 2*payment for root).

    function check_correctBondAmounts(uint256 payment) public {
        vm.assume(payment > 0 && payment <= type(uint128).max / 4);
        vm.assume(payment * 2 <= INITIAL_BALANCE);

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);

        _commitRoot(payment);

        uint256 buyerAfter = token.balanceOf(buyer);
        uint256 sellerAfter = token.balanceOf(seller);

        assert(buyerBefore - buyerAfter == payment * 2);
        assert(sellerBefore - sellerAfter == payment * 2);
    }

    // ── INVARIANT 4: Resolution Payouts ──────────────────────────
    //
    // After commit + resolve, seller receives sellerBond + payment
    // and buyer receives payment (their change back).
    // Net: seller gains +payment, buyer loses -payment. Token conservation holds.

    function check_resolutionPayouts(uint256 payment) public {
        vm.assume(payment > 0 && payment <= type(uint128).max / 4);
        vm.assume(payment * 2 <= INITIAL_BALANCE);

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);

        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("test"),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });

        bytes memory buyerSig = SigningTestHelper.signCommitment(address(core), c, BUYER_KEY);
        bytes memory sellerSig = SigningTestHelper.signCommitment(address(core), c, SELLER_KEY);

        (bytes32 processId,) = core.commit(c, buyerSig, sellerSig);

        // Resolve
        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](1);
        commitments[0] = c;

        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        uint256 buyerAfter = token.balanceOf(buyer);
        uint256 sellerAfter = token.balanceOf(seller);

        // Seller net gain = +payment
        assert(sellerAfter - sellerBefore == payment);
        // Buyer net loss = -payment
        assert(buyerBefore - buyerAfter == payment);
        // Contract is empty
        assert(token.balanceOf(address(core)) == 0);
    }

    // ── INVARIANT 5: Order Status Transitions ────────────────────
    //
    // Order status transitions are monotonic: 0 → 1 → 2 (never backwards).

    function check_orderStatusTransition(uint256 payment) public {
        vm.assume(payment > 0 && payment <= type(uint128).max / 4);
        vm.assume(payment * 2 <= INITIAL_BALANCE);

        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("test"),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });

        bytes memory buyerSig = SigningTestHelper.signCommitment(address(core), c, BUYER_KEY);
        bytes memory sellerSig = SigningTestHelper.signCommitment(address(core), c, SELLER_KEY);

        (bytes32 processId, bytes32 orderHash) = core.commit(c, buyerSig, sellerSig);

        // After commit: status = 1 (committed)
        assert(core.orderStatus(orderHash) == 1);

        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](1);
        commitments[0] = c;

        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        // After resolve: status = 2 (resolved)
        assert(core.orderStatus(orderHash) == 2);
    }

    // ── INVARIANT 6: Buyer Dominance ─────────────────────────────
    //
    // Only the root buyer can resolve. Any other caller must revert.
    // Uses low-level call instead of vm.expectRevert (Halmos compatibility).

    function check_buyerDominance_revert(uint256 payment, address caller) public {
        vm.assume(payment > 0 && payment <= type(uint128).max / 4);
        vm.assume(caller != buyer);
        vm.assume(payment * 2 <= INITIAL_BALANCE);

        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("test"),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });

        bytes memory buyerSig = SigningTestHelper.signCommitment(address(core), c, BUYER_KEY);
        bytes memory sellerSig = SigningTestHelper.signCommitment(address(core), c, SELLER_KEY);

        (bytes32 processId,) = core.commit(c, buyerSig, sellerSig);

        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](1);
        commitments[0] = c;

        // Any caller but the buyer, the seller included, is refused by the
        // buyer gate itself — use low-level call for Halmos
        vm.prank(caller);
        (bool success, bytes memory reason) =
            address(core).call(abi.encodeCall(core.resolveProcess, (processId, commitments)));
        assert(!success);
        assert(keccak256(reason) == keccak256(abi.encodeWithSelector(FigaroCore.NotProcessBuyer.selector)));
        // The control: the buyer's own call on the same list succeeds.
        vm.prank(buyer);
        (bool buyerOk,) = address(core).call(abi.encodeCall(core.resolveProcess, (processId, commitments)));
        assert(buyerOk);
    }

    // ── INVARIANT 7: Cumulative Value Monotonic ──────────────────
    //
    // After each sub-order commit, runningTotal strictly increases.

    function check_runningTotalMonotonic(uint256 payment1, uint256 payment2) public {
        vm.assume(payment1 > 0 && payment1 <= type(uint64).max);
        vm.assume(payment2 > 0 && payment2 <= type(uint64).max);
        uint256 cumAfterSub = payment1 + payment2;
        vm.assume(cumAfterSub * 2 <= INITIAL_BALANCE);

        // Mint extra for the sub-order bonds
        token.mint(buyer, cumAfterSub * 2);
        token.mint(seller, cumAfterSub * 2);

        bytes32 processId = _commitRoot(payment1);

        (,, uint256 cumBefore,) = core.processes(processId);
        assert(cumBefore == payment1);

        // Sub-order
        CommitmentTypes.Commitment memory c2 = CommitmentTypes.Commitment({
            processId: processId,
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment2,
            runningTotal: cumAfterSub,
            checkoutHash: keccak256("sub"),
            salt: 2,
            commitDeadline: block.timestamp + 1 hours
        });

        bytes memory buyerSig2 = SigningTestHelper.signCommitment(address(core), c2, BUYER_KEY);
        bytes memory sellerSig2 = SigningTestHelper.signCommitment(address(core), c2, SELLER_KEY);

        core.commit(c2, buyerSig2, sellerSig2);

        (,, uint256 cumAfter,) = core.processes(processId);
        assert(cumAfter == cumAfterSub);
        assert(cumAfter > cumBefore);
    }
}
