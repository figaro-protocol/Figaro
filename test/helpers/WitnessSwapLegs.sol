// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {WitnessSwapAndCommitCoordinator} from "src/composability/WitnessSwapAndCommitCoordinator.sol";
import {SigningTestHelper, IDomainSeparator} from "test/helpers/SigningTestHelper.sol";

/// @notice What every suite of `WitnessSwapAndCommitCoordinator` builds: a
///         Core and the coordinator over it, a buyer and a seller, the first
///         order between them, and a swap-funding leg whose Permit2 witness
///         signature a party made. A suite names the Permit2 its coordinator
///         pulls through (`_permit2`): the mock's, or the canonical
///         deployment's on a fork.
abstract contract WitnessSwapLegs is Test {
    FigaroCore internal core;
    WitnessSwapAndCommitCoordinator internal coord;

    address internal buyer;
    address internal seller;
    /// @dev Any caller: the coordinator executes what the parties signed.
    address internal relayer = address(0xBEEF);

    /// @dev The Permit2 the suite's coordinator pulls through.
    function _permit2() internal view virtual returns (address);

    /// @dev The first order of a process between the suite's buyer and
    ///      seller, in `token`.
    function _rootCommitment(address token, uint256 payment, bytes32 checkoutHash, uint256 salt)
        internal
        view
        returns (CommitmentTypes.Commitment memory)
    {
        return CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: token,
            payment: payment,
            runningTotal: payment,
            checkoutHash: checkoutHash,
            salt: salt,
            commitDeadline: block.timestamp + 1 hours
        });
    }

    /// @dev The Permit2 witness digest a party signs for the leg funding
    ///      `role`'s bond of the commitment whose struct hash is
    ///      `commitmentHash`, under the live domain of the suite's Permit2
    ///      (spender: the coordinator).
    function _permitDigest(
        bytes32 commitmentHash,
        uint8 role,
        address inputToken,
        uint256 maxInput,
        uint256 nonce,
        uint256 deadline,
        bytes memory swapData
    ) internal view returns (bytes32) {
        bytes32 witness = coord.swapWitness(inputToken, maxInput, swapData, commitmentHash, role);
        return SigningTestHelper.permitWitnessDigest(
            IDomainSeparator(_permit2()).DOMAIN_SEPARATOR(),
            address(coord),
            witness,
            inputToken,
            maxInput,
            nonce,
            deadline
        );
    }

    /// @dev A swap-funding leg for `role`'s bond: `swapData` is what the leg
    ///      carries, `signedSwapData` what `partyKey`'s witness signature
    ///      covers, for at most `maxInput` of `inputToken`. The two differ
    ///      only where a test substitutes the route.
    function _signedLeg(
        bytes32 commitmentHash,
        uint8 role,
        address inputToken,
        uint256 maxInput,
        uint256 nonce,
        bytes memory swapData,
        bytes memory signedSwapData,
        uint256 partyKey
    ) internal view returns (WitnessSwapAndCommitCoordinator.SwapFunding memory f) {
        f.enabled = true;
        f.inputToken = inputToken;
        f.maxInput = maxInput;
        f.permitNonce = nonce;
        f.permitDeadline = block.timestamp + 1 hours;
        f.permitSignature = SigningTestHelper.sign(
            partyKey, _permitDigest(commitmentHash, role, inputToken, maxInput, nonce, f.permitDeadline, signedSwapData)
        );
        f.swapData = swapData;
    }

    /// @dev A leg that swaps nothing: all zero, `enabled` false.
    function _disabled() internal pure returns (WitnessSwapAndCommitCoordinator.SwapFunding memory f) {}
}
