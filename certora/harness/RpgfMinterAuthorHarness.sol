// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "src/rewards/RpgfMinter.sol";

/// @notice RpgfMinter as Certora reads it for `RpgfMinterAuthor.spec`: the
///         contract unchanged, plus one view that calls its own `_isDesigner`,
///         so a rule can state what the designer-of-record gate reads.
contract RpgfMinterAuthorHarness is RpgfMinter {
    constructor(
        address _florin,
        address _counter,
        address _members,
        address _processDesigns,
        uint256[] memory _amounts,
        uint256 _openingCeiling,
        uint256 _maxRelease
    ) RpgfMinter(_florin, _counter, _members, _processDesigns, _amounts, _openingCeiling, _maxRelease) {}

    function isDesigner(bytes32 design, address account) external view returns (bool) {
        return _isDesigner(design, account);
    }
}
