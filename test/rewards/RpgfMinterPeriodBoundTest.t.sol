// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";
import {FlorinToken} from "src/rewards/FlorinToken.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {PROCESS_DESIGN_KIND} from "src/rewards/ProcessDesignKind.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";

/// @notice A counter of two periods, each closed, each with one count of one
///         process design. The minter reads the number of periods from its
///         counter; `UsageCounter` answers 256, which no `uint8` period id
///         reaches, so only a counter of fewer periods reaches the minter's
///         `UnknownPeriod` checks.
contract TwoPeriodCounter {
    bytes32 public immutable design;

    constructor(bytes32 _design) {
        design = _design;
    }

    function periodCount() external pure returns (uint256) {
        return 2;
    }

    function periodClosed(uint8) external pure returns (bool) {
        return true;
    }

    function totalTallyIn(uint8) external pure returns (uint256) {
        return 1;
    }

    function tallyOf(bytes32 processDesignHash, uint8) external view returns (uint256) {
        return processDesignHash == design ? 1 : 0;
    }
}

/// @notice RpgfMinter refuses a period its counter does not have, by name,
///         in the quote and in the claim, before anything else is read. Past
///         the counter's last period every count reads as closed with use, so
///         without the check the quote and the claim would pay a period that
///         does not exist.
contract RpgfMinterPeriodBoundTest is Test {
    bytes32 constant D = keccak256("process-design-d");
    address alice = address(0xA11CE);

    RpgfMinter minter;
    FlorinToken florin;

    function setUp() public {
        KeyRegistry designs = new KeyRegistry(0);
        MembersRegistry members = new MembersRegistry(0, 0);
        vm.startPrank(alice);
        designs.register(PROCESS_DESIGN_KIND, D, "ipfs://d");
        members.register("ipfs://member");
        vm.stopPrank();

        florin = new FlorinToken();
        TwoPeriodCounter counter = new TwoPeriodCounter(D);
        minter = new RpgfMinter(address(florin), address(counter), address(members), address(designs), 600, 2);
        florin.registerMinter(address(minter), 600);
    }

    function _one(bytes32 k) internal pure returns (bytes32[] memory a) {
        a = new bytes32[](1);
        a[0] = k;
    }

    /// The control: the counter's last period is quoted and paid.
    function test_theLastPeriodOfTheCounterIsQuotedAndPaid() public {
        uint256 quote = minter.claimable(1, alice, _one(D));
        assertGt(quote, 0, "the last period is quoted");
        vm.prank(alice);
        minter.claim(1, _one(D));
        assertEq(florin.balanceOf(alice), quote, "and paid what was quoted");
    }

    /// The first period past the counter's last is refused by the quote.
    function test_aQuoteOfAPeriodPastTheCounterIsRefused() public {
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.UnknownPeriod.selector, uint8(2)));
        minter.claimable(2, alice, _one(D));
    }

    /// The first period past the counter's last is refused by the claim, and
    /// nothing is minted or finalized.
    function test_aClaimOfAPeriodPastTheCounterIsRefused() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.UnknownPeriod.selector, uint8(2)));
        minter.claim(2, _one(D));
        assertEq(florin.totalSupply(), 0, "nothing minted");
        assertEq(minter.finalizedThrough(), 0, "nothing finalized");
    }
}
