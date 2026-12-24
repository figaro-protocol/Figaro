// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {EchidnaFuzzer} from "src/echidna/EchidnaFuzzer.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title EchidnaHarnessesLiveTest — the fuzz harness's actions land
/// @notice A property fuzzer passes a harness whose every action reverts, or
///         whose actions swallow every failure, having explored nothing. This
///         file calls each action of the harness once, through the real
///         `FigaroCore`, and asserts the state moved: a commit put both bonds
///         in the Core, a resolve paid them out. A harness whose signing domain
///         drifted from the Core's, or whose actions lost their caller rights,
///         fails here.
contract EchidnaHarnessesLiveTest is Test {
    // ── FigaroCore harness ───────────────────────────────────────────

    function test_theCoreHarnessCommitsAndResolves() public {
        EchidnaFuzzer f = new EchidnaFuzzer();
        FigaroCore core = f.core();
        IERC20 token = IERC20(address(f.token()));
        assertEq(token.balanceOf(address(core)), 0, "the Core starts empty");

        // A root of 100: buyer bond 2 × 100, seller bond 2 × 100.
        f.action_commitRoot(0, 100 ether);
        assertEq(token.balanceOf(address(core)), 400 ether, "the root commit landed both bonds");

        // A sub-order of 50 on process 0: running total 150, bonds 2 × 50 + 2 × 150.
        f.action_commitSub(0, 1, 50 ether);
        assertEq(token.balanceOf(address(core)), 800 ether, "the sub-order commit landed both bonds");

        // A second buyer's root of 10 and a root-and-sub of 1 + 2.
        f.action_commitRoot_buyer2(2, 10 ether);
        assertEq(token.balanceOf(address(core)), 840 ether, "buyer2's root landed");
        f.action_commitRootAndSub(1 ether, 2 ether);
        // Root of 1: bonds 2 + 2. Sub of 2 at running total 3: bonds 4 + 6.
        assertEq(token.balanceOf(address(core)), 840 ether + 4 ether + 10 ether, "root-and-sub landed");

        // The negative actions are refused and leave the Core's balance as it is.
        uint256 held = token.balanceOf(address(core));
        f.action_resolve_wrong_sender(0, 0);
        f.action_resolve_incomplete(0);
        assertEq(token.balanceOf(address(core)), held, "no refused resolve moved a token");

        // Resolve process 0: its two orders' bonds (800) leave the Core.
        f.action_resolve(0);
        assertEq(token.balanceOf(address(core)), held - 800 ether, "the resolve paid out process 0");

        f.action_mint_buyer(1 ether);
        f.action_mint_buyer2(1 ether);
        f.action_mint_seller(0, 1 ether);

        assertTrue(f.echidna_solvency(), "solvency");
        assertTrue(f.echidna_active_count_consistent(), "active count");
        assertTrue(f.echidna_cumulative_accounting(), "cumulative");
        assertTrue(f.echidna_state_monotonicity(), "monotonicity");
        assertTrue(f.echidna_token_conservation(), "conservation");
        assertTrue(f.echidna_buyer_dominance(), "buyer dominance");
        assertTrue(f.echidna_atomic_resolution(), "atomic resolution");
        assertTrue(f.echidna_valid_calls_land(), "every call the Core must accept landed");
    }

    // ── The lists of the harness's properties ────────────────────────

    /// @dev The identifier after each `marker` in `text` that a lowercase
    ///      letter follows: the property names a file declares or lists.
    function _namesAfter(string memory text, bytes memory marker) internal pure returns (string[] memory names) {
        bytes memory t = bytes(text);
        names = new string[](64);
        uint256 found;
        for (uint256 i = 0; i + marker.length < t.length; i++) {
            bool here = true;
            for (uint256 k = 0; here && k < marker.length; k++) {
                here = t[i + k] == marker[k];
            }
            uint256 end = i + marker.length;
            if (!here || t[end] < "a" || t[end] > "z") continue;
            while (end < t.length && ((t[end] >= "a" && t[end] <= "z") || t[end] == "_")) end++;
            bytes memory name = new bytes(end - i - marker.length);
            for (uint256 k = 0; k < name.length; k++) {
                name[k] = t[i + marker.length + k];
            }
            names[found++] = string(name);
        }
        assembly {
            mstore(names, found)
        }
    }

    function _assertEachIsAmong(string[] memory these, string[] memory those, string memory what) internal pure {
        for (uint256 i = 0; i < these.length; i++) {
            bool among;
            for (uint256 j = 0; !among && j < those.length; j++) {
                among = keccak256(bytes(these[i])) == keccak256(bytes(those[j]));
            }
            assertTrue(among, string.concat(what, ": echidna_", these[i]));
        }
    }

    /// The harness's `echidna_*` declarations are the one list of its
    /// properties. Each file that repeats the names for a reader names every
    /// declared property and no other.
    function test_everyListOfThePropertiesIsTheHarnesssOwn() public view {
        string[] memory declared = _namesAfter(vm.readFile("src/echidna/EchidnaFuzzer.sol"), "function echidna_");
        assertGt(declared.length, 0, "the harness declares properties");
        string[3] memory lists = ["echidna.yaml", "scripts/test-echidna.sh", "scripts/test-medusa.sh"];
        for (uint256 i = 0; i < lists.length; i++) {
            string[] memory listed = _namesAfter(vm.readFile(lists[i]), "echidna_");
            _assertEachIsAmong(declared, listed, string.concat(lists[i], " omits a declared property"));
            _assertEachIsAmong(listed, declared, string.concat(lists[i], " names a property the harness lacks"));
        }
    }
}
