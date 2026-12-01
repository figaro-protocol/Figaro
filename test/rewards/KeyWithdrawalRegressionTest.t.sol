// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {RpgfIntegrationFixture} from "test/rewards/RpgfIntegrationTest.t.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {PROCESS_DESIGN_KIND} from "src/rewards/ProcessDesignKind.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";

/// The forfeit at the claim, held as a regression (`docs/DESIGN_DECISIONS.md`
/// § 41): the live-stake check on a process design runs at the count and at
/// the claim, so a designer that withdraws its stake before claiming forfeits
/// its unclaimed closed periods, and a designer that claims first keeps them.
contract KeyWithdrawalRegressionTest is RpgfIntegrationFixture {
    /// A process design whose stake was withdrawn never counts: the counter
    /// reads the flag the withdrawal sets. Its process is still attributed
    /// to it, for good.
    function test_aWithdrawnProcessDesignNeverCounts() public {
        vm.startPrank(designer);
        designs.withdrawDeposit(PROCESS_DESIGN_KIND, DESIGN);
        vm.stopPrank();
        (CommitmentTypes.Commitment memory c, bytes32[] memory proof) = _settle(DESIGN, 1);
        counter.recordUse(c, AGR, DESIGN, proof);
        assertEq(counter.tallyOf(DESIGN, 0), 0);
        vm.expectRevert(abi.encodeWithSelector(UsageCounter.ProcessDesignNotLive.selector, DESIGN));
        counter.recordUse(c, bytes32(0), bytes32(0), new bytes32[](0));
    }

    /// The forfeit: the share stays allocated in the period and nobody mints
    /// it. Nothing restores the stake: the key can never be registered again.
    function test_withdrawBeforeClaim_forfeitsTheUnclaimedPeriod() public {
        _settleAndRecord(DESIGN, 7);
        vm.warp(GENESIS + PERIOD);
        assertEq(minter.claimable(0, designer, _one(DESIGN)), FIRST, "the designer earned the whole period-0 release");

        vm.prank(designer);
        designs.withdrawDeposit(PROCESS_DESIGN_KIND, DESIGN);
        vm.prank(designer);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, DESIGN, designer));
        minter.claim(0, _one(DESIGN));
        vm.prank(designer);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, PROCESS_DESIGN_KIND, DESIGN));
        designs.register(PROCESS_DESIGN_KIND, DESIGN, "ipfs://again");

        minter.finalize(0);
        assertEq(minter.alloc(0), FIRST, "the share stays allocated");
        assertEq(minter.minted(0), 0, "and is never minted");
    }

    /// The order that keeps the period: claim, then withdraw the stake.
    function test_claimThenWithdraw_keepsTheEarnedPeriod() public {
        _settleAndRecord(DESIGN, 7);
        vm.warp(GENESIS + PERIOD);
        vm.startPrank(designer);
        minter.claim(0, _one(DESIGN));
        designs.withdrawDeposit(PROCESS_DESIGN_KIND, DESIGN);
        vm.stopPrank();
        assertEq(florin.balanceOf(designer), FIRST);

        (CommitmentTypes.Commitment memory late, bytes32[] memory proof) = _settle(DESIGN, 8);
        counter.recordUse(late, AGR, DESIGN, proof);
        assertEq(counter.tallyOf(DESIGN, 1), 0, "a use after the withdrawal earns nothing further");
    }
}
