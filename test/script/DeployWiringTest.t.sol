// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {Deploy} from "script/Deploy.s.sol";
import {DeployMainnet} from "script/DeployMainnet.s.sol";
import {DeploySepolia} from "script/DeploySepolia.s.sol";
import {DeploySepoliaPair} from "script/DeploySepoliaPair.s.sol";
import {DeploySwapCoordinator} from "script/DeploySwapCoordinator.s.sol";
import {MintTokensScript} from "script/MintTokens.s.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {AttestationCoordinator} from "src/core/attestation/AttestationCoordinator.sol";
import {WitnessSwapAndCommitCoordinator} from "src/composability/WitnessSwapAndCommitCoordinator.sol";
import {FigaroBatchVerifier} from "src/core/verifier/FigaroBatchVerifier.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import {FlorinToken} from "src/rewards/FlorinToken.sol";
import {MockERC20} from "src/mocks/MockERC20.sol";
import {MockWitnessPermit2} from "src/mocks/MockWitnessPermit2.sol";
import {MockSP1Verifier} from "src/mocks/MockSP1Verifier.sol";
import {MockTreasuryMultisig} from "src/mocks/MockTreasuryMultisig.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {PROCESS_DESIGN_KIND} from "src/rewards/ProcessDesignKind.sol";
import {AgreementTestHelper} from "test/helpers/AgreementTestHelper.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @dev The addresses one deploy script produced. Each harness below fills it
///      from its script's state; the test reads every parameter back from it.
struct Stack {
    address core;
    address attestation;
    address swapCoordinator;
    address permit2;
    address router;
    address keys;
    address members;
    address usageCounter;
    address batchVerifier;
    address florin;
    address rpgfMinter;
}

/// @dev Exposes what the devnet script deploys. Its state is internal by
///      design (the script keeps long-lived addresses off the stack); the
///      harness adds getters and nothing else. Every getter casts to an
///      address, so the harness reads the script whatever type it keeps.
contract DevnetDeployHarness is Deploy {
    function stack() external view returns (Stack memory s) {
        s.core = address(_core);
        s.attestation = address(_attestation);
        s.swapCoordinator = address(_swapCoordinator);
        s.permit2 = address(_permit2);
        s.router = address(_router);
        s.keys = address(_keys);
        s.members = address(_members);
        s.usageCounter = address(_usageCounter);
        s.batchVerifier = address(_batchVerifier);
        s.florin = address(_florin);
        // The devnet script keeps no minter in its state: the test takes it
        // from the deployer's address sequence.
    }

    function token() external view returns (address) {
        return address(_token);
    }

    function permitToken() external view returns (address) {
        return address(_permitToken);
    }
}

/// @dev The same for the mainnet script.
contract MainnetDeployHarness is DeployMainnet {
    /// @dev The script's deployment with its swap venue named here, since
    ///      vm.setEnv is process-global and the tests run in parallel: a test
    ///      cannot unset SWAP_ROUTER for itself alone. `run` reads the same
    ///      two values from the environment and calls the same function.
    function runWithVenue(address permit2, address router) external {
        _runWith(vm.envUint("PRIVATE_KEY"), permit2, router);
    }

    /// @dev `run` itself, for a sender and a key named here: `run` passes
    ///      forge's sender and the key in the environment.
    function runFrom(address sender, uint256 key) external {
        _run(sender, key);
    }

    /// @dev Who signs, for a key and a sender (`DeployBase._signer`).
    function signer(uint256 key, address sender) external pure returns (uint256, address) {
        return _signer(key, sender);
    }

    /// @dev A key from its text (`DeployBase._keyFrom`).
    function keyFrom(string memory raw) external pure returns (uint256) {
        return _keyFrom(raw);
    }

    function stack() external view returns (Stack memory s) {
        s.core = address(_core);
        s.attestation = address(_attestation);
        s.swapCoordinator = address(_swapCoordinator);
        s.keys = address(_keys);
        s.members = address(_members);
        s.usageCounter = address(_usageCounter);
        s.batchVerifier = address(_batchVerifier);
        s.florin = address(_florin);
        s.rpgfMinter = address(_rpgfMinter);
    }
}

/// @dev The same for the full Sepolia script, with the treasury address the
///      script read from DAO_WALLET.
contract SepoliaDeployHarness is DeploySepolia {
    /// @dev `run` for a sender and a key named here: forge's default sender
    ///      and the key a wrapper's environment holds, as the wrapper runs it
    ///      on a fork. A test cannot be forge's default sender and broadcast
    ///      (a prank and a broadcast do not mix).
    function runFrom(address sender, uint256 key) external {
        _run(sender, key);
    }

    function stack() external view returns (Stack memory s) {
        s.core = address(_core);
        s.attestation = address(_attestation);
        s.swapCoordinator = address(_swapCoordinator);
        s.keys = address(_keys);
        s.members = address(_members);
        s.usageCounter = address(_usageCounter);
        s.batchVerifier = address(_batchVerifier);
        s.florin = address(_florin);
        s.rpgfMinter = address(_rpgfMinter);
    }

    function daoTreasury() external view returns (address) {
        return _daoTreasury;
    }
}

/// @dev The same for the Sepolia pair-only script.
contract SepoliaPairDeployHarness is DeploySepoliaPair {
    function usageCounter() external view returns (address) {
        return address(_usageCounter);
    }

    function batchVerifier() external view returns (address) {
        return address(_batchVerifier);
    }
}

/// @dev The swap coordinator's script, for a sender and a key named here.
contract SwapCoordinatorDeployHarness is DeploySwapCoordinator {
    function runFrom(address sender, uint256 key) external {
        _run(sender, key);
    }
}

/// @dev What the public scripts require of SWAP_ROUTER: a SwapRouter02
///      shape whose `factory()` and `WETH9()` name contracts.
contract SwapRouterShape {
    function factory() external view returns (address) {
        return address(this);
    }

    function WETH9() external view returns (address) {
        return address(this);
    }
}

/// @title DeployWiringTest — the deploy scripts, run, then read back
/// @notice Nothing in the stack can be upgraded, paused or re-parameterized
///         after deployment, so the deploy scripts are the one place a wrong
///         immutable is cheap to catch. Each script runs here exactly as it
///         would broadcast, and three things are then checked against ONE
///         schedule and ONE set of parameters stated below in literals:
///
///         1. Every parameter read back from the deployed contracts: the
///            genesis and the period length, the period count, the release
///            divisor, the stakes and the cooldown, the mutual counter↔verifier
///            binding, every address the counter, the minter, the verifier and
///            the coordinator hold, and the florin's genesis.
///         2. The deployer's address sequence: from a fixed deployer at nonce
///            zero, the n-th creation lands at a fixed address, so the list of
///            roles by nonce fixes the deployment order, and the deployer's
///            final nonce fixes the number of transactions.
///         3. The code at each address: the contract is deployed again, in a
///            snapshot, at the same address and from the same deployer, with
///            the constructor arguments stated here, and the two runtime code
///            hashes must agree. Immutables are part of the runtime code, so
///            this pins each contract's kind and its constructor arguments,
///            under whatever compiler profile the suite runs.
///         Where a chain legitimately differs, its expected value says so.
contract DeployWiringTest is Test {
    /// Anvil account 0 — the devnet deployer, and a stand-in here.
    uint256 internal constant DEPLOYER_KEY = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    address internal constant DEPLOYER = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
    bytes32 internal constant PROVENANCE_LEAF = keccak256("figaro-agreement-provenance");
    bytes32 internal constant DEV_VKEY = keccak256(abi.encodePacked("figaro-kernel-dev"));

    // ── The one schedule, in literals ───────────────────────────────

    /// One accrual period: half a year, on every chain.
    uint256 internal constant PERIOD = 182 days + 12 hours;
    uint256 internal constant PERIOD_COUNT = 256;
    uint256 internal constant SEASONING = 90 days;
    /// Each period with counted use releases a thirty-second of the reserve left.
    uint256 internal constant RELEASE_DIVISOR = 32;
    uint256 internal constant RPGF_CAP = 600_000_000 ether;
    uint256 internal constant GENESIS_SUPPLY = 400_000_000 ether;
    uint256 internal constant MAX_SUPPLY = 1_000_000_000 ether;

    // ── The deployer's address sequence, in literals ────────────────
    // `cast compute-address 0xf39F…2266 --nonce n`: the address the deployer's
    // creation at nonce n lands at.

    address internal constant AT_0 = 0x5FbDB2315678afecb367f032d93F642f64180aa3;
    address internal constant AT_1 = 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512;
    address internal constant AT_2 = 0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0;
    address internal constant AT_3 = 0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9;
    address internal constant AT_4 = 0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9;
    address internal constant AT_5 = 0x5FC8d32690cc91D4c39d9d3abcBD16989F875707;
    address internal constant AT_6 = 0x0165878A594ca255338adfa4d48449f69242Eb8F;
    address internal constant AT_7 = 0xa513E6E4b8f2a923D98304ec87F64353C4D5C853;
    address internal constant AT_8 = 0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6;
    address internal constant AT_9 = 0x8A791620dd6260079BF849Dc5567aDC3F2FdC318;
    address internal constant AT_10 = 0x610178dA211FEF7D417bC0e6FeD39F05609AD788;
    address internal constant AT_11 = 0xB7f8BC63BbcaD18155201308C8f3540b07f84F5e;
    address internal constant AT_12 = 0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0;
    address internal constant AT_13 = 0x0DCd1Bf9A1b36cE34237eEaFef220932846BCD82;
    address internal constant AT_14 = 0x9A676e781A523b5d0C0e43731313A708CB607508;
    address internal constant AT_15 = 0x0B306BF915C4d645ff596e518fAf3F9669b97016;
    address internal constant AT_16 = 0x959922bE3CAee4b8Cd9a407cc3ac1C251C2007B1;
    address internal constant AT_17 = 0x9A9f2CCfdE556A7E9Ff0848998Aa4a0CFD8863AE;
    address internal constant AT_18 = 0x68B1D87F95878fE05B998F19b66F4baba5De1aed;
    address internal constant AT_20 = 0xc6e7DF5E7b4f2A278906862b61205850344D4e7d;

    /// The genesis root: the guest's state tree over no entries
    /// (`prover/lib/src/state_tree.rs`), zero.
    function _genesisRoot() internal pure returns (bytes32) {
        return bytes32(0);
    }

    /// What one chain's deployment must hold.
    struct Expected {
        uint256 designerStake;
        uint256 memberStake;
        uint256 cooldown;
        address sp1Verifier;
        bytes32 vkey;
        uint256 genesis;
        address[] holders;
        uint256[] balances;
    }

    struct PublicInputs {
        address founder;
        address supporters;
        address dao;
        address permit2;
        address router;
        address gateway;
    }

    /// @dev The public scripts' environment. vm.setEnv is process-global and
    ///      the tests run in parallel, so every test that sets these names
    ///      sets the same values: the same labels, and the same contracts
    ///      created by this test contract in the same order (permit2, router,
    ///      gateway — the first three creations of every such test).
    function _publicInputs() internal returns (PublicInputs memory in_) {
        in_.founder = makeAddr("founder");
        in_.supporters = makeAddr("supporters");
        in_.dao = makeAddr("dao");
        in_.permit2 = address(new MockWitnessPermit2());
        in_.router = address(new SwapRouterShape());
        in_.gateway = address(new MockSP1Verifier());

        vm.setEnv("PRIVATE_KEY", vm.toString(DEPLOYER_KEY));
        vm.setEnv("FOUNDER_WALLET", vm.toString(in_.founder));
        vm.setEnv("SUPPORTERS_WALLET", vm.toString(in_.supporters));
        vm.setEnv("DAO_WALLET", vm.toString(in_.dao));
        vm.setEnv("RPGF_GENESIS", vm.toString(block.timestamp));
        vm.setEnv("PERMIT2", vm.toString(in_.permit2));
        vm.setEnv("SWAP_ROUTER", vm.toString(in_.router));
        // The wrapper resolves the routed verifier on the gateway and exports it
        // as SP1_VERIFIER; the script binds that. The mock names a circuit, as a
        // routed verifier does.
        vm.setEnv("SP1_VERIFIER", vm.toString(in_.gateway));
        // The devnet default too, so whichever test's setEnv lands last, every
        // deploy reads one value.
        vm.setEnv("SP1_PROGRAM_VKEY", vm.toString(DEV_VKEY));
    }

    /// @dev Mainnet and Sepolia: one parameter set, the founder 70M, the
    ///      supporters 30M and the DAO 300M.
    function _publicExpected(PublicInputs memory in_) internal view returns (Expected memory e) {
        e.designerStake = 0.05 ether;
        e.memberStake = 0.05 ether;
        e.cooldown = 28 days;
        e.sp1Verifier = in_.gateway;
        e.vkey = DEV_VKEY;
        e.genesis = block.timestamp;
        e.holders = new address[](3);
        e.balances = new uint256[](3);
        (e.holders[0], e.balances[0]) = (in_.founder, 70_000_000 ether);
        (e.holders[1], e.balances[1]) = (in_.supporters, 30_000_000 ether);
        (e.holders[2], e.balances[2]) = (in_.dao, 300_000_000 ether);
    }

    // ── Devnet ───────────────────────────────────────────────────

    function test_devnetDeploy_wiresEveryImmutable() public {
        vm.setEnv("PRIVATE_KEY", vm.toString(DEPLOYER_KEY));
        // The process environment is shared by every test in this file, and
        // the public tests set their own key: pin the devnet default here so
        // the assertion below reads what this deploy was given.
        vm.setEnv("SP1_PROGRAM_VKEY", vm.toString(DEV_VKEY));
        DevnetDeployHarness d = new DevnetDeployHarness();
        d.run();

        Stack memory s = d.stack();
        // Devnet's deployer nonces: 0 MockERC20, 1 MockPermitToken, 2 Core,
        // 3 attestation, 4 MockWitnessPermit2, 5 MockSwapVenue, 6 coordinator,
        // 7–8 router liquidity mints, 9 the list of keys, 10 members,
        // 11 MockDisperse, 12 MockSP1Verifier, 13 counter, 14 verifier,
        // 15 florin, 16 minter, 17 the minter's registration,
        // 18 MockTreasuryMultisig, 19 the deployer's registration, 20–21 the
        // genesis mints, 22 the renounce, 23–62 the test-token mints to
        // anvil[0..19].
        assertEq(d.token(), AT_0, "nonce 0: MockERC20");
        assertEq(d.permitToken(), AT_1, "nonce 1: MockPermitToken");
        assertEq(s.core, AT_2, "nonce 2: FigaroCore");
        assertEq(s.attestation, AT_3, "nonce 3: AttestationCoordinator");
        assertEq(s.permit2, AT_4, "nonce 4: MockWitnessPermit2");
        assertEq(s.router, AT_5, "nonce 5: MockSwapVenue");
        assertEq(s.swapCoordinator, AT_6, "nonce 6: WitnessSwapAndCommitCoordinator");
        assertEq(s.keys, AT_9, "nonce 9: KeyRegistry, the list of keys");
        assertEq(s.members, AT_10, "nonce 10: MembersRegistry");
        address disperse = AT_11;
        address mockSp1 = AT_12;
        assertEq(s.usageCounter, AT_13, "nonce 13: UsageCounter");
        assertEq(s.batchVerifier, AT_14, "nonce 14: FigaroBatchVerifier");
        assertEq(s.florin, AT_15, "nonce 15: FlorinToken");
        s.rpgfMinter = AT_16;
        address treasury = AT_18;
        assertEq(vm.getNonce(DEPLOYER), 63, "devnet: 63 transactions");

        Expected memory e;
        // Devnet: 0.001 ETH stakes and no cooldown, for test wallets.
        e.designerStake = 0.001 ether;
        e.memberStake = 0.001 ether;
        e.cooldown = 0;
        // Devnet: a mock SP1 verifier, and the dev key.
        e.sp1Verifier = mockSp1;
        e.vkey = DEV_VKEY;
        // Devnet: the schedule starts at the deploy block's time.
        e.genesis = block.timestamp;
        // Devnet: founder and supporters lumped on the deployer (100M), the
        // DAO's 300M to a mock multisig.
        e.holders = new address[](2);
        e.balances = new uint256[](2);
        (e.holders[0], e.balances[0]) = (DEPLOYER, 100_000_000 ether);
        (e.holders[1], e.balances[1]) = (treasury, 300_000_000 ether);

        _assertStack(s, e);
        _assertStackCode(s, e);

        // The devnet's own contracts.
        _assertCode(d.token(), "MockERC20.sol:MockERC20", abi.encode("Mock Token", "MOCK"), "MockERC20");
        _assertCode(d.permitToken(), "MockPermitToken.sol:MockPermitToken", "", "MockPermitToken");
        _assertCode(s.permit2, "MockWitnessPermit2.sol:MockWitnessPermit2", "", "MockWitnessPermit2");
        _assertCode(s.router, "MockSwapVenue.sol:MockSwapVenue", "", "MockSwapVenue");
        _assertCode(disperse, "MockDisperse.sol:MockDisperse", "", "MockDisperse");
        _assertCode(mockSp1, "MockSP1Verifier.sol:MockSP1Verifier", "", "MockSP1Verifier");
        address[] memory owners = new address[](3);
        owners[0] = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
        owners[1] = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
        owners[2] = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC;
        // The multisig's constructor refuses an owner its storage already
        // holds, and it caches neither its address nor its sender: its
        // reference copy is deployed at a fresh address.
        assertEq(
            treasury.codehash,
            deployCode("MockTreasuryMultisig.sol:MockTreasuryMultisig", abi.encode(owners, uint256(2))).codehash,
            "treasury: code or constructor arguments differ"
        );
        for (uint256 i = 0; i < 3; ++i) {
            assertEq(MockTreasuryMultisig(payable(treasury)).owners(i), owners[i], "treasury owner");
        }
        assertEq(MockTreasuryMultisig(payable(treasury)).threshold(), 2, "treasury 2-of-3");

        // Router liquidity, and 100k of each test token to anvil[0..19].
        assertEq(MockERC20(d.token()).balanceOf(s.router), 10_000_000 ether, "router liquidity, token");
        assertEq(MockERC20(d.permitToken()).balanceOf(s.router), 10_000_000 ether, "router liquidity, permit token");
        assertEq(MockERC20(d.token()).totalSupply(), 10_000_000 ether + 20 * 100_000 ether, "token supply");
        // anvil[0] is the deployer here, so it also holds the permit token's
        // 1M constructor mint.
        assertEq(
            MockERC20(d.permitToken()).balanceOf(DEPLOYER), 1_000_000 ether + 100_000 ether, "anvil[0] permit token"
        );
        assertEq(MockERC20(d.token()).balanceOf(0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199), 100_000 ether, "anvil[19]");
    }

    // ── Mainnet ──────────────────────────────────────────────────

    function test_mainnetDeploy_wiresEveryImmutable() public {
        PublicInputs memory in_ = _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY);

        Stack memory s = d.stack();
        s.permit2 = in_.permit2;
        s.router = in_.router;
        _assertPublicSequence(s);
        Expected memory e = _publicExpected(in_);
        _assertStack(s, e);
        _assertStackCode(s, e);
    }

    /// @dev On a chain with no swap router the script deploys no swap
    ///      coordinator and stands nothing in its place. Every other contract
    ///      is deployed in the same order, one nonce earlier, with the same
    ///      parameters and the same code; the deploy ends with the renounce.
    function test_mainnetDeploy_withNoSwapRouterDeploysNoSwapCoordinator() public {
        PublicInputs memory in_ = _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runWithVenue(address(0), address(0));

        Stack memory s = d.stack();
        assertEq(s.swapCoordinator, address(0), "no swap coordinator");
        assertEq(s.core, AT_0, "nonce 0: FigaroCore");
        assertEq(s.attestation, AT_1, "nonce 1: AttestationCoordinator");
        assertEq(s.keys, AT_2, "nonce 2: KeyRegistry, the list of keys");
        assertEq(s.members, AT_3, "nonce 3: MembersRegistry");
        assertEq(s.usageCounter, AT_4, "nonce 4: UsageCounter");
        assertEq(s.batchVerifier, AT_5, "nonce 5: FigaroBatchVerifier");
        assertEq(s.florin, AT_6, "nonce 6: FlorinToken");
        assertEq(s.rpgfMinter, AT_7, "nonce 7: RpgfMinter");
        assertEq(vm.getNonce(DEPLOYER), 14, "the stack without a swap coordinator: 14 transactions");

        Expected memory e = _publicExpected(in_);
        _assertStack(s, e);
        _assertStackCode(s, e);
        assertTrue(FlorinToken(s.florin).deployerMintRenounced(), "the deploy ended with the renounce");
    }

    /// @dev With a router named, the script deploys the swap coordinator at
    ///      nonce 2, bound to the Core, Permit2 and the router it was given,
    ///      and the rest of the public sequence follows it.
    function test_mainnetDeploy_withASwapRouterDeploysTheSwapCoordinator() public {
        PublicInputs memory in_ = _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runWithVenue(in_.permit2, in_.router);

        Stack memory s = d.stack();
        s.permit2 = in_.permit2;
        s.router = in_.router;
        _assertPublicSequence(s);
        Expected memory e = _publicExpected(in_);
        _assertStack(s, e);
        _assertStackCode(s, e);
    }

    /// @dev The mainnet script's stack, used as a stranger would: a designer
    ///      lists a process design and a seller and the designer stake as
    ///      members, at the stakes the script set; after the seasoning the
    ///      script set, one bonded process whose first order names the
    ///      process design resolves on the script's Core; any wallet counts
    ///      its seller on the script's counter; once the first period has
    ///      closed, the designer claims a thirty-second of the reserve from
    ///      the script's minter in the script's florin. Read back above are
    ///      the parameters; this is the behavior they wire together.
    function test_mainnetDeploy_aCountedUsePaysItsDesignerAThirtySecondOfTheReserve() public {
        _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY);
        Stack memory s = d.stack();
        uint256 genesis = block.timestamp;
        address designer = makeAddr("designer");

        _listDesignAndMembers(s, designer, vm.addr(SELLER_KEY));
        vm.warp(genesis + SEASONING + 1);
        (CommitmentTypes.Commitment memory c, bytes32[] memory proof) = _resolveOneOrderNaming(s.core, ON_STACK_DESIGN);

        UsageCounter(s.usageCounter).recordUse(c, ON_STACK_AGREEMENT, ON_STACK_DESIGN, proof);
        assertEq(UsageCounter(s.usageCounter).tallyOf(ON_STACK_DESIGN, 0), 1, "the seller is one count of the design");

        vm.warp(genesis + PERIOD);
        assertTrue(UsageCounter(s.usageCounter).periodClosed(0), "the first period has closed");
        bytes32[] memory designs = new bytes32[](1);
        designs[0] = ON_STACK_DESIGN;
        vm.prank(designer);
        RpgfMinter(s.rpgfMinter).claim(0, designs);

        assertEq(
            FlorinToken(s.florin).balanceOf(designer),
            RPGF_CAP / RELEASE_DIVISOR,
            "the only design counted takes the period's whole release"
        );
        assertEq(MockERC20(c.token).balanceOf(c.seller), 300 ether, "the seller was paid and refunded");
    }

    bytes32 internal constant ON_STACK_DESIGN = keccak256("a process design listed on the deployed stack");
    bytes32 internal constant ON_STACK_AGREEMENT = keccak256("an agreement of that design");
    uint256 internal constant BUYER_KEY = 0xB0;
    uint256 internal constant SELLER_KEY = 0x51;

    /// @dev `designer` lists `ON_STACK_DESIGN` and stakes as a member, and
    ///      `seller` stakes as a member, each at the stake the stack holds.
    function _listDesignAndMembers(Stack memory s, address designer, address seller) internal {
        uint256 designStake = KeyRegistry(s.keys).registrationDeposit();
        uint256 memberStake = MembersRegistry(s.members).registrationDeposit();
        vm.deal(designer, designStake + memberStake);
        vm.deal(seller, memberStake);
        vm.startPrank(designer);
        KeyRegistry(s.keys).register{value: designStake}(PROCESS_DESIGN_KIND, ON_STACK_DESIGN, "ipfs://design");
        MembersRegistry(s.members).register{value: memberStake}("ipfs://designer");
        vm.stopPrank();
        vm.prank(seller);
        MembersRegistry(s.members).register{value: memberStake}("ipfs://seller");
    }

    /// @dev One bonded order of 100 on `core`, whose agreement carries the
    ///      provenance leaf naming `ON_STACK_AGREEMENT` and `design`, committed
    ///      and resolved. Returns the order and the leaf's proof.
    function _resolveOneOrderNaming(address core, bytes32 design)
        internal
        returns (CommitmentTypes.Commitment memory c, bytes32[] memory proof)
    {
        MockERC20 token = new MockERC20("Bond", "BND");
        address buyer = vm.addr(BUYER_KEY);
        address seller = vm.addr(SELLER_KEY);
        token.mint(buyer, 200 ether);
        token.mint(seller, 200 ether);
        vm.prank(buyer);
        token.approve(core, type(uint256).max);
        vm.prank(seller);
        token.approve(core, type(uint256).max);

        bytes32[] memory leaves = new bytes32[](2);
        leaves[0] = AgreementTestHelper.leafFor(keccak256("a-clause"), hex"5eed");
        leaves[1] = AgreementTestHelper.leafFor(
            PROVENANCE_LEAF, AgreementTestHelper.provenanceLeaf(ON_STACK_AGREEMENT, design)
        );
        proof = AgreementTestHelper.proofFor(leaves, 1);
        c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: 100 ether,
            runningTotal: 100 ether,
            checkoutHash: AgreementTestHelper.rootFor(leaves),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });
        (bytes32 processId,) = FigaroCore(core)
            .commit(
                c,
                SigningTestHelper.signCommitment(core, c, BUYER_KEY),
                SigningTestHelper.signCommitment(core, c, SELLER_KEY)
            );
        CommitmentTypes.Commitment[] memory all = new CommitmentTypes.Commitment[](1);
        all[0] = c;
        vm.prank(buyer);
        FigaroCore(core).resolveProcess(processId, all);
    }

    // ── Sepolia full deploy ──────────────────────────────────────

    /// @dev With no key, `run` broadcasts as the sender forge names, and the
    ///      stack it deploys is the key path's: the same sequence from the
    ///      deployer's nonces, the same parameters and code, and the deployer
    ///      mint renounced. The device signs; the script holds no key.
    function test_mainnetDeploy_withNoKeyRunBroadcastsAsTheSenderAndDeploysTheSameStack() public {
        PublicInputs memory in_ = _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runFrom(DEPLOYER, 0);

        Stack memory s = d.stack();
        s.permit2 = in_.permit2;
        s.router = in_.router;
        _assertPublicSequence(s);
        Expected memory e = _publicExpected(in_);
        _assertStack(s, e);
        _assertStackCode(s, e);
        assertTrue(FlorinToken(s.florin).deployerMintRenounced(), "the deploy ended with the renounce");
    }

    /// @dev Who signs, for each key and sender: no key broadcasts as the
    ///      sender forge names, and forge's default sender is refused; a key
    ///      signs when forge names no sender or names the key's own address,
    ///      and is refused beside any other sender, so a key that reached
    ///      forge beside `--ledger --sender` (a `.env` among them) never signs
    ///      in the device's place.
    function test_publicDeploy_signerFollowsTheKeyAndTheSenderForgeNames() public {
        MainnetDeployHarness d = new MainnetDeployHarness();
        address device = makeAddr("device");
        (uint256 key, address deployer) = d.signer(0, device);
        assertEq(key, 0, "no key: broadcast as the sender");
        assertEq(deployer, device, "the sender forge names");
        (key, deployer) = d.signer(DEPLOYER_KEY, DEFAULT_SENDER);
        assertEq(key, DEPLOYER_KEY, "a key and forge's default sender: the key signs");
        assertEq(deployer, DEPLOYER, "the key's address");
        (key, deployer) = d.signer(DEPLOYER_KEY, DEPLOYER);
        assertEq(key, DEPLOYER_KEY, "a key and its own address: the key signs");
        assertEq(deployer, DEPLOYER, "the key's address");

        vm.expectRevert(bytes("no signer: set PRIVATE_KEY, or pass forge --ledger --sender <address>"));
        d.signer(0, DEFAULT_SENDER);
        vm.expectRevert(
            bytes("PRIVATE_KEY is not the address forge sends as: unset PRIVATE_KEY (and any .env that sets it)")
        );
        d.signer(DEPLOYER_KEY, device);
    }

    /// @dev `run` itself refuses a key beside a sender forge names that is not
    ///      the key's, before anything is broadcast.
    function test_publicDeploy_runRefusesAKeyBesideAnotherSender() public {
        _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        vm.prank(makeAddr("device"));
        vm.expectRevert(
            bytes("PRIVATE_KEY is not the address forge sends as: unset PRIVATE_KEY (and any .env that sets it)")
        );
        d.run();
        assertEq(vm.getNonce(DEPLOYER), 0, "nothing was broadcast");
    }

    /// @dev An empty PRIVATE_KEY reads as no key; any other text parses as one.
    function test_publicDeploy_anEmptyKeyIsNoKey() public {
        MainnetDeployHarness d = new MainnetDeployHarness();
        assertEq(d.keyFrom(""), 0, "empty: no key");
        assertEq(d.keyFrom(vm.toString(DEPLOYER_KEY)), DEPLOYER_KEY, "a key's hex text");
    }

    /// @dev The full Sepolia script, run as it broadcasts: the same sequence,
    ///      parameters and code as mainnet, and the treasury the address
    ///      DAO_WALLET names. Then the florin is read back: the deployer's
    ///      minter right is renounced, so neither a mint nor a new minter can
    ///      follow the genesis.
    function test_sepoliaDeploy_renouncesTheDeployerMint() public {
        PublicInputs memory in_ = _publicInputs();
        SepoliaDeployHarness d = new SepoliaDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY);

        Stack memory s = d.stack();
        s.permit2 = in_.permit2;
        s.router = in_.router;
        _assertPublicSequence(s);
        Expected memory e = _publicExpected(in_);
        _assertStack(s, e);
        _assertStackCode(s, e);

        assertEq(d.daoTreasury(), in_.dao, "the treasury is the address DAO_WALLET names");
        assertEq(in_.dao.code.length, 0, "the script deploys nothing at the treasury's address");

        FlorinToken f = FlorinToken(s.florin);
        vm.startPrank(DEPLOYER);
        vm.expectRevert(FlorinToken.DeployerMintRenounced.selector);
        f.mint(DEPLOYER, 1);
        vm.expectRevert(FlorinToken.DeployerMintRenounced.selector);
        f.registerMinter(makeAddr("late-minter"), 1);
        vm.stopPrank();
    }

    /// @dev Mainnet and Sepolia: 0 Core, 1 attestation, 2 coordinator,
    ///      3 the list of keys, 4 members, 5 counter, 6 verifier, 7 florin,
    ///      8 minter, 9 the minter's registration, 10 the deployer's
    ///      registration, 11–13 the three genesis mints, 14 the renounce.
    function _assertPublicSequence(Stack memory s) internal view {
        assertEq(s.core, AT_0, "nonce 0: FigaroCore");
        assertEq(s.attestation, AT_1, "nonce 1: AttestationCoordinator");
        assertEq(s.swapCoordinator, AT_2, "nonce 2: WitnessSwapAndCommitCoordinator");
        assertEq(s.keys, AT_3, "nonce 3: KeyRegistry, the list of keys");
        assertEq(s.members, AT_4, "nonce 4: MembersRegistry");
        assertEq(s.usageCounter, AT_5, "nonce 5: UsageCounter");
        assertEq(s.batchVerifier, AT_6, "nonce 6: FigaroBatchVerifier");
        assertEq(s.florin, AT_7, "nonce 7: FlorinToken");
        assertEq(s.rpgfMinter, AT_8, "nonce 8: RpgfMinter");
        assertEq(vm.getNonce(DEPLOYER), 15, "public stack: 15 transactions");
    }

    // ── Sepolia pair-only redeploy ───────────────────────────────

    /// @dev The pair script against a stack that already stands: real Core and
    ///      registries deployed here as the EXISTING set, a mock gateway, and
    ///      the live schedule's shape. `runWith` is called directly
    ///      (vm.setEnv is process-global and tests run in parallel). Read back:
    ///      the mutual counter↔verifier binding, every address the pair binds
    ///      to the EXISTING set, the vkey, the derived genesis root, and the
    ///      schedule, period by period (the value a pair redeploy could lose).
    function test_sepoliaPairDeploy_wiresThePairToTheExistingStack() public {
        Stack memory s;
        s.core = address(new FigaroCore());
        s.members = address(new MembersRegistry(0.05 ether, 28 days));
        s.keys = address(new KeyRegistry(0.05 ether));
        address gateway = address(new MockSP1Verifier());
        bytes32 vkey = keccak256("pair-vkey");
        // A genesis in the past, as a live schedule's is: the derived value is
        // carried, never re-anchored at the redeploy.
        vm.warp(1_000_000);
        uint64 genesis = uint64(block.timestamp - 1000);

        SepoliaPairDeployHarness d = new SepoliaPairDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY, s.core, s.members, s.keys, gateway, vkey, genesis);

        s.usageCounter = d.usageCounter();
        s.batchVerifier = d.batchVerifier();
        // The pair: counter at the deployer's nonce 0, verifier at 1, nothing else.
        assertEq(s.usageCounter, AT_0, "nonce 0: UsageCounter");
        assertEq(s.batchVerifier, AT_1, "nonce 1: FigaroBatchVerifier");
        assertEq(vm.getNonce(DEPLOYER), 2, "pair: 2 transactions");

        _assertPair(s, gateway, vkey, genesis);
        _assertPairCode(s, gateway, vkey, genesis);
        assertEq(UsageCounter(s.usageCounter).currentPeriod(), 0, "the schedule's first period is open");
    }

    /// @dev The pair script with no key broadcasts as its caller, the sender
    ///      forge names on a public chain: the counter and the verifier land at
    ///      that sender's next two nonces and bind each other and the stack.
    function test_sepoliaPairDeploy_withNoKeyBroadcastsAsTheSender() public {
        Stack memory s;
        s.core = address(new FigaroCore());
        s.members = address(new MembersRegistry(0.05 ether, 28 days));
        s.keys = address(new KeyRegistry(0.05 ether));
        address gateway = address(new MockSP1Verifier());
        bytes32 vkey = keccak256("pair-vkey");
        vm.warp(1_000_000);
        uint64 genesis = uint64(block.timestamp - 1000);

        SepoliaPairDeployHarness d = new SepoliaPairDeployHarness();
        uint64 nonce = vm.getNonce(address(this));
        d.runFrom(address(this), 0, s.core, s.members, s.keys, gateway, vkey, genesis);

        s.usageCounter = d.usageCounter();
        s.batchVerifier = d.batchVerifier();
        assertEq(s.usageCounter, vm.computeCreateAddress(address(this), nonce), "the sender's next nonce: UsageCounter");
        assertEq(
            s.batchVerifier, vm.computeCreateAddress(address(this), nonce + 1), "the one after: FigaroBatchVerifier"
        );
        assertEq(vm.getNonce(address(this)), nonce + 2, "pair: 2 transactions from the sender");
        _assertPair(s, gateway, vkey, genesis);
    }

    /// @dev An EXISTING address without code refuses the whole run — the
    ///      pair must never bind to an address that merely exists.
    function test_sepoliaPairDeploy_refusesAnExistingAddressWithoutCode() public {
        MembersRegistry members = new MembersRegistry(0.05 ether, 28 days);
        KeyRegistry keys = new KeyRegistry(0.05 ether);
        address gateway = address(new MockSP1Verifier());

        SepoliaPairDeployHarness d = new SepoliaPairDeployHarness();
        vm.expectRevert(bytes("EXISTING_FIGARO_CORE has no code on this chain"));
        d.runFrom(
            DEFAULT_SENDER,
            DEPLOYER_KEY,
            makeAddr("no-code-core"),
            address(members),
            address(keys),
            gateway,
            keccak256("pair-vkey"),
            uint64(block.timestamp)
        );
    }

    // ── The swap coordinator alone, onto a live stack ────────────

    function test_swapCoordinatorDeploy_wiresTheLiveCore() public {
        PublicInputs memory in_ = _publicInputs();
        address core = address(new FigaroCore());
        // FIGARO_CORE is read by this script alone, so no other test races it.
        vm.setEnv("FIGARO_CORE", vm.toString(core));

        SwapCoordinatorDeployHarness d = new SwapCoordinatorDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY);

        address coordinator = AT_0;
        assertEq(vm.getNonce(DEPLOYER), 1, "the coordinator alone: 1 transaction");
        WitnessSwapAndCommitCoordinator swap = WitnessSwapAndCommitCoordinator(coordinator);
        assertEq(address(swap.figaroCore()), core, "coordinator -> FIGARO_CORE");
        assertEq(address(swap.permit2()), in_.permit2, "coordinator -> PERMIT2");
        assertEq(swap.router(), in_.router, "coordinator -> SWAP_ROUTER");
        _assertCode(
            coordinator,
            "WitnessSwapAndCommitCoordinator.sol:WitnessSwapAndCommitCoordinator",
            abi.encode(core, in_.permit2, in_.router),
            "WitnessSwapAndCommitCoordinator"
        );
    }

    /// @dev With no key, the swap coordinator's script broadcasts as the
    ///      sender forge names: the coordinator lands at that sender's next
    ///      nonce, bound to the live Core, Permit2 and the router.
    function test_swapCoordinatorDeploy_withNoKeyBroadcastsAsTheSender() public {
        PublicInputs memory in_ = _publicInputs();
        address core = address(new FigaroCore());
        vm.setEnv("FIGARO_CORE", vm.toString(core));
        address device = makeAddr("device");

        SwapCoordinatorDeployHarness d = new SwapCoordinatorDeployHarness();
        d.runFrom(device, 0);

        WitnessSwapAndCommitCoordinator swap = WitnessSwapAndCommitCoordinator(vm.computeCreateAddress(device, 0));
        assertEq(vm.getNonce(device), 1, "the coordinator alone: 1 transaction from the sender");
        assertEq(vm.getNonce(DEPLOYER), 0, "the key in the environment signed nothing");
        assertEq(address(swap.figaroCore()), core, "coordinator -> FIGARO_CORE");
        assertEq(address(swap.permit2()), in_.permit2, "coordinator -> PERMIT2");
        assertEq(swap.router(), in_.router, "coordinator -> SWAP_ROUTER");
    }

    // ── The devnet test-token top-up ─────────────────────────────

    function test_mintTokens_mintsToTheTenAnvilAccounts() public {
        vm.setEnv("PRIVATE_KEY", vm.toString(DEPLOYER_KEY));
        MockERC20 token = new MockERC20("Mock Token", "MOCK");
        // TOKEN_ADDRESS is read by this script alone.
        vm.setEnv("TOKEN_ADDRESS", vm.toString(address(token)));

        MintTokensScript d = new MintTokensScript();
        d.run();

        assertEq(vm.getNonce(DEPLOYER), 10, "ten mints, nothing created");
        assertEq(token.totalSupply(), 10 * 100_000 ether, "100k to each of ten accounts");
        assertEq(token.balanceOf(0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266), 100_000 ether, "anvil[0]");
        assertEq(token.balanceOf(0xa0Ee7A142d267C1f36714E4a8F75612F20a79720), 100_000 ether, "anvil[9]");
    }

    // ── The read-back ────────────────────────────────────────────

    function _assertStack(Stack memory s, Expected memory e) internal view {
        // The Core's compositions.
        assertEq(address(AttestationCoordinator(s.attestation).core()), s.core, "attestation -> FigaroCore");
        if (s.swapCoordinator != address(0)) {
            WitnessSwapAndCommitCoordinator swap = WitnessSwapAndCommitCoordinator(s.swapCoordinator);
            assertEq(address(swap.figaroCore()), s.core, "swap coordinator -> FigaroCore");
            assertEq(address(swap.permit2()), s.permit2, "swap coordinator -> permit2");
            assertEq(swap.router(), s.router, "swap coordinator -> router");
        }

        // The registries.
        // Two registries: one list of keys, one stake for every kind, beside
        // the members registry.
        assertEq(KeyRegistry(s.keys).registrationDeposit(), e.designerStake, "the list's one stake");
        assertTrue(s.keys != s.members, "the list of keys and the members registry are two contracts");
        assertEq(MembersRegistry(s.members).registrationDeposit(), e.memberStake, "member stake");
        assertEq(MembersRegistry(s.members).withdrawalCooldown(), e.cooldown, "member cooldown");

        _assertPair(s, e.sp1Verifier, e.vkey, e.genesis);
        _assertMinterAndFlorin(s, e);
    }

    function _assertPair(Stack memory s, address sp1Verifier, bytes32 vkey, uint256 genesis) internal view {
        FigaroBatchVerifier bv = FigaroBatchVerifier(s.batchVerifier);
        UsageCounter uc = UsageCounter(s.usageCounter);
        assertEq(address(bv.usageCounter()), address(uc), "verifier -> counter");
        assertEq(uc.batchVerifier(), address(bv), "counter -> verifier (the adjacent pair)");
        assertEq(address(bv.verifier()), sp1Verifier, "verifier -> SP1 verifier");
        assertEq(bv.programVKey(), vkey, "verifier -> program key");
        assertEq(bv.stateRoot(), _genesisRoot(), "derived genesis root");
        assertEq(bv.batchCount(), 0, "a fresh verifier");

        assertEq(address(uc.core()), s.core, "counter -> FigaroCore");
        assertEq(address(uc.members()), s.members, "counter -> members");
        assertEq(address(uc.processDesigns()), s.keys, "counter -> the list of keys");
        assertEq(uc.provenanceLeaf(), PROVENANCE_LEAF, "the agreement format's provenance leaf");
        assertEq(uc.seasoning(), SEASONING, "the seasoning");
        assertEq(uc.genesis(), genesis, "the genesis");
        assertEq(uc.periodLength(), PERIOD, "half-year periods");
        assertEq(uc.periodCount(), PERIOD_COUNT, "256 periods");
        assertEq(uc.periodEnd(0), genesis + PERIOD, "periodEnd 0");
        assertEq(uc.periodEnd(255), genesis + 256 * PERIOD, "periodEnd 255");
    }

    function _assertMinterAndFlorin(Stack memory s, Expected memory e) internal view {
        RpgfMinter m = RpgfMinter(s.rpgfMinter);
        assertEq(address(m.florin()), s.florin, "minter -> florin");
        assertEq(address(m.counter()), s.usageCounter, "minter -> counter");
        assertEq(address(m.members()), s.members, "minter -> members");
        assertEq(address(m.processDesigns()), s.keys, "minter -> the list of keys");
        assertEq(m.periodCount(), PERIOD_COUNT, "one schedule");
        assertEq(m.reserve(), RPGF_CAP, "the reserve is the 600M");
        assertEq(m.divisor(), RELEASE_DIVISOR, "a thirty-second of the reserve left");
        assertEq(m.released(), 0, "nothing released at deploy");

        FlorinToken f = FlorinToken(s.florin);
        (uint256 minterCap, uint256 minterMinted) = f.minters(s.rpgfMinter);
        assertEq(minterCap, RPGF_CAP, "the minter's cap is the 600M");
        assertEq(minterCap, m.reserve(), "the florin's cap on the minter is the minter's reserve");
        assertEq(minterMinted, 0, "nothing minted by the minter at genesis");
        (uint256 deployerCap, uint256 deployerMinted) = f.minters(DEPLOYER);
        assertEq(deployerCap, GENESIS_SUPPLY, "the deployer's one-shot cap is the genesis 400M");
        assertEq(deployerMinted, GENESIS_SUPPLY, "the deployer minted exactly its cap");
        assertEq(f.deployer(), DEPLOYER, "the florin's deployer is the deploy key");
        assertTrue(f.deployerMintRenounced(), "deployer mint renounced");
        assertEq(f.totalRegisteredCap(), MAX_SUPPLY, "every florin is spoken for");
        uint256 sum;
        for (uint256 i = 0; i < e.holders.length; ++i) {
            assertEq(f.balanceOf(e.holders[i]), e.balances[i], "genesis balance");
            sum += e.balances[i];
        }
        assertEq(sum, GENESIS_SUPPLY, "the expected genesis is the 400M");
        assertEq(f.totalSupply(), GENESIS_SUPPLY, "the genesis 400M minted, the 600M reserved");
    }

    // ── The code at each address ─────────────────────────────────

    function _assertStackCode(Stack memory s, Expected memory e) internal {
        _assertCode(s.core, "FigaroCore.sol:FigaroCore", "", "FigaroCore");
        _assertCode(
            s.attestation,
            "AttestationCoordinator.sol:AttestationCoordinator",
            abi.encode(s.core),
            "AttestationCoordinator"
        );
        // A stack deployed with no swap router holds no swap coordinator, and
        // its test asserts that address is zero.
        if (s.swapCoordinator != address(0)) {
            _assertCode(
                s.swapCoordinator,
                "WitnessSwapAndCommitCoordinator.sol:WitnessSwapAndCommitCoordinator",
                abi.encode(s.core, s.permit2, s.router),
                "WitnessSwapAndCommitCoordinator"
            );
        }
        _assertCode(s.keys, "KeyRegistry.sol:KeyRegistry", abi.encode(e.designerStake), "KeyRegistry");
        _assertCode(
            s.members, "MembersRegistry.sol:MembersRegistry", abi.encode(e.memberStake, e.cooldown), "MembersRegistry"
        );
        _assertPairCode(s, e.sp1Verifier, e.vkey, e.genesis);
        _assertCode(s.florin, "FlorinToken.sol:FlorinToken", "", "FlorinToken");
        _assertCode(
            s.rpgfMinter,
            "RpgfMinter.sol:RpgfMinter",
            abi.encode(s.florin, s.usageCounter, s.members, s.keys, RPGF_CAP, RELEASE_DIVISOR),
            "RpgfMinter"
        );
    }

    function _assertPairCode(Stack memory s, address sp1Verifier, bytes32 vkey, uint256 genesis) internal {
        _assertCode(
            s.usageCounter,
            "UsageCounter.sol:UsageCounter",
            abi.encode(s.core, s.members, s.keys, s.batchVerifier, uint64(SEASONING), uint64(genesis), uint64(PERIOD)),
            "UsageCounter"
        );
        _assertCode(
            s.batchVerifier,
            "FigaroBatchVerifier.sol:FigaroBatchVerifier",
            abi.encode(sp1Verifier, vkey, s.usageCounter),
            "FigaroBatchVerifier"
        );
    }

    /// @dev Deploys `artifact` again at `at`, from the deployer, with `args`,
    ///      in a snapshot, and requires the runtime code to equal what the
    ///      script left there. The address is the same, so an immutable that
    ///      caches `address(this)` (an EIP-712 domain) agrees; the sender is
    ///      the same, so one that stores `msg.sender` (the florin's deployer)
    ///      agrees too.
    function _assertCode(address at, string memory artifact, bytes memory args, string memory label) internal {
        bytes32 got = at.codehash;
        assertTrue(at.code.length != 0, string.concat(label, ": no code"));
        uint256 snap = vm.snapshotState();
        vm.startPrank(DEPLOYER);
        deployCodeTo(artifact, args, at);
        vm.stopPrank();
        bytes32 want = at.codehash;
        vm.revertToState(snap);
        assertEq(got, want, string.concat(label, ": code or constructor arguments differ"));
    }
}
