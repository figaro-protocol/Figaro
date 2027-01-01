// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./CommitmentTypes.sol";

/// @title OrderEvents — the events of an order and of its process
/// @custom:security-contact figarosecurity@gmail.com
/// @notice The one declaration of the four events `FigaroCore` emits for an order
///         sent to it and `FigaroBatchVerifier` emits for an order settled in a
///         batch. Each inherits it, so both publish an order with the same
///         events and the same fields, and a reader folds the two paths by
///         filtering on two addresses. The ids are derived under the emitting
///         contract's EIP-712 domain, the one the order was signed under. One
///         internal function emits a commit's two events for both. No state,
///         no external function.
abstract contract OrderEvents {
    /// @notice Emitted when an order is committed.
    ///         Includes salt and commitDeadline so agents can fully reconstruct
    ///         Commitment structs from events alone (no calldata parsing).
    /// @param orderHash      The order's identity.
    /// @param processId      The process it belongs to.
    /// @param buyer          The process's buyer.
    /// @param seller         The order's seller.
    /// @param token          The process's token.
    /// @param payment        The order's payment.
    /// @param runningTotal   The process's running total through this order.
    /// @param checkoutHash   The fingerprint of the signed agreement.
    /// @param salt           The commitment's salt.
    /// @param commitDeadline The time after which the commitment is refused.
    event OrderCommitted(
        bytes32 indexed orderHash,
        bytes32 indexed processId,
        address indexed buyer,
        address seller,
        address token,
        uint256 payment,
        uint256 runningTotal,
        bytes32 checkoutHash,
        uint256 salt,
        uint256 commitDeadline
    );

    /// @notice Companion event for indexed seller lookup (EVM 3-index limit).
    /// @param orderHash The order's identity.
    /// @param seller    The order's seller.
    event OrderSeller(bytes32 indexed orderHash, address indexed seller);

    /// @notice Emitted per order during resolution.
    /// @param orderHash    The order's identity.
    /// @param processId    The process it belongs to.
    /// @param sellerPayout What the seller is paid: its bond and its payment.
    /// @param buyerPayout  What the buyer is returned for the order: its bond less the payment.
    event OrderResolved(
        bytes32 indexed orderHash, bytes32 indexed processId, uint256 sellerPayout, uint256 buyerPayout
    );

    /// @notice Emitted once per process resolution.
    /// @param processId  The process.
    /// @param buyer      Its buyer, who resolved it: by its own call to `FigaroCore`, by its
    ///                   authorization in a batch.
    /// @param orderCount The number of orders resolved.
    event ProcessResolved(bytes32 indexed processId, address indexed buyer, uint256 orderCount);

    /// @dev A commit's two events, in this order: `OrderCommitted`, then `OrderSeller`.
    function _emitCommitted(bytes32 orderHash, bytes32 processId, CommitmentTypes.Commitment memory c) internal {
        emit OrderCommitted(
            orderHash,
            processId,
            c.buyer,
            c.seller,
            c.token,
            c.payment,
            c.runningTotal,
            c.checkoutHash,
            c.salt,
            c.commitDeadline
        );
        emit OrderSeller(orderHash, c.seller);
    }
}
