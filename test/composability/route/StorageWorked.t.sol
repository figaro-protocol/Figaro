// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";

/// Counts the storage words the route contract holds: the ones it has set since `_watch`, and the ones still set.
abstract contract Slots is Base {
    /// The reentrancy guard's word (OpenZeppelin, ERC-7201): one for the contract, not a route's.
    bytes32 constant GUARD = 0x9b779b17422d0df92223018b32b4d1fa46e071723d6817e2486d003becc55f00;

    bytes32[] internal slots; // every word seen set after a call
    mapping(bytes32 => bool) internal seen;

    function _watch() internal {
        vm.record();
    }

    /// After a call: the words it wrote that hold something are counted, once each.
    function _note() internal {
        (, bytes32[] memory wrote) = vm.accesses(address(rd));
        for (uint256 x; x < wrote.length; ++x) {
            if (wrote[x] == GUARD || seen[wrote[x]] || vm.load(address(rd), wrote[x]) == 0) continue;
            seen[wrote[x]] = true;
            slots.push(wrote[x]);
        }
    }

    function _written() internal view returns (uint256) {
        return slots.length;
    }

    function _left() internal view returns (uint256 left) {
        for (uint256 x; x < slots.length; ++x) {
            if (vm.load(address(rd), slots[x]) != 0) ++left;
        }
    }
}

/// One route from its creation to its last claim: 3 legs, 3 trucks, one a leg, and 10 pledges of which 4 are placed,
/// each one piece over the three legs (4 processes, 12 orders), and 6 have no place. The outcome is stated in one call.
contract StorageWorkedTest is Slots {
    function test_words_a_whole_route_writes_and_leaves() public {
        _watch();
        for (uint256 l; l < 3; ++l) {
            _plainLeg(4, 80e6, 15e6);
        }
        _create();
        _note();
        for (uint256 i; i < 10; ++i) {
            _pledge(_new(), 1, 7);
            _note();
        }
        for (uint256 l; l < 3; ++l) {
            _truck(_new(), l, 1);
            _note();
        }
        vm.warp(CLOSE);
        _state(1 | 1 << 32 | 1 << 64);
        _note();
        vm.warp(OUTCOME);
        _place();
        _note();
        assertEq(procs.length, 4);
        for (uint256 x; x < 4; ++x) {
            assertEq(count[procs[x]], 3);
            _signAll(procs[x]);
            _note();
            assertTrue(_commit(procs[x]));
            _note();
        }
        vm.warp(COMMIT + 1);
        for (uint256 i = 4; i < 10; ++i) {
            rd.claimPledge(id, i, ps[i]);
            _note();
        }
        for (uint256 l; l < 3; ++l) {
            rd.claimTruck(id, l, 0);
            _note();
        }
        _claimAll(); // nothing more: every call of it is refused
        _note();
        assertEq(_bal(address(rd)), 0, "tokens in, tokens out");
        emit log_named_uint("words written", _written());
        emit log_named_uint("words left after the last claim", _left());
        // The route's 7 words and one a leg; one a pledge; one a truck; two a process; one for the six claims.
        assertEq(_written(), 10 + 10 + 3 + 8 + 1, "written");
        // The trucks' words are gone.
        assertEq(_left(), 10 + 10 + 8 + 1, "left");
    }
}
