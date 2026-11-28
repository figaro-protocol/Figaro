// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {ProcessRegistry} from "src/registries/ProcessRegistry.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";
import {FlorinToken} from "src/rewards/FlorinToken.sol";
import {MockERC20} from "src/mocks/MockERC20.sol";
import {AgreementTestHelper} from "test/helpers/AgreementTestHelper.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @notice Stands in for the DAO's treasury wallet, a contract wallet: its
///         owner sends a list of calls, and the wallet makes them in order in
///         one transaction, as a Safe does through a multi-send. A failed call
///         reverts the whole list with that call's own revert data.
contract TreasuryWalletStandIn {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    error NotOwner();

    address public immutable owner;

    constructor(address owner_) {
        owner = owner_;
    }

    /// @dev Takes the members registry stake back after the cooldown.
    receive() external payable {}

    function execute(Call[] calldata calls) external {
        if (msg.sender != owner) revert NotOwner();
        for (uint256 i = 0; i < calls.length; ++i) {
            (bool ok, bytes memory ret) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}

/// @notice End to end with no stubs: a real bonded process resolves, its use
///         is counted by the real counter under the process design its first
///         order names, the period closes, and the real minter pays real
///         florins to the process design's designer of record.
contract RpgfIntegrationTest is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore core;
    ProcessRegistry designs;
    MembersRegistry members;
    UsageCounter counter;
    RpgfMinter minter;
    FlorinToken florin;
    MockERC20 token;

    uint256 constant BUYER_KEY = 0xB0;
    uint256 constant SELLER_KEY = 0x51;
    address buyer;
    address seller;
    address designer = address(0xDE519);

    bytes32 constant DESIGN = keccak256("reference-process-design");
    bytes32 constant AGR = keccak256("reference-agreement");
    bytes32 constant PROVENANCE_LEAF = keccak256("figaro-agreement-provenance");

    uint64 constant GENESIS = 1;
    uint64 constant PERIOD = 182 days;
    uint64 constant SEASONING = 90 days;
    uint64 constant STAKED_AT = 1000;

    /// @dev Stands in for FigaroBatchVerifier — see UsageCounterTest.
    address constant batchVerifier = address(0xBA7C);
    uint256 constant T0 = 22_500_000 ether;
    uint256 constant T1 = 30_000_000 ether;
    uint256 constant T2 = 41_250_000 ether;
    uint256 constant NO_CEILING = type(uint128).max;

    function setUp() public {
        buyer = vm.addr(BUYER_KEY);
        seller = vm.addr(SELLER_KEY);

        core = new FigaroCore();
        token = new MockERC20("Test", "TST");
        designs = new ProcessRegistry(0);
        members = new MembersRegistry(0, 0);

        vm.warp(STAKED_AT);
        vm.prank(designer);
        designs.registerProcess(DESIGN, "ipfs://design");
        vm.prank(seller);
        members.register("ipfs://seller");
        vm.prank(designer);
        members.register("ipfs://designer");

        _deployTheRewards();

        token.mint(buyer, 1_000_000 ether);
        token.mint(seller, 1_000_000 ether);
        vm.prank(buyer);
        token.approve(address(core), type(uint256).max);
        vm.prank(seller);
        token.approve(address(core), type(uint256).max);

        vm.warp(STAKED_AT + SEASONING);
    }

    /// @dev The counter, the florin and the minter, over `members`.
    function _deployTheRewards() internal {
        florin = new FlorinToken();
        counter = new UsageCounter(
            address(core), address(members), address(designs), batchVerifier, 1, SEASONING, GENESIS, PERIOD
        );
        uint256[] memory amounts = new uint256[](3);
        (amounts[0], amounts[1], amounts[2]) = (T0, T1, T2);
        minter = new RpgfMinter(
            address(florin), address(counter), address(members), address(designs), amounts, NO_CEILING, T2
        );
        florin.registerMinter(address(minter), 600_000_000 ether);
    }

    /// @dev One real bonded process of one order whose agreement carries the
    ///      provenance leaf naming `AGR` and `design`. Returns the order and
    ///      the leaf's proof.
    function _settle(bytes32 design, uint256 salt)
        internal
        returns (CommitmentTypes.Commitment memory c, bytes32[] memory proof)
    {
        bytes32[] memory leaves = new bytes32[](2);
        leaves[0] = AgreementTestHelper.leafFor(keccak256("a-clause"), hex"5eed");
        leaves[1] = AgreementTestHelper.leafFor(PROVENANCE_LEAF, AgreementTestHelper.provenanceLeaf(AGR, design));
        proof = AgreementTestHelper.proofFor(leaves, 1);
        c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: 100 ether,
            runningTotal: 100 ether,
            checkoutHash: AgreementTestHelper.rootFor(leaves),
            salt: salt,
            commitDeadline: block.timestamp + 1 hours
        });
        (bytes32 processId,) = core.commit(
            c,
            SigningTestHelper.signCommitment(address(core), c, BUYER_KEY),
            SigningTestHelper.signCommitment(address(core), c, SELLER_KEY)
        );
        CommitmentTypes.Commitment[] memory all = new CommitmentTypes.Commitment[](1);
        all[0] = c;
        vm.prank(buyer);
        core.resolveProcess(processId, all);
    }

    function _settleAndRecord(bytes32 design, uint256 salt) internal {
        (CommitmentTypes.Commitment memory c, bytes32[] memory proof) = _settle(design, salt);
        counter.recordUse(c, AGR, design, proof);
    }

    function _one(bytes32 k) internal pure returns (bytes32[] memory a) {
        a = new bytes32[](1);
        a[0] = k;
    }

    // ── The whole path ──────────────────────────────────────────────

    function test_aResolvedProcessBecomesAFlorinPayout() public {
        _settleAndRecord(DESIGN, 1);

        vm.prank(designer);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.PeriodStillAccruing.selector, uint8(0)));
        minter.claim(0, _one(DESIGN));

        vm.warp(GENESIS + PERIOD);
        assertEq(counter.totalScoreIn(0), counter.scoreOf(DESIGN, 0));
        vm.prank(designer);
        minter.claim(0, _one(DESIGN));
        assertEq(florin.balanceOf(designer), T0, "the sole process design takes the period's allocation");
        assertEq(minter.minted(0), T0);
    }

    function test_anUncountedUseEarnsNothing() public {
        _settle(DESIGN, 1);
        vm.warp(GENESIS + PERIOD);
        assertEq(counter.totalScoreIn(0), 0);
        vm.prank(designer);
        vm.expectRevert(RpgfMinter.NothingToClaim.selector);
        minter.claim(0, _one(DESIGN));
        minter.finalize(0);
        assertEq(minter.carry(), T0, "the unallocated budget rolls over");
    }

    /// A period's unallocated budget rolls into the next.
    function test_aLaterPeriodPaysItsBudgetAndWhatRolledIn() public {
        vm.warp(GENESIS + PERIOD);
        _settleAndRecord(DESIGN, 2);
        vm.warp(GENESIS + 2 * PERIOD);
        vm.prank(designer);
        minter.claim(1, _one(DESIGN));
        assertEq(florin.balanceOf(designer), T2, "30M and the 22.5M rolled, cut to the 41.25M maximum");
        assertEq(minter.carry(), T0 + T1 - T2);
    }

    /// A process design registered less than the seasoning time ago earns
    /// nothing for the processes run from it meanwhile.
    function test_anUnseasonedProcessDesignEarnsNothing() public {
        bytes32 fresh = keccak256("a-fresh-process-design");
        vm.prank(designer);
        designs.registerProcess(fresh, "ipfs://fresh");
        _settleAndRecord(fresh, 3);
        assertEq(counter.scoreOf(fresh, 0), 0);
        (uint64 c,,) = counter.accrualOf(fresh, 0);
        assertEq(c, 0, "no use is counted for it");
    }

    function test_aProvenanceLeafMustNameTheProcessDesignClaimed() public {
        (CommitmentTypes.Commitment memory c, bytes32[] memory proof) = _settle(DESIGN, 4);
        vm.expectRevert(UsageCounter.InvalidInclusionProof.selector);
        counter.recordUse(c, AGR, keccak256("another-process-design"), proof);
    }

    function test_aStrangerCannotClaimAProcessDesignItDidNotRegister() public {
        address stranger = address(0x5745);
        vm.prank(stranger);
        members.register("ipfs://stranger");
        _settleAndRecord(DESIGN, 5);
        vm.warp(GENESIS + PERIOD);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, DESIGN, stranger));
        minter.claim(0, _one(DESIGN));
    }

    // ── The treasury wallet's claim ─────────────────────────────────
    //
    // The DAO's treasury wallet may register a process design and hold no
    // member stake between claims. The claim reads a live member stake on the
    // claimant in the claim's block only, so the treasury wallet registers a
    // stake, claims and requests withdrawal in one transaction, and takes the
    // stake back after the cooldown.

    uint256 constant STAKE = 0.05 ether;
    uint256 constant COOLDOWN = 28 days;
    bytes32 constant TREASURY_DESIGN = keccak256("a-process-design-of-the-treasury");
    address constant TREASURY_OWNER = address(0x7E5);
    address constant OPERATOR = address(0x0EA0);

    /// @dev A members registry with a stake and a cooldown, read by a fresh
    ///      counter and minter; the seller and the operator account are
    ///      members. The treasury wallet registers a process design, it
    ///      seasons, one resolved process uses it, and the period closes.
    function _treasuryDesignUsedInAClosedPeriod() internal returns (TreasuryWalletStandIn treasury) {
        vm.warp(STAKED_AT);
        members = new MembersRegistry(STAKE, COOLDOWN);
        vm.deal(seller, STAKE);
        vm.prank(seller);
        members.register{value: STAKE}("ipfs://seller");
        vm.deal(OPERATOR, STAKE);
        vm.prank(OPERATOR);
        members.register{value: STAKE}("ipfs://dao-operator");
        _deployTheRewards();

        treasury = new TreasuryWalletStandIn(TREASURY_OWNER);
        _execute(
            treasury,
            _call(
                address(designs),
                0,
                abi.encodeCall(ProcessRegistry.registerProcess, (TREASURY_DESIGN, "ipfs://treasury-design"))
            )
        );
        (address registeredBy,,,) = designs.bindings(TREASURY_DESIGN);
        assertEq(registeredBy, address(treasury), "the treasury wallet registered the process design");

        vm.warp(STAKED_AT + SEASONING);
        _settleAndRecord(TREASURY_DESIGN, 1);
        vm.warp(GENESIS + PERIOD);
    }

    function _call(address to, uint256 value, bytes memory data)
        internal
        pure
        returns (TreasuryWalletStandIn.Call[] memory calls)
    {
        calls = new TreasuryWalletStandIn.Call[](1);
        calls[0] = TreasuryWalletStandIn.Call(to, value, data);
    }

    function _execute(TreasuryWalletStandIn treasury, TreasuryWalletStandIn.Call[] memory calls) internal {
        vm.prank(TREASURY_OWNER);
        treasury.execute(calls);
    }

    function _claimTreasuryDesign() internal view returns (TreasuryWalletStandIn.Call memory) {
        return TreasuryWalletStandIn.Call(
            address(minter), 0, abi.encodeCall(RpgfMinter.claim, (uint8(0), _one(TREASURY_DESIGN)))
        );
    }

    /// The registrant with no member stake is refused at the claim, and
    /// quoted zero.
    function test_theTreasuryWalletWithNoMemberStakeIsRefusedAtTheClaim() public {
        TreasuryWalletStandIn treasury = _treasuryDesignUsedInAClosedPeriod();
        assertFalse(members.registered(address(treasury)));
        assertEq(minter.claimable(0, address(treasury), _one(TREASURY_DESIGN)), 0);

        TreasuryWalletStandIn.Call[] memory claimOnly = new TreasuryWalletStandIn.Call[](1);
        claimOnly[0] = _claimTreasuryDesign();
        vm.prank(TREASURY_OWNER);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotLiveMember.selector, address(treasury)));
        treasury.execute(claimOnly);
        assertEq(florin.balanceOf(address(treasury)), 0);
    }

    /// In one transaction the treasury wallet registers a member stake,
    /// claims and requests withdrawal, and holds the florins and no live
    /// membership at its end. The stake stays locked for the cooldown and
    /// comes back after it.
    function test_theTreasuryWalletRegistersClaimsAndRequestsWithdrawalInOneTransaction() public {
        TreasuryWalletStandIn treasury = _treasuryDesignUsedInAClosedPeriod();
        vm.deal(address(treasury), STAKE);

        TreasuryWalletStandIn.Call[] memory calls = new TreasuryWalletStandIn.Call[](3);
        calls[0] = TreasuryWalletStandIn.Call(address(members), STAKE, abi.encodeCall(MembersRegistry.register, ("")));
        calls[1] = _claimTreasuryDesign();
        calls[2] =
            TreasuryWalletStandIn.Call(address(members), 0, abi.encodeCall(MembersRegistry.requestWithdrawal, ()));
        _execute(treasury, calls);

        assertEq(florin.balanceOf(address(treasury)), T0, "the sole scorer takes the period's allocation");
        assertEq(minter.minted(0), T0);
        assertFalse(members.registered(address(treasury)), "no live membership after the transaction");
        assertEq(members.pendingDeposit(address(treasury)), STAKE);
        uint256 releaseAt = block.timestamp + COOLDOWN;
        assertEq(members.releaseAt(address(treasury)), releaseAt);

        TreasuryWalletStandIn.Call[] memory withdrawCall =
            _call(address(members), 0, abi.encodeCall(MembersRegistry.withdraw, ()));
        vm.prank(TREASURY_OWNER);
        vm.expectRevert(abi.encodeWithSelector(MembersRegistry.CooldownActive.selector, releaseAt));
        treasury.execute(withdrawCall);

        vm.warp(releaseAt);
        _execute(treasury, withdrawCall);
        assertEq(address(treasury).balance, STAKE, "the stake comes back after the cooldown");
    }

    /// The operator account holds a live member stake and is not the process
    /// design's registrant: its claim is refused on the process design.
    function test_theOperatorAccountCannotClaimTheTreasuryWalletsProcessDesign() public {
        _treasuryDesignUsedInAClosedPeriod();
        assertTrue(members.registered(OPERATOR));
        vm.prank(OPERATOR);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, TREASURY_DESIGN, OPERATOR));
        minter.claim(0, _one(TREASURY_DESIGN));
    }
}
