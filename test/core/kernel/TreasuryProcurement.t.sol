// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {MockERC20} from "src/mocks/MockERC20.sol";
import {MockTreasuryMultisig} from "src/mocks/MockTreasuryMultisig.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title TreasuryProcurementTest
/// @notice The DAO treasury structure, rehearsed end to end: a 2-of-3
///         multisig holds tokens; a procurement funds a
///         dedicated operator-EOA with EXACTLY the deal's needs (blast radius
///         = the current procurement, never the treasury); the EOA buys
///         through FigaroCore as an ordinary bonded buyer (the treasury
///         itself can never sign — FigaroCore is ECDSA-only); resolution
///         returns the bond and the residual sweeps back, so the treasury's
///         net spend is exactly the payment. The multisig is a mock; its own
///         custody rules are not this file's subject.
contract TreasuryProcurementTest is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore internal core;
    /// @dev The Core's domain, read from it once deployed: a signature made
    ///      after a cheatcode (`vm.prank`, `vm.expectRevert`) reads no contract,
    ///      so the cheatcode reaches the call under test.
    bytes32 internal coreDomain;
    MockERC20 internal token;
    MockTreasuryMultisig internal treasury;

    uint256 internal constant OWNER1_KEY = 0x0101;
    uint256 internal constant OWNER2_KEY = 0x0102;
    uint256 internal constant OWNER3_KEY = 0x0103;
    uint256 internal constant OPERATOR_KEY = 0x0EA0;
    uint256 internal constant SELLER_KEY = 0x5E11;

    address internal owner1;
    address internal owner2;
    address internal owner3;
    address internal operator;
    address internal seller;

    uint256 internal constant HELD = 1_000_000 ether;
    uint256 internal constant PAYMENT = 1_000 ether;

    function setUp() public {
        owner1 = vm.addr(OWNER1_KEY);
        owner2 = vm.addr(OWNER2_KEY);
        owner3 = vm.addr(OWNER3_KEY);
        operator = vm.addr(OPERATOR_KEY);
        seller = vm.addr(SELLER_KEY);

        core = new FigaroCore();

        coreDomain = core.DOMAIN_SEPARATOR();
        token = new MockERC20("Mock", "MOCK");

        address[] memory owners = new address[](3);
        owners[0] = owner1;
        owners[1] = owner2;
        owners[2] = owner3;
        treasury = new MockTreasuryMultisig(owners, 2);

        // What the treasury holds, plus an arm's-length seller's own tokens
        // for the deal's bond.
        token.mint(address(treasury), HELD);
        token.mint(seller, 10_000 ether);

        vm.prank(seller);
        token.approve(address(core), type(uint256).max);
    }

    // ── EIP-712 helpers (the FigaroCore-test idiom) ─────────────────────

    function _procurementCommitment() internal view returns (CommitmentTypes.Commitment memory) {
        return CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: operator,
            seller: seller,
            token: address(token),
            payment: PAYMENT,
            runningTotal: PAYMENT,
            checkoutHash: keccak256("procurement-agreement"),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });
    }

    /// @dev The 2-of-3 funding act: owner1 proposes the transfer, owner2
    ///      approves, anyone executes.
    function _fundOperator(uint256 amount) internal {
        bytes memory data = abi.encodeCall(token.transfer, (operator, amount));
        uint256 fundingNonce = treasury.nonce();
        vm.prank(owner1);
        bytes32 txHash = treasury.propose(address(token), 0, data);
        vm.prank(owner2);
        treasury.approveHash(txHash);
        treasury.execute(address(token), 0, data, fundingNonce);
    }

    // ── The rehearsal ───────────────────────────────────────────────

    function test_ProcurementEndToEnd_TreasuryNetSpendIsExactlyThePayment() public {
        // 1. Fund the operator-EOA with EXACTLY the deal's pull (FigaroCore
        //    pulls 2× payment from the buyer at commit).
        _fundOperator(2 * PAYMENT);
        assertEq(token.balanceOf(operator), 2 * PAYMENT, "blast radius: the EOA holds only this procurement");
        assertEq(token.balanceOf(address(treasury)), HELD - 2 * PAYMENT);

        // 2. The EOA buys through FigaroCore as an ordinary bonded buyer.
        vm.prank(operator);
        token.approve(address(core), 2 * PAYMENT);
        CommitmentTypes.Commitment memory c = _procurementCommitment();
        (bytes32 processId,) = core.commit(
            c,
            SigningTestHelper.signCommitment(coreDomain, c, OPERATOR_KEY),
            SigningTestHelper.signCommitment(coreDomain, c, SELLER_KEY)
        );
        assertEq(token.balanceOf(operator), 0, "in flight, the EOA holds nothing outside escrow");

        // 3. Buyer-dominant resolution: the seller is paid, the buyer bond
        //    residual returns to the EOA.
        uint256 sellerBefore = token.balanceOf(seller);
        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](1);
        commitments[0] = c;
        vm.prank(operator);
        core.resolveProcess(processId, commitments);
        assertEq(token.balanceOf(seller) - sellerBefore, 3 * PAYMENT, "seller: own 2x bond back + the payment");
        assertEq(token.balanceOf(operator), PAYMENT, "buyer residual: 2x locked, payment spent");

        // 4. Sweep-back: the residual returns to the treasury; the DAO's net
        //    spend is EXACTLY the payment.
        vm.prank(operator);
        token.transfer(address(treasury), PAYMENT);
        assertEq(token.balanceOf(address(treasury)), HELD - PAYMENT, "net spend == payment");
        assertEq(token.balanceOf(operator), 0, "the EOA ends empty");
    }

    // ── The treasury is no party to the Core ────────────────────────
    // The multisig's own custody rules (threshold, owners, replay) are the
    // mock's, not a shipped contract's, and are not tested here.

    function test_aCommitmentNamingTheTreasuryAsBuyerFailsSignatureRecovery() public {
        // FigaroCore recovers ECDSA signatures; a contract address can never
        // produce one for itself — the structural reason the operator-EOA
        // exists. A commitment naming the treasury as buyer cannot carry a
        // valid buyer signature from the treasury.
        CommitmentTypes.Commitment memory c = _procurementCommitment();
        c.buyer = address(treasury);
        bytes memory anySig = SigningTestHelper.signCommitment(coreDomain, c, OWNER1_KEY); // an owner signing is NOT the treasury signing
        vm.expectRevert(FigaroCore.InvalidBuyerSignature.selector);
        core.commit(c, anySig, SigningTestHelper.signCommitment(coreDomain, c, SELLER_KEY));
    }
}
