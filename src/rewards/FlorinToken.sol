// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @title FlorinToken
/// @custom:security-contact figarosecurity@gmail.com
/// @notice Canonical ERC-20 + EIP-2612 permit token for the Figaro protocol: the florin.
/// @notice Market stance, permanent as of deployment: neither the DAO treasury nor the
///         founder will ever sell, buy, or provide liquidity for this token on any market.
///         The first price is a stranger's to name; value arises from use.
/// @dev Minter registry: until it renounces, the deployer can register minters (any address), each with a cap; nothing is upgradeable.
/// @dev DISCLAIMER: This contract is provided as-is, without warranty of any kind, express or implied. No liability is accepted for loss, damages, or bugs. Use at your own risk.
contract FlorinToken is ERC20Permit {
    error NotDeployer();
    error DeployerMintRenounced();
    error ZeroAddress();
    error SupplyCapExceeded();
    error MinterAlreadySet();
    error MinterNotRegistered();
    error MinterCapExceeded();

    uint256 public constant MAX_SUPPLY = 1_000_000_000 ether;
    address public immutable deployer;
    bool public deployerMintRenounced;

    struct Minter {
        uint256 cap;
        uint256 minted;
    }
    mapping(address => Minter) public minters;

    /// @notice Sum of all registered minter caps. Enforced to not exceed MAX_SUPPLY.
    /// @dev Makes registration-time cap semantics real: caps sum to <= MAX_SUPPLY
    ///      by construction, so the allocation plan cannot be over-committed even
    ///      before any minting occurs.
    uint256 public totalRegisteredCap;

    /// @notice The deployer registered `minter` with `cap`.
    /// @param minter The address allowed to mint.
    /// @param cap    The most it may ever mint.
    event MinterRegistered(address indexed minter, uint256 cap);

    /// @notice Marks the deployer's renounce: from the block that emits it, no
    ///         minter can be registered and the deployer cannot mint.
    /// @dev The error of the same meaning is `DeployerMintRenounced`; an event
    ///      cannot share its name.
    event DeployerRenounced();

    constructor() ERC20("Florin", "FLORIN") ERC20Permit("Florin") {
        deployer = msg.sender;
    }

    /// @notice Register a minter, any address, and its cap. Deployer only, before renounce.
    /// @dev A minter whose cap is above zero cannot be registered again. The
    ///      guard reads the cap, so a minter registered with a cap of zero is
    ///      no minter (`mint` refuses it) and can be registered again, with a
    ///      cap. The sum of all registered caps cannot exceed MAX_SUPPLY.
    ///      Cannot register after renouncing.
    /// @param minter The address allowed to mint; never zero.
    /// @param cap    The most it may ever mint.
    function registerMinter(address minter, uint256 cap) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (deployerMintRenounced) revert DeployerMintRenounced();
        if (minter == address(0)) revert ZeroAddress();
        if (minters[minter].cap != 0) revert MinterAlreadySet();
        if (totalRegisteredCap + cap > MAX_SUPPLY) revert SupplyCapExceeded();
        minters[minter].cap = cap;
        totalRegisteredCap += cap;
        emit MinterRegistered(minter, cap);
    }

    /// @notice Mint tokens. Only callable by registered minters, up to their cap.
    /// @dev Each minter can mint up to its cap. Global MAX_SUPPLY is enforced.
    ///      No reentrancy guard: `mint` makes no external call (`_mint` writes
    ///      the balance and the supply and emits `Transfer`, and calls no one).
    /// @param to     The wallet that receives the florins.
    /// @param amount The amount minted, in florin-wei.
    function mint(address to, uint256 amount) external {
        // Block deployer from minting after renounce
        if (msg.sender == deployer && deployerMintRenounced) {
            revert DeployerMintRenounced();
        }
        Minter storage m = minters[msg.sender];
        if (m.cap == 0) revert MinterNotRegistered();
        if (m.minted + amount > m.cap) revert MinterCapExceeded();
        if (totalSupply() + amount > MAX_SUPPLY) revert SupplyCapExceeded();
        m.minted += amount;
        _mint(to, amount);
    }

    /// @notice Permanently renounce the deployer's ability to register minters.
    /// @dev This action cannot be undone. After renouncing, no new minters can be registered.
    function renounceDeployerMint() external {
        if (msg.sender != deployer) revert NotDeployer();
        deployerMintRenounced = true;
        emit DeployerRenounced();
    }
}
