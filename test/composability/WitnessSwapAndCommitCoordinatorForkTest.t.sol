// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/composability/WitnessSwapAndCommitCoordinator.sol";
import "src/mocks/MockERC20.sol";
import "src/mocks/MockSwapVenue.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";
import {WitnessSwapLegs} from "test/helpers/WitnessSwapLegs.sol";

/// @notice The fixtures both fork suites share. Forks a few blocks behind the
///         head: an RPC endpoint is often several nodes behind one URL, and
///         the node that answers the fork's block read may not yet hold the
///         block another node named as the newest: `setUp` then failed with
///         "block not found". The head is read once with `eth_blockNumber`,
///         and the fork is made at that number less `FORK_MARGIN`, a block
///         every node behind the URL already holds.
///
///         A fork suite never skips: with its RPC variable unset, `setUp`
///         reverts naming the variable, and every test of the suite fails. A
///         run that cannot supply the variable does not select this file.
abstract contract WitnessForkBase is WitnessSwapLegs {
    using CommitmentTypes for CommitmentTypes.Commitment;

    /// @dev About a minute and a half of blocks on Ethereum and on Sepolia.
    uint256 internal constant FORK_MARGIN = 8;

    /// @dev Canonical Permit2, same address on every chain it is deployed to.
    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;

    /// @dev REAL Permit2: the witness digest is built with its live
    ///      DOMAIN_SEPARATOR, the reconstruction under proof.
    function _permit2() internal pure override returns (address) {
        return PERMIT2;
    }

    /// @dev Forks the chain the RPC URL in `envVar` serves, or reverts naming
    ///      the variable.
    function _forkFrom(string memory envVar) internal {
        string memory rpc = vm.envOr(envVar, string(""));
        require(
            bytes(rpc).length != 0,
            string.concat(envVar, " is not set: this fork suite needs an RPC URL and never skips")
        );
        // The answer is the quantity's bytes, big-endian.
        bytes memory head = vm.rpc(rpc, "eth_blockNumber", "[]");
        uint256 number;
        for (uint256 i = 0; i < head.length; i++) {
            number = (number << 8) | uint8(head[i]);
        }
        vm.createSelectFork(rpc, number - FORK_MARGIN);
    }

    /// @dev A commitment signed under the domain the deployed Core reports.
    function _sign(CommitmentTypes.Commitment memory c, uint256 key) internal view returns (bytes memory) {
        return SigningTestHelper.signCommitment(address(core), c, key);
    }
}

/// @title WitnessSwapAndCommitCoordinatorForkTest — the witness digest against REAL Permit2
/// @notice Mainnet-fork round-trip. Every other layer verifies the witness
///         convention against `MockWitnessPermit2` — our own reconstruction of
///         Permit2's digest rules. This suite is the parity proof: the same
///         `swapWitness` + `WITNESS_TYPE_STRING` convention, signed by the
///         party, must be ACCEPTED by the canonical Permit2 deployment
///         (0x…78BA3) pulling real token balances, and a substituted route must
///         be REJECTED by real Permit2's own signature check — not by our mock.
/// @dev Needs `MAINNET_RPC_URL`; without it every test FAILS, naming the
///      variable (never skipped, never silently passed). Run:
///      MAINNET_RPC_URL=<url> forge test --match-contract
///      WitnessSwapAndCommitCoordinatorForkTest. The router stays a mock — the
///      swap venue is an off-protocol auxiliary; the surface under proof is the
///      Permit2 witness digest, nothing else.
contract WitnessSwapAndCommitCoordinatorForkTest is WitnessForkBase {
    using CommitmentTypes for CommitmentTypes.Commitment;

    MockSwapVenue internal router;

    MockERC20 internal bond;
    MockERC20 internal buyerInput;

    // Fork-suite-local keys; unordered Permit2 nonces below dodge any prior
    // on-chain use of these derivable addresses.
    uint256 internal constant BUYER_KEY = 0xF1A20B0B;
    uint256 internal constant SELLER_KEY = 0xF1A25E11;
    uint256 internal constant NONCE = uint256(keccak256("figaro-witness-fork-nonce"));
    uint256 internal constant P = 1000 ether;

    function setUp() public {
        _forkFrom("MAINNET_RPC_URL");

        buyer = vm.addr(BUYER_KEY);
        seller = vm.addr(SELLER_KEY);

        core = new FigaroCore();
        router = new MockSwapVenue();
        coord = new WitnessSwapAndCommitCoordinator(address(core), PERMIT2, address(router));

        bond = new MockERC20("Bond", "USDC");
        buyerInput = new MockERC20("BuyerIn", "DAI");
        bond.mint(address(router), 1_000_000 ether);

        // Standing approvals: bond token to FigaroCore; input token to REAL Permit2.
        vm.prank(buyer);
        bond.approve(address(core), type(uint256).max);
        vm.prank(seller);
        bond.approve(address(core), type(uint256).max);
        buyerInput.mint(buyer, 2 * P);
        vm.prank(buyer);
        buyerInput.approve(PERMIT2, type(uint256).max);
        bond.mint(seller, 2 * P); // seller self-funds its bond leg

        vm.label(PERMIT2, "Permit2(canonical)");
    }

    function _rootCommitment() internal view returns (CommitmentTypes.Commitment memory) {
        return _rootCommitment(address(bond), P, keccak256("witness-fork-root"), 1);
    }

    function _swapData(uint256 amountIn) internal view returns (bytes memory) {
        return abi.encodeCall(MockSwapVenue.swap, (address(buyerInput), address(bond), amountIn, address(coord)));
    }

    function _leg(bytes memory swapData, bytes memory signedRouteData)
        internal
        view
        returns (WitnessSwapAndCommitCoordinator.SwapFunding memory)
    {
        return _signedLeg(
            _rootCommitment().hashStruct(), 0, address(buyerInput), 2 * P, NONCE, swapData, signedRouteData, BUYER_KEY
        );
    }

    // ── The parity proofs ──────────────────────────────────────────

    /// @notice Round-trip: a witness signature built by our convention is
    ///         accepted by canonical Permit2, the input token moves, the swap
    ///         funds the buyer, FigaroCore pulls both bonds, the commit lands.
    function test_Fork_RoundTrip_RealPermit2AcceptsWitness() public {
        CommitmentTypes.Commitment memory c = _rootCommitment();
        bytes memory route = _swapData(2 * P);

        vm.prank(relayer);
        coord.swapAndCommit(c, _sign(c, BUYER_KEY), _sign(c, SELLER_KEY), _leg(route, route), _disabled());

        assertEq(bond.balanceOf(address(core)), 4 * P, "escrow holds both bonds");
        assertEq(buyerInput.balanceOf(buyer), 0, "real Permit2 pulled the buyer's input");
        assertEq(bond.balanceOf(address(coord)), 0, "coordinator retains no bond token");
        assertEq(buyerInput.balanceOf(address(coord)), 0, "coordinator retains no input token");
    }

    /// @notice The front-run proof against the REAL verifier: a route the party
    ///         did not sign is rejected by canonical Permit2's own signature
    ///         check before any token moves.
    function test_Fork_RealPermit2RejectsSubstitutedRoute() public {
        CommitmentTypes.Commitment memory c = _rootCommitment();
        bytes memory signedRoute = _swapData(2 * P);
        bytes memory substitutedRoute = _swapData(P); // relayer's cheaper route

        // Build everything BEFORE arming expectRevert — leg construction makes a
        // `swapWitness` staticcall that would otherwise consume the expectation.
        WitnessSwapAndCommitCoordinator.SwapFunding memory leg = _leg(substitutedRoute, signedRoute);
        bytes memory bSig = _sign(c, BUYER_KEY);
        bytes memory sSig = _sign(c, SELLER_KEY);

        uint256 inputBefore = buyerInput.balanceOf(buyer);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSignature("InvalidSigner()"));
        coord.swapAndCommit(c, bSig, sSig, leg, _disabled());
        assertEq(buyerInput.balanceOf(buyer), inputBefore, "no token moved on a substituted route");
    }

    /// @dev The seller's side: the buyer holds its own bond, the seller holds
    ///      the input token and has approved canonical Permit2 for it, and the
    ///      seller signs a leg over the whole route for `signedRole`.
    function _sellerSwapsAndSignsFor(uint8 signedRole)
        internal
        returns (WitnessSwapAndCommitCoordinator.SwapFunding memory)
    {
        bond.mint(buyer, 2 * P);
        buyerInput.mint(seller, 2 * P);
        vm.prank(seller);
        buyerInput.approve(PERMIT2, type(uint256).max);
        bytes memory route = _swapData(2 * P);
        return _signedLeg(
            _rootCommitment().hashStruct(), signedRole, address(buyerInput), 2 * P, NONCE, route, route, SELLER_KEY
        );
    }

    /// @notice The seller's side of the round-trip: canonical Permit2 accepts
    ///         the seller's witness signature for its own role, pulls the
    ///         seller's input, and the swap funds the seller's bond while the
    ///         buyer funds its own.
    function test_Fork_RoundTrip_RealPermit2AcceptsTheSellersWitness() public {
        CommitmentTypes.Commitment memory c = _rootCommitment();
        WitnessSwapAndCommitCoordinator.SwapFunding memory sellerLeg = _sellerSwapsAndSignsFor(1);

        vm.prank(relayer);
        coord.swapAndCommit(c, _sign(c, BUYER_KEY), _sign(c, SELLER_KEY), _disabled(), sellerLeg);

        assertEq(bond.balanceOf(address(core)), 4 * P, "escrow holds both bonds");
        assertEq(buyerInput.balanceOf(seller), 0, "real Permit2 pulled the seller's input");
        assertEq(bond.balanceOf(seller), 2 * P, "the swap paid the seller's bond; what it held before is untouched");
        assertEq(buyerInput.balanceOf(buyer), 2 * P, "the buyer's input never moved");
        assertEq(bond.balanceOf(address(coord)), 0, "coordinator retains no bond token");
        assertEq(buyerInput.balanceOf(address(coord)), 0, "coordinator retains no input token");
    }

    /// @notice The role is part of what the seller signs: a leg the seller
    ///         signed for the buyer's role, presented as its own, is refused by
    ///         canonical Permit2 before any token moves.
    function test_Fork_RealPermit2RejectsTheSellersLegSignedForAnotherRole() public {
        CommitmentTypes.Commitment memory c = _rootCommitment();
        WitnessSwapAndCommitCoordinator.SwapFunding memory wrongRoleLeg = _sellerSwapsAndSignsFor(0);
        bytes memory bSig = _sign(c, BUYER_KEY);
        bytes memory sSig = _sign(c, SELLER_KEY);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSignature("InvalidSigner()"));
        coord.swapAndCommit(c, bSig, sSig, _disabled(), wrongRoleLeg);
        assertEq(buyerInput.balanceOf(seller), 2 * P, "no token of the seller moved");
    }
}

/// @notice The one SwapRouter02 surface this suite composes: the exact-output
///         swap the venue seam encodes (`SWAP_ROUTER_02_ABI` in the SDK), which
///         pulls its input from msg.sender by ERC-20 allowance.
interface ISwapRouter02 {
    struct ExactOutputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountOut;
        uint256 amountInMaximum;
        uint160 sqrtPriceLimitX96;
    }

    function exactOutputSingle(ExactOutputSingleParams calldata params) external payable returns (uint256 amountIn);
}

/// @title WitnessSwapAndCommitCoordinatorSepoliaVenueForkTest — the REAL venue
/// @notice Sepolia-fork complement of the suite above: there the venue stays a
///         mock and REAL Permit2 is under proof; here the coordinator drives the
///         DEPLOYED Sepolia SwapRouter02 (deployments/11155111.json `swapRouter`)
///         with `exactOutputSingle` calldata built the documented way — exact
///         output = the bond, recipient = the coordinator, input pulled from the
///         coordinator by the ERC-20 allowance `_fund` forceApproves. Proves the
///         allowance-pull composition end to end against the real venue and the
///         real WETH/USDC 0.05% pool (liquidity verified before this test was
///         written).
/// @dev Needs `SEPOLIA_RPC_URL`; without it every test FAILS, naming the
///      variable (never skipped, never silently passed). Run:
///      SEPOLIA_RPC_URL=<url> forge test --match-contract
///      WitnessSwapAndCommitCoordinatorSepoliaVenueForkTest.
contract WitnessSwapAndCommitCoordinatorSepoliaVenueForkTest is WitnessForkBase {
    using CommitmentTypes for CommitmentTypes.Commitment;

    /// @dev The deployed Sepolia SwapRouter02 the protocol composes
    ///      (deployments/11155111.json, key `swapRouter`).
    address internal constant SWAP_ROUTER_02 = 0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E;
    /// @dev Sepolia WETH9 (the router's own WETH9()) — the buyer's input token.
    IERC20 internal constant WETH = IERC20(0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14);
    /// @dev Sepolia USDC — the process bond token (real pool: WETH/USDC 500).
    IERC20 internal constant USDC = IERC20(0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238);
    uint24 internal constant POOL_FEE = 500;

    uint256 internal constant BUYER_KEY = 0xF1A20B0C;
    uint256 internal constant SELLER_KEY = 0xF1A25E12;
    uint256 internal constant NONCE = uint256(keccak256("figaro-sepolia-venue-fork-nonce"));

    /// @dev Payment: 1 USDC (6 decimals) — small against the pool's liquidity.
    uint256 internal constant P = 1e6;
    /// @dev The witness-signed input ceiling: 0.01 WETH, generous headroom over
    ///      the live quote (~9.2e13 wei for 2 USDC out when this was written).
    uint256 internal constant MAX_INPUT = 1e16;

    function setUp() public {
        _forkFrom("SEPOLIA_RPC_URL");

        buyer = vm.addr(BUYER_KEY);
        seller = vm.addr(SELLER_KEY);

        core = new FigaroCore();
        coord = new WitnessSwapAndCommitCoordinator(address(core), PERMIT2, SWAP_ROUTER_02);

        // Both parties start holding only WETH (deal writes the balance entry).
        deal(address(WETH), buyer, 1 ether);
        deal(address(WETH), seller, 1 ether);

        // Buyer: bond token to FigaroCore, input token to REAL Permit2.
        vm.startPrank(buyer);
        USDC.approve(address(core), type(uint256).max);
        WETH.approve(PERMIT2, type(uint256).max);
        vm.stopPrank();

        // Seller self-funds its bond: acquire real USDC through the real venue
        // directly (the same allowance-pull the coordinator relies on), then
        // approve FigaroCore.
        vm.startPrank(seller);
        WETH.approve(SWAP_ROUTER_02, type(uint256).max);
        ISwapRouter02(SWAP_ROUTER_02)
            .exactOutputSingle(
                ISwapRouter02.ExactOutputSingleParams({
                    tokenIn: address(WETH),
                    tokenOut: address(USDC),
                    fee: POOL_FEE,
                    recipient: seller,
                    amountOut: 2 * P,
                    amountInMaximum: MAX_INPUT,
                    sqrtPriceLimitX96: 0
                })
            );
        USDC.approve(address(core), type(uint256).max);
        vm.stopPrank();

        vm.label(PERMIT2, "Permit2(canonical)");
        vm.label(SWAP_ROUTER_02, "SwapRouter02(Sepolia)");
    }

    function _rootCommitment() internal view returns (CommitmentTypes.Commitment memory) {
        return _rootCommitment(address(USDC), P, keccak256("sepolia-venue-fork-root"), 1);
    }

    /// @dev The buyer leg's `swapData`, built the DOCUMENTED way (sdk/README.md
    ///      § "Bonding in a token you do not hold" / the SDK's
    ///      SWAP_ROUTER_02_ABI): exact output = the buyer bond (2·payment),
    ///      recipient = the coordinator, amountInMaximum = the witness cap.
    function _swapData() internal view returns (bytes memory) {
        return abi.encodeCall(
            ISwapRouter02.exactOutputSingle,
            (ISwapRouter02.ExactOutputSingleParams({
                    tokenIn: address(WETH),
                    tokenOut: address(USDC),
                    fee: POOL_FEE,
                    recipient: address(coord),
                    amountOut: 2 * P,
                    amountInMaximum: MAX_INPUT,
                    sqrtPriceLimitX96: 0
                }))
        );
    }

    /// @notice Round-trip against the REAL venue: Permit2 pulls the buyer's
    ///         WETH, the deployed SwapRouter02 pulls it onward by the
    ///         coordinator's allowance and delivers exactly the bond in USDC,
    ///         FigaroCore pulls both bonds, the commit lands, and every
    ///         residual comes back to the buyer.
    function test_Fork_RealSepoliaSwapRouter02FundsTheBond() public {
        CommitmentTypes.Commitment memory c = _rootCommitment();
        bytes memory route = _swapData();
        WitnessSwapAndCommitCoordinator.SwapFunding memory leg =
            _signedLeg(c.hashStruct(), 0, address(WETH), MAX_INPUT, NONCE, route, route, BUYER_KEY);

        vm.prank(relayer);
        coord.swapAndCommit(c, _sign(c, BUYER_KEY), _sign(c, SELLER_KEY), leg, _disabled());

        assertEq(USDC.balanceOf(address(core)), 4 * P, "escrow holds both bonds");
        assertEq(USDC.balanceOf(buyer), 0, "swap delivered exactly the bond; FigaroCore pulled it all");
        assertEq(USDC.balanceOf(address(coord)), 0, "coordinator retains no bond token");
        assertEq(WETH.balanceOf(address(coord)), 0, "coordinator retains no input token");
        assertGt(WETH.balanceOf(buyer), 1 ether - MAX_INPUT, "the unswapped input residual was refunded to the buyer");
    }

    /// @notice Both sides against the REAL venue: Permit2 pulls each party's
    ///         WETH on its own witness signature, the deployed SwapRouter02
    ///         delivers each bond in USDC, FigaroCore pulls both, and each
    ///         party's unswapped input comes back to it.
    function test_Fork_RealSepoliaSwapRouter02FundsTheSellersBondToo() public {
        vm.prank(seller);
        WETH.approve(PERMIT2, type(uint256).max);
        uint256 sellerUsdcBefore = USDC.balanceOf(seller);
        uint256 sellerWethBefore = WETH.balanceOf(seller);

        CommitmentTypes.Commitment memory c = _rootCommitment();
        bytes memory route = _swapData();
        WitnessSwapAndCommitCoordinator.SwapFunding memory buyerLeg =
            _signedLeg(c.hashStruct(), 0, address(WETH), MAX_INPUT, NONCE, route, route, BUYER_KEY);
        WitnessSwapAndCommitCoordinator.SwapFunding memory sellerLeg =
            _signedLeg(c.hashStruct(), 1, address(WETH), MAX_INPUT, NONCE, route, route, SELLER_KEY);

        vm.prank(relayer);
        coord.swapAndCommit(c, _sign(c, BUYER_KEY), _sign(c, SELLER_KEY), buyerLeg, sellerLeg);

        assertEq(USDC.balanceOf(address(core)), 4 * P, "escrow holds both bonds");
        assertEq(USDC.balanceOf(buyer), 0, "the buyer's swap delivered exactly its bond");
        assertEq(
            USDC.balanceOf(seller),
            sellerUsdcBefore,
            "the seller's swap paid its bond; what it held before is untouched"
        );
        assertEq(USDC.balanceOf(address(coord)), 0, "coordinator retains no bond token");
        assertEq(WETH.balanceOf(address(coord)), 0, "coordinator retains no input token");
        assertLt(WETH.balanceOf(seller), sellerWethBefore, "the seller's input paid for its swap");
        assertGt(
            WETH.balanceOf(seller),
            sellerWethBefore - MAX_INPUT,
            "the unswapped input residual was refunded to the seller"
        );
    }
}
