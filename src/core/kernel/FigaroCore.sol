// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./CommitmentTypes.sol";

/// @title FigaroCore — Self-enforcing agreements between strangers
/// @custom:security-contact figarosecurity@gmail.com
/// @notice The Core's bonding and resolution contract. Two state-changing external functions: commit()
///         and resolveProcess(); DOMAIN_SEPARATOR(), the two mappings' getters and eip712Domain()
///         (inherited from OpenZeppelin's EIP712) are external views. No owner, no fee, no escape hatches.
/// @dev DISCLAIMER: This contract is provided as-is, without warranty of any kind, express or implied. No liability is accepted for loss, damages, or bugs. Use at your own risk.
///
///         Invariants enforced on-chain:
///         - Asymmetric bonding (buyer: 2× payment, seller: 2× runningTotal)
///         - Monotonic running-total accumulator per process
///         - Buyer identity (root buyer address in every sub-order, verified via signature)
///         - Buyer dominance (only root buyer can resolve — msg.sender enforced)
///         - Single-token invariant per process
///         - Atomic resolution with direct transfer (no internal ledger)
///         - Fee-on-transfer token rejection (_pullExact balance check)
contract FigaroCore is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using CommitmentTypes for CommitmentTypes.Commitment;

    // ── Events ─────────────────────────────────────────────────────

    /// @notice Emitted when a commitment is bonded on-chain.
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
    /// @param buyer      Its buyer, who resolved it.
    /// @param orderCount The number of orders resolved.
    event ProcessResolved(bytes32 indexed processId, address indexed buyer, uint256 orderCount);

    // ── Errors ────────────────────────────────────────────────────

    error DeadlineExpired();
    error InvalidBuyerSignature();
    error InvalidSellerSignature();
    error ZeroPayment();
    error ProcessAlreadyExists();
    error UnknownProcess();
    error RunningTotalMismatch(uint256 expected, uint256 actual);
    error NotProcessBuyer();
    error TokenMismatch();
    error OrderNotCommitted(bytes32 orderHash);
    error NoActiveOrders();
    error IncompleteOrderList(uint256 required, uint256 provided);
    error DuplicateCommitment();
    error FeeOnTransferDetected();
    error InvalidRootRunningTotal();
    error ProcessAlreadyResolved();

    // ── Process state (the minimal accumulator) ───────────────────

    struct ProcessState {
        address rootBuyer;
        IERC20 token;
        uint256 runningTotal;
        uint256 activeOrderCount;
    }

    mapping(bytes32 => ProcessState) public processes;

    // ── Order nullifier (0 = unknown, 1 = committed, 2 = resolved) ─

    mapping(bytes32 => uint8) public orderStatus;

    // ── Constructor ───────────────────────────────────────────────

    // EIP-712 version "3" reflects the third major iteration of the
    // commitment schema (V1/V2 used different struct layouts in archived
    // prototypes, V3 introduced the unified Commitment struct shipped here).
    // This is not a deployment sequence number — it is the schema version
    // baked into every EIP-712 signature and must never change post-deploy.
    constructor() EIP712("FigaroCore", "3") {}

    // ── Public views ──────────────────────────────────────────────

    /// @notice EIP-712 domain separator for this deployment.
    /// @dev Exposes the value OZ EIP712 already computes internally so that
    ///      dependent contracts (e.g. AttestationCoordinator) bind to a
    ///      single source of truth instead of reconstructing it by hand.
    /// @return The domain separator: name "FigaroCore", version "3", this chain and this address.
    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ── Internal ──────────────────────────────────────────────────

    /// @dev Pull exactly `amount` from `from`. Reverts unless the Core's
    ///      balance grows by exactly `amount`. A fee-on-transfer token is refused
    ///      at commit, and so is a share-based rebasing token whose transfer rounds
    ///      down (a stETH transfer can deliver a unit or two less). A rebase after the
    ///      commit happens outside this transfer and is not seen. A
    ///      downward rebase leaves the Core's pooled balance in that token
    ///      short, and the resolve that runs it dry reverts on the transfer
    ///      out; an upward rebase strands the surplus, since nothing sweeps it.
    ///      The token is the parties' choice; a non-rebasing wrapper keeps the bond.
    function _pullExact(IERC20 token, address from, uint256 amount) internal {
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(from, address(this), amount);
        if (token.balanceOf(address(this)) - before != amount) {
            revert FeeOnTransferDetected();
        }
    }

    // ── Unified commitment ────────────────────────────────────────

    /// @notice Commit a bonded order. Root orders create a new process;
    ///         sub-orders extend an existing one.
    ///
    /// @param c The dual-signed commitment struct.
    /// @param buyerSig EIP-712 signature from the buyer.
    /// @param sellerSig EIP-712 signature from the seller.
    /// @return processId The process this order belongs to.
    /// @return orderHash The content-addressed order identifier.
    function commit(CommitmentTypes.Commitment calldata c, bytes calldata buyerSig, bytes calldata sellerSig)
        external
        nonReentrant
        returns (bytes32 processId, bytes32 orderHash)
    {
        if (c.commitDeadline < block.timestamp) revert DeadlineExpired();
        if (c.payment == 0) revert ZeroPayment();

        bytes32 structHash;
        {
            structHash = c.hashStruct();
            bytes32 digest = _hashTypedDataV4(structHash);

            if (ECDSA.recover(digest, buyerSig) != c.buyer) {
                revert InvalidBuyerSignature();
            }
            if (ECDSA.recover(digest, sellerSig) != c.seller) {
                revert InvalidSellerSignature();
            }

            // Root: processId IS the EIP-712 digest (already includes
            // chainId + verifyingContract via domain separator).
            processId = (c.processId == bytes32(0)) ? digest : c.processId;
        }

        if (c.processId == bytes32(0)) {
            // ── Root order: create new process ────────────────────
            if (processes[processId].rootBuyer != address(0)) {
                revert ProcessAlreadyExists();
            }
            if (c.runningTotal != c.payment) {
                revert InvalidRootRunningTotal();
            }

            processes[processId] = ProcessState({
                rootBuyer: c.buyer, token: IERC20(c.token), runningTotal: c.payment, activeOrderCount: 1
            });
        } else {
            // ── Sub-order: extend existing process ────────────────
            ProcessState storage ps = processes[processId];
            if (ps.rootBuyer == address(0)) revert UnknownProcess();
            if (ps.activeOrderCount == 0) revert ProcessAlreadyResolved();
            if (c.buyer != ps.rootBuyer) revert NotProcessBuyer();
            if (c.token != address(ps.token)) revert TokenMismatch();

            uint256 actualRunningTotal = ps.runningTotal + c.payment;
            if (c.runningTotal != actualRunningTotal) {
                revert RunningTotalMismatch(c.runningTotal, actualRunningTotal);
            }

            ps.runningTotal = actualRunningTotal;
            ps.activeOrderCount += 1;
        }

        orderHash = keccak256(abi.encodePacked(processId, structHash));

        if (orderStatus[orderHash] != 0) revert DuplicateCommitment();
        orderStatus[orderHash] = 1;

        _pullExact(IERC20(c.token), c.buyer, c.payment * 2);
        _pullExact(IERC20(c.token), c.seller, c.runningTotal * 2);

        _emitCommitted(orderHash, processId, c);
        emit OrderSeller(orderHash, c.seller);
    }

    /**
     * @dev Separated to avoid stack-too-deep in commit().
     */
    function _emitCommitted(bytes32 orderHash, bytes32 processId, CommitmentTypes.Commitment calldata c) private {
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
    }

    // ── Resolution (buyer dominance + atomic) ─────────────────────

    /// @notice Resolve all orders in a process atomically.
    ///
    ///         The buyer is a recovered ECDSA signer: whoever holds its key resolves,
    ///         as does code its wallet installed while it held the key (DESIGN_DECISIONS
    ///         § 4). A key lost with no such code leaves the bonds unresolvable: no other path.
    ///
    ///         GAS CEILING: a resolve iterates every order of the process in one
    ///         transaction, so the maximum number of orders per process is set by
    ///         the network: the smaller of its cap on one transaction's gas and its
    ///         block gas limit, which clients read live and take as the cap, never a
    ///         fixed order count. The ceiling is a property of the resolveProcess path;
    ///         it cannot be enforced on-chain at process design registration, because
    ///         a process design's document lives off-chain (the list of keys only
    ///         stores its hash + URI). Publish-side clients refuse to anchor a
    ///         process design that would exceed the network's ceiling; buyer-side
    ///         clients verify the process design document's order count before
    ///         committing. No code links one process to another: the ceiling
    ///         bounds each process, and it is the network's, read by clients.
    ///
    /// @param processId The process to resolve.
    /// @param commitments The full set of active order commitments.
    function resolveProcess(bytes32 processId, CommitmentTypes.Commitment[] calldata commitments)
        external
        nonReentrant
    {
        ProcessState storage ps = processes[processId];
        if (ps.rootBuyer == address(0)) revert UnknownProcess();
        if (msg.sender != ps.rootBuyer) revert NotProcessBuyer();
        if (ps.activeOrderCount == 0) revert NoActiveOrders();
        if (commitments.length != ps.activeOrderCount) {
            revert IncompleteOrderList(ps.activeOrderCount, commitments.length);
        }

        IERC20 token = ps.token;
        address buyer = ps.rootBuyer;

        for (uint256 i = 0; i < commitments.length; i++) {
            CommitmentTypes.Commitment calldata c = commitments[i];

            bytes32 structHash = c.hashStruct();
            bytes32 orderHash = keccak256(abi.encodePacked(processId, structHash));

            if (orderStatus[orderHash] != 1) {
                revert OrderNotCommitted(orderHash);
            }

            // Overflow guard for the payout below; unreachable while the token keeps the Core's balance, which holds at least 4x this value
            if (c.runningTotal > type(uint256).max / 3) {
                revert("RunningTotalOverflow");
            }
            uint256 sellerPayout = c.runningTotal * 2 + c.payment;
            uint256 buyerPayout = c.payment;

            token.safeTransfer(c.seller, sellerPayout);
            token.safeTransfer(buyer, buyerPayout);

            orderStatus[orderHash] = 2;

            emit OrderResolved(orderHash, processId, sellerPayout, buyerPayout);
        }

        ps.activeOrderCount = 0;

        emit ProcessResolved(processId, msg.sender, commitments.length);
    }
}
