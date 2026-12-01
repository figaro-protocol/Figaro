// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BatchHashes} from "test/helpers/BatchHashes.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/core/verifier/FigaroBatchVerifier.sol";
import "src/mocks/MockSP1Verifier.sol";
import "src/mocks/MockReentrantToken.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import {MockProcessDesignStake} from "test/helpers/MockProcessDesignStake.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title BuyerWalletForwarder — the buyer's wallet code, called back by the bond token
/// @notice Etched at the buyer's address, as code an EIP-7702 delegation
///         installs, so a call the token makes through it reaches the Core
///         with the buyer as `msg.sender`. It hands back the target's answer or
///         its revert data unchanged.
contract BuyerWalletForwarder {
    function forward(address target, bytes calldata data) external returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return ret;
    }
}

/// @title ReentrancyAdversarialTest — a malicious denomination token tries to
///        re-enter FigaroCore and the batch verifier during a token movement.
/// @notice Each test arms `MockReentrantToken` with a call that is well formed:
///         `replay` first sends the same bytes from the token, outside any
///         token movement, under a state snapshot, and the call succeeds. The
///         test then lets the token send it from inside a transfer of the
///         guarded function and asserts that it reverted with the guard's own
///         error, `ReentrancyGuardReentrantCall()`, and nothing else, while the
///         outer call still completes with correct balances.
contract ReentrancyAdversarialTest is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore internal core;
    MockReentrantToken internal token;

    uint256 internal constant BUYER_KEY = 0xB0B;
    uint256 internal constant SELLER_KEY = 0x5E11;
    address internal buyer;
    address internal seller;

    function setUp() public {
        buyer = vm.addr(BUYER_KEY);
        seller = vm.addr(SELLER_KEY);

        token = new MockReentrantToken();
        core = new FigaroCore();

        token.mint(buyer, 100_000 ether);
        token.mint(seller, 100_000 ether);
        vm.prank(buyer);
        token.approve(address(core), type(uint256).max);
        vm.prank(seller);
        token.approve(address(core), type(uint256).max);
    }

    // ── The control and the guard's verdict ──────────────────────────────

    /// @dev Before the outer call runs: the armed call, sent by the token
    ///      outside any token movement, succeeds, so its arguments, the
    ///      approvals and the state it needs are all in order. The state is
    ///      then put back, the token still armed.
    function _assertArmedCallSucceedsOutsideTheGuard() internal {
        uint256 snapshot = vm.snapshotState();
        (bool ok,) = token.replay();
        assertTrue(ok, "control: the same call, from the same caller, succeeds outside the guard");
        vm.revertToState(snapshot);
    }

    /// @dev After the outer call: the token sent the armed call from inside a
    ///      transfer, and it reverted with the guard's own error and no other
    ///      data. Any other cause of a revert fails the comparison.
    function _assertRefusedByTheGuard() internal view {
        assertTrue(token.reentryAttempted(), "the token must have attempted re-entry");
        assertTrue(token.reentryReverted(), "the call from inside the transfer reverted");
        assertEq(
            token.reentryRevertData(),
            abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector),
            "it reverted with the guard's own error, and nothing else"
        );
    }

    // ── Signing helpers (FigaroCore EIP-712) ─────────────────────────────

    function _root(uint256 payment) internal view returns (CommitmentTypes.Commitment memory) {
        return _root(payment, 1);
    }

    function _root(uint256 payment, uint256 salt) internal view returns (CommitmentTypes.Commitment memory) {
        return CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("reentry-agreement"),
            salt: salt,
            commitDeadline: block.timestamp + 1 hours
        });
    }

    // ═══════════════════════════════════════════════════════════════
    // commit: the token re-enters during the bond pull
    // ═══════════════════════════════════════════════════════════════

    function test_commit_reentry_isBlocked_resolutionStillCorrect() public {
        CommitmentTypes.Commitment memory c = _root(50 ether);
        bytes memory buyerSig = SigningTestHelper.signCommitment(address(core), c, BUYER_KEY);
        bytes memory sellerSig = SigningTestHelper.signCommitment(address(core), c, SELLER_KEY);

        // The inner call is a second root order both parties signed (another
        // salt), so nothing the outer commit writes refuses it: any wallet may
        // send it, and both parties hold the balance and the approval. Only the
        // guard stands between it and a commit inside the buyer-bond pull.
        CommitmentTypes.Commitment memory inner = _root(50 ether, 2);
        token.arm(
            address(core),
            abi.encodeCall(
                core.commit,
                (
                    inner,
                    SigningTestHelper.signCommitment(address(core), inner, BUYER_KEY),
                    SigningTestHelper.signCommitment(address(core), inner, SELLER_KEY)
                )
            )
        );
        _assertArmedCallSucceedsOutsideTheGuard();

        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);

        core.commit(c, buyerSig, sellerSig);

        _assertRefusedByTheGuard();

        // The outer commit still completed correctly, exactly once: buyer bonds
        // 2×payment, seller bonds 2×runningTotal — no double-pull, and the
        // inner order was never committed.
        assertEq(buyerBefore - token.balanceOf(buyer), 100 ether, "buyer bonds 2x payment, once");
        assertEq(sellerBefore - token.balanceOf(seller), 100 ether, "seller bonds 2x cumulative, once");
        assertEq(token.balanceOf(address(core)), 200 ether, "the Core holds one order's bonds");
    }

    // ═══════════════════════════════════════════════════════════════
    // resolveProcess: the token re-enters during a payout
    // ═══════════════════════════════════════════════════════════════

    function test_resolve_reentry_isBlocked_payoutsStillCorrect() public {
        CommitmentTypes.Commitment memory c = _root(50 ether);
        (bytes32 processId, bytes32 orderHash) = core.commit(
            c,
            SigningTestHelper.signCommitment(address(core), c, BUYER_KEY),
            SigningTestHelper.signCommitment(address(core), c, SELLER_KEY)
        );

        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](1);
        commitments[0] = c;

        // The buyer's wallet carries code that forwards a call, so the token
        // reaches the Core as the buyer, the one sender `resolveProcess`
        // accepts. Arm the token to re-enter resolveProcess, with the same
        // arguments, through it during the first payout transfer.
        vm.etch(buyer, address(new BuyerWalletForwarder()).code);
        token.arm(
            buyer,
            abi.encodeCall(
                BuyerWalletForwarder.forward,
                (address(core), abi.encodeCall(core.resolveProcess, (processId, commitments)))
            )
        );
        _assertArmedCallSucceedsOutsideTheGuard();

        uint256 sellerBefore = token.balanceOf(seller);
        uint256 buyerBefore = token.balanceOf(buyer);

        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        _assertRefusedByTheGuard();

        // Payouts are exactly once: seller 2×cum + payment = 150, buyer 50.
        assertEq(token.balanceOf(seller) - sellerBefore, 150 ether, "seller paid once");
        assertEq(token.balanceOf(buyer) - buyerBefore, 50 ether, "buyer paid once");
        // The order is resolved once: its status is 2 (FigaroCore: 0 unknown,
        // 1 committed, 2 resolved), and the process has no open order left.
        assertEq(core.orderStatus(orderHash), 2, "the order reads as resolved");
        (,,, uint256 activeOrderCount) = core.processes(processId);
        assertEq(activeOrderCount, 0, "the process has no open order");
    }

    // ═══════════════════════════════════════════════════════════════
    // FigaroBatchVerifier.settleBatch: the token re-enters during
    // net-position reconciliation
    // ═══════════════════════════════════════════════════════════════

    function test_settleBatch_reentry_isBlocked() public {
        // A minimal batch verifier over the malicious token. The mock SP1
        // verifier accepts any proof, so we drive settleBatch directly with
        // hand-built public values (this suite exercises the reentrancy guard,
        // not the proof — the proof path is covered in FigaroBatchVerifierTest).
        MockSP1Verifier sp1 = new MockSP1Verifier();

        // A counter is required for construction; this batch credits no usage,
        // so the verifier's call to it is a no-op and only the guard is under
        // test here.
        uint64[] memory periods = new uint64[](1);
        periods[0] = type(uint64).max;
        UsageCounter usageCounter = new UsageCounter(
            address(new FigaroCore()),
            address(new MembersRegistry(0, 0)),
            address(new MockProcessDesignStake()),
            vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1),
            0,
            0,
            periods[0]
        );
        FigaroBatchVerifier verifier = new FigaroBatchVerifier(address(sp1), bytes32(uint256(1)), address(usageCounter));

        // One payout position: the verifier pushes 10 tokens to `seller` from
        // its own balance. Fund the verifier and route the push through the
        // malicious token.
        token.mint(address(verifier), 1_000 ether);

        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](1);
        positions[0] = FigaroBatchVerifier.NetPosition(address(token), seller, 0, 10 ether);
        FigaroBatchVerifier.BatchEventData memory events =
            FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));

        bytes memory pv = abi.encode(
            verifier.genesisRoot(),
            keccak256("next"),
            uint64(block.chainid),
            address(verifier),
            BatchHashes.positions(positions),
            keccak256(""), // empty attestations
            keccak256(abi.encodePacked(uint8(0), bytes32(0), uint64(0))), // no uses
            uint64(block.timestamp),
            keccak256("") // empty operation stream
        );

        FigaroBatchVerifier.BatchUsageData memory usage;
        usage.uses = new IUsageCounter.BatchUse[](0);

        // Arm the token to re-enter settleBatch, with the same arguments,
        // during the payout push. The state root moves only after the push,
        // so without the guard the same proven batch would land twice.
        token.arm(address(verifier), abi.encodeCall(verifier.settleBatch, (hex"", pv, positions, events, usage, hex"")));
        _assertArmedCallSucceedsOutsideTheGuard();

        uint256 sellerBefore = token.balanceOf(seller);
        verifier.settleBatch(hex"", pv, positions, events, usage, hex"");

        _assertRefusedByTheGuard();

        // The outer resolution paid the seller exactly once and advanced state.
        assertEq(token.balanceOf(seller) - sellerBefore, 10 ether, "seller paid once");
        assertEq(verifier.stateRoot(), keccak256("next"), "state advanced once");
        assertEq(verifier.batchCount(), 1, "one batch resolved");
    }
}
