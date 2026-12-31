// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {MockPermitToken} from "src/mocks/MockPermitToken.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";
import {IMockERC20} from "script/MintTokens.s.sol";
import {TestConstants} from "test/helpers/TestConstants.sol";

/// @notice The start of a `FigaroCore` test: a Core, a token, and a buyer,
///         three sellers and an outsider that each hold the token and have
///         approved the Core for it; with the root commitment the tests
///         change one field of, a later order of the process, and the signed commit.
abstract contract FigaroCoreFixture is Test {
    FigaroCore internal core;
    /// @dev The Core's domain, read from it once deployed: a signature made
    ///      after a cheatcode (`vm.prank`, `vm.expectRevert`) reads no contract,
    ///      so the cheatcode reaches the call under test.
    bytes32 internal coreDomain;
    MockPermitToken internal token;

    uint256 internal constant BUYER_KEY = TestConstants.BUYER_KEY;
    uint256 internal constant SELLER1_KEY = TestConstants.SELLER1_KEY;
    uint256 internal constant SELLER2_KEY = TestConstants.SELLER2_KEY;
    uint256 internal constant SELLER3_KEY = TestConstants.SELLER3_KEY;
    uint256 internal constant OUTSIDER_KEY = 0xBAD;

    address internal buyer;
    address internal seller1;
    address internal seller2;
    address internal seller3;
    address internal outsider;

    uint256 internal constant INITIAL_BALANCE = 100_000 ether;

    /// @dev Deploy the token and the Core, and fund every party.
    function _deployCoreAndFundParties() internal {
        buyer = vm.addr(BUYER_KEY);
        seller1 = vm.addr(SELLER1_KEY);
        seller2 = vm.addr(SELLER2_KEY);
        seller3 = vm.addr(SELLER3_KEY);
        outsider = vm.addr(OUTSIDER_KEY);

        token = new MockPermitToken();
        core = new FigaroCore();
        coreDomain = core.DOMAIN_SEPARATOR();

        address[5] memory participants = [buyer, seller1, seller2, seller3, outsider];
        for (uint256 i = 0; i < participants.length; i++) {
            _fund(address(token), participants[i]);
        }
    }

    /// @dev The addresses the token and the Core take when a suite deploys
    ///      them first: the ones the Rust mirror's parity vectors pin (the
    ///      domain separator binds the Core's address).
    address internal constant PINNED_TOKEN = 0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f;
    address internal constant PINNED_CORE = 0x2e234DAe75C793f67A35089C9d99245E1C58470b;

    /// @dev `_deployCoreAndFundParties` for a suite whose fixture is compared
    ///      across the two languages: the deploy must land at the pinned addresses.
    function _deployAtTheParityAddresses() internal {
        _deployCoreAndFundParties();
        assertEq(address(token), PINNED_TOKEN, "the token deploys at the parity address");
        assertEq(address(core), PINNED_CORE, "FigaroCore deploys at the parity address");
    }

    /// @dev A harvested fixture's last step: with the variable `harvestVar`
    ///      set, write `json` to `fixture`; without it, require that `json`
    ///      is the frozen file byte for byte. `who` names what reproduced it.
    function _harvestOrCompare(string memory fixture, string memory json, string memory harvestVar, string memory who)
        internal
    {
        if (vm.envOr(harvestVar, false)) {
            vm.writeFile(fixture, json);
            return;
        }
        assertEq(
            keccak256(bytes(json)),
            keccak256(bytes(vm.readFile(fixture))),
            string.concat(who, " reproduces the frozen fixture; re-harvest deliberately with ", harvestVar, "=true")
        );
    }

    /// @dev Mint `party` the initial balance of the mock token `token_`, and
    ///      approve the Core for all of it.
    function _fund(address token_, address party) internal {
        _fund(token_, party, INITIAL_BALANCE);
    }

    /// @dev Mint `party` `amount` of the mock token `token_`, and approve the
    ///      Core without limit. The approval goes through `SafeERC20`, so a
    ///      token whose `approve` returns nothing is funded the same way.
    function _fund(address token_, address party, uint256 amount) internal {
        IMockERC20(token_).mint(party, amount);
        vm.prank(party);
        SafeERC20.forceApprove(IERC20(token_), address(core), type(uint256).max);
    }

    /// @dev The token balance of each of `wallets`, in their sequence.
    function _balancesOf(address[] memory wallets) internal view returns (uint256[] memory balances) {
        balances = new uint256[](wallets.length);
        for (uint256 i = 0; i < wallets.length; i++) {
            balances[i] = token.balanceOf(wallets[i]);
        }
    }

    /// @dev The agreement root a test's first order names.
    function _rootCheckoutHash() internal pure virtual returns (bytes32) {
        return keccak256("root-agreement");
    }

    /// @dev The first order of a process: the buyer's, with `seller1`.
    function _rootCommitment(uint256 payment, uint256 salt) internal view returns (CommitmentTypes.Commitment memory) {
        return SigningTestHelper.rootOrder(buyer, seller1, address(token), payment, _rootCheckoutHash(), salt);
    }

    /// @dev Commit `c` signed by the buyer and by the seller holding `sellerKey`.
    function _commitSigned(CommitmentTypes.Commitment memory c, uint256 sellerKey)
        internal
        returns (bytes32 processId, bytes32 orderHash)
    {
        return core.commit(
            c,
            SigningTestHelper.signCommitment(coreDomain, c, BUYER_KEY),
            SigningTestHelper.signCommitment(coreDomain, c, sellerKey)
        );
    }

    function _commitRoot(uint256 payment, uint256 salt)
        internal
        returns (bytes32 processId, bytes32 orderHash, CommitmentTypes.Commitment memory c)
    {
        c = _rootCommitment(payment, salt);
        (processId, orderHash) = _commitSigned(c, SELLER1_KEY);
    }

    /// @dev A later order of `processId`: the buyer's, with `seller`, signed
    ///      for the running total `runningTotal`.
    function _subCommitment(bytes32 processId, address seller, uint256 payment, uint256 runningTotal, uint256 salt)
        internal
        view
        returns (CommitmentTypes.Commitment memory)
    {
        return CommitmentTypes.Commitment({
            processId: processId,
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: runningTotal,
            checkoutHash: keccak256(abi.encodePacked("sub-agreement-", salt)),
            salt: salt,
            commitDeadline: block.timestamp + 1 hours
        });
    }

    function _commitSub(
        bytes32 processId,
        address seller,
        uint256 payment,
        uint256 runningTotal,
        uint256 sellerKey,
        uint256 salt
    ) internal returns (bytes32 orderHash, CommitmentTypes.Commitment memory c) {
        c = _subCommitment(processId, seller, payment, runningTotal, salt);
        (, orderHash) = _commitSigned(c, sellerKey);
    }

    /// @dev The buyer resolves the process that holds `c` alone.
    function _resolve(bytes32 processId, CommitmentTypes.Commitment memory c) internal {
        CommitmentTypes.Commitment[] memory list = SigningTestHelper.listOf(c);
        vm.prank(buyer);
        core.resolveProcess(processId, list);
    }
}
