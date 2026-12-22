// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";

/// @title Fingerprint
/// @notice Builds an order's `checkoutHash` on the chain, for `RouteDeposits`: from the route's fixed leaves, the
/// hashes of the shipper's data, the line item the close decides and the topology leaf. It follows the SDK's
/// `computeCheckoutHash` (`sdk/src/agreement.ts`); `sdk/tests/routeDepositsParity.test.ts` holds every order of
/// `test/composability/route/Flow.t.sol` to it.
library Fingerprint {
    bytes32 internal constant TOPOLOGY = keccak256("figaro-agreement-topology");

    function topologyLeaf(bytes32[] memory follows) internal pure returns (bytes32) {
        bytes memory s = '{"follows":[';
        for (uint256 i; i < follows.length; ++i) {
            s = abi.encodePacked(s, i == 0 ? '"' : ',"', Strings.toHexString(uint256(follows[i]), 32), '"');
        }
        s = abi.encodePacked(s, "]}");
        return keccak256(bytes.concat(keccak256(abi.encodePacked(TOPOLOGY, follows.length, keccak256(s)))));
    }

    /// figaro-commerce's data for one line: the leg and its unit as the name, the units carried, the price of the close.
    function commerceData(string memory itemId, string memory name, uint256 units, uint256 price)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encodePacked(
                '{"lineItems":[{"itemId":"',
                itemId,
                '","name":"',
                name,
                '","quantity":',
                Strings.toString(units),
                ',"unitPrice":"',
                Strings.toString(price),
                '"}]}'
            )
        );
    }

    /// The sorted-pair merkle root, leaves sorted here. Overwrites `a`.
    function root(bytes32[] memory a) internal pure returns (bytes32) {
        uint256 n = a.length;
        for (uint256 i = 1; i < n; ++i) {
            bytes32 x = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > x) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = x;
        }
        while (n > 1) {
            uint256 m = 0;
            for (uint256 i; i < n; i += 2) {
                if (i + 1 < n) {
                    (bytes32 l, bytes32 r) = a[i] < a[i + 1] ? (a[i], a[i + 1]) : (a[i + 1], a[i]);
                    a[m++] = keccak256(abi.encodePacked(l, r));
                } else {
                    a[m++] = a[i];
                }
            }
            n = m;
        }
        return a[0];
    }

    function clauseLeaf(bytes32 key, bytes32 dataHash) internal pure returns (bytes32) {
        return CommitmentTypes.clauseLeaf(key, dataHash);
    }
}
