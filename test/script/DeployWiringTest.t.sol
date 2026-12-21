// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {Deploy} from "script/Deploy.s.sol";
import {DeployPublicStack} from "script/DeployBase.s.sol";
import {DeployMainnet} from "script/DeployMainnet.s.sol";
import {DeploySepolia} from "script/DeploySepolia.s.sol";
import {DeployBatchVerifier} from "script/DeployBatchVerifier.s.sol";
import {DeploySwapCoordinator} from "script/DeploySwapCoordinator.s.sol";
import {MintTokensScript} from "script/MintTokens.s.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {AttestationCoordinator} from "src/core/attestation/AttestationCoordinator.sol";
import {WitnessSwapAndCommitCoordinator} from "src/composability/WitnessSwapAndCommitCoordinator.sol";
import {FigaroBatchVerifier} from "src/core/verifier/FigaroBatchVerifier.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import {MockERC20} from "src/mocks/MockERC20.sol";
import {MockWitnessPermit2} from "src/mocks/MockWitnessPermit2.sol";
import {MockSP1Verifier} from "src/mocks/MockSP1Verifier.sol";
import {MockTreasuryMultisig} from "src/mocks/MockTreasuryMultisig.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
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
    address batchVerifier;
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
        s.batchVerifier = address(_batchVerifier);
    }

    function token() external view returns (address) {
        return address(_token);
    }

    function permitToken() external view returns (address) {
        return address(_permitToken);
    }
}

/// @dev The same for the script both public networks share.
abstract contract PublicDeployHarness is DeployPublicStack {
    /// @dev `run` itself, for a sender and a key named here: forge's default sender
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
        s.batchVerifier = address(_batchVerifier);
    }
}

/// @dev The same for the mainnet script.
contract MainnetDeployHarness is DeployMainnet, PublicDeployHarness {
    /// @dev The script's deployment with its swap venue named here, since
    ///      vm.setEnv is process-global and the tests run in parallel: a test
    ///      cannot unset SWAP_ROUTER for itself alone. `run` reads the same
    ///      two values from the environment and calls the same function.
    function runWithVenue(address permit2, address router) external {
        _runWith(vm.envUint("PRIVATE_KEY"), permit2, router);
    }

    /// @dev Who signs, for a key and a sender (`DeployBase._signer`).
    function signer(uint256 key, address sender) external pure returns (uint256, address) {
        return _signer(key, sender);
    }

    /// @dev A key from its text (`DeployBase._keyFrom`).
    function keyFrom(string memory raw) external pure returns (uint256) {
        return _keyFrom(raw);
    }
}

/// @dev The same for the full Sepolia script, with the treasury address the
///      script read from DAO_WALLET.
contract SepoliaDeployHarness is DeploySepolia, PublicDeployHarness {
    function _logTreasury() internal override(DeployPublicStack, DeploySepolia) {
        DeploySepolia._logTreasury();
    }

    function _logTreasurySummary() internal view override(DeployPublicStack, DeploySepolia) {
        DeploySepolia._logTreasurySummary();
    }

    function daoTreasury() external view returns (address) {
        return _daoTreasury;
    }
}

/// @dev The same for the script that redeploys the batch verifier alone.
contract BatchVerifierDeployHarness is DeployBatchVerifier {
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
///         set of parameters stated below in literals:
///
///         1. Every parameter read back from the deployed contracts: the
///            stakes and the cooldown, the SP1 verifier and the program key,
///            and every address the coordinators hold.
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
    bytes32 internal constant DEV_VKEY = keccak256(abi.encodePacked("figaro-kernel-dev"));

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
    }

    struct PublicInputs {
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
        in_.dao = makeAddr("dao");
        in_.permit2 = address(new MockWitnessPermit2());
        in_.router = address(new SwapRouterShape());
        in_.gateway = address(new MockSP1Verifier());

        vm.setEnv("PRIVATE_KEY", vm.toString(DEPLOYER_KEY));
        vm.setEnv("DAO_WALLET", vm.toString(in_.dao));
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

    /// @dev Mainnet and Sepolia: one parameter set.
    function _publicExpected(PublicInputs memory in_) internal pure returns (Expected memory e) {
        e.designerStake = 0.05 ether;
        e.memberStake = 0.05 ether;
        e.cooldown = 28 days;
        e.sp1Verifier = in_.gateway;
        e.vkey = DEV_VKEY;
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
        // 11 MockDisperse, 12 MockSP1Verifier, 13 batch verifier,
        // 14 MockTreasuryMultisig, 15–54 the test-token mints to anvil[0..19].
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
        assertEq(s.batchVerifier, AT_13, "nonce 13: FigaroBatchVerifier");
        address treasury = AT_14;
        assertEq(vm.getNonce(DEPLOYER), 55, "devnet: 55 transactions");

        Expected memory e;
        // Devnet: 0.001 ETH stakes and no cooldown, for test wallets.
        e.designerStake = 0.001 ether;
        e.memberStake = 0.001 ether;
        e.cooldown = 0;
        // Devnet: a mock SP1 verifier, and the dev key.
        e.sp1Verifier = mockSp1;
        e.vkey = DEV_VKEY;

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

    /// @dev A public script's stack: its deployment order, every parameter and
    ///      every contract's code, for the Permit2 and the router it was given.
    function _assertPublicStack(PublicDeployHarness d, PublicInputs memory in_) internal returns (Stack memory s) {
        s = d.stack();
        s.permit2 = in_.permit2;
        s.router = in_.router;
        _assertPublicSequence(s);
        Expected memory e = _publicExpected(in_);
        _assertStack(s, e);
        _assertStackCode(s, e);
    }

    // ── Mainnet ──────────────────────────────────────────────────

    function test_mainnetDeploy_wiresEveryImmutable() public {
        PublicInputs memory in_ = _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY);

        _assertPublicStack(d, in_);
    }

    /// @dev On a chain with no swap router the script deploys no swap
    ///      coordinator and stands nothing in its place. Every other contract
    ///      is deployed in the same order, one nonce earlier, with the same
    ///      parameters and the same code.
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
        assertEq(s.batchVerifier, AT_4, "nonce 4: FigaroBatchVerifier");
        assertEq(vm.getNonce(DEPLOYER), 5, "the stack without a swap coordinator: 5 transactions");

        Expected memory e = _publicExpected(in_);
        _assertStack(s, e);
        _assertStackCode(s, e);
    }

    /// @dev With a router named, the script deploys the swap coordinator at
    ///      nonce 2, bound to the Core, Permit2 and the router it was given,
    ///      and the rest of the public sequence follows it.
    function test_mainnetDeploy_withASwapRouterDeploysTheSwapCoordinator() public {
        PublicInputs memory in_ = _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runWithVenue(in_.permit2, in_.router);

        _assertPublicStack(d, in_);
    }

    /// @dev The mainnet script's stack, used as a stranger would: a designer
    ///      lists a key, and a seller joins as a member, each at the stake the
    ///      script set; then one bonded order commits and resolves on the
    ///      script's Core. Read back above are the parameters; this is the
    ///      behavior they wire together.
    function test_mainnetDeploy_strangersListJoinAndTradeOnTheStack() public {
        _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY);
        Stack memory s = d.stack();
        address designer = makeAddr("designer");
        address seller = vm.addr(SELLER_KEY);

        vm.deal(designer, 0.05 ether);
        vm.prank(designer);
        KeyRegistry(s.keys).register{value: 0.05 ether}(LISTED_KIND, LISTED_KEY, "ipfs://design");
        (address registeredBy,,) = KeyRegistry(s.keys).standing(LISTED_KIND, LISTED_KEY);
        assertEq(registeredBy, designer, "the key is listed by its designer");
        vm.deal(seller, 0.05 ether);
        vm.prank(seller);
        MembersRegistry(s.members).register{value: 0.05 ether}("ipfs://seller");
        assertTrue(MembersRegistry(s.members).registered(seller), "the seller is a member");

        CommitmentTypes.Commitment memory c = _resolveOneOrder(s.core);
        assertEq(MockERC20(c.token).balanceOf(c.seller), 300 ether, "the seller was paid and its bond returned");
        assertEq(MockERC20(c.token).balanceOf(c.buyer), 100 ether, "the buyer holds what it did not pay");
        assertEq(MockERC20(c.token).balanceOf(s.core), 0, "the Core holds nothing");
    }

    bytes32 internal constant LISTED_KIND = keccak256("figaro:process-design");
    bytes32 internal constant LISTED_KEY = keccak256("a process design listed on the deployed stack");
    uint256 internal constant BUYER_KEY = 0xB0;
    uint256 internal constant SELLER_KEY = 0x51;

    /// @dev One bonded order of 100 on `core`, committed and resolved.
    function _resolveOneOrder(address core) internal returns (CommitmentTypes.Commitment memory c) {
        MockERC20 token = new MockERC20("Bond", "BND");
        address buyer = vm.addr(BUYER_KEY);
        address seller = vm.addr(SELLER_KEY);
        token.mint(buyer, 200 ether);
        token.mint(seller, 200 ether);
        vm.prank(buyer);
        token.approve(core, type(uint256).max);
        vm.prank(seller);
        token.approve(core, type(uint256).max);

        c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: 100 ether,
            runningTotal: 100 ether,
            checkoutHash: keccak256("the agreement"),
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
    ///      deployer's nonces, the same parameters and code. The device signs; the script holds no key.
    function test_mainnetDeploy_withNoKeyRunBroadcastsAsTheSenderAndDeploysTheSameStack() public {
        PublicInputs memory in_ = _publicInputs();
        MainnetDeployHarness d = new MainnetDeployHarness();
        d.runFrom(DEPLOYER, 0);

        _assertPublicStack(d, in_);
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
    ///      DAO_WALLET names.
    function test_sepoliaDeploy_isTheMainnetStackWithItsTreasuryNamed() public {
        PublicInputs memory in_ = _publicInputs();
        SepoliaDeployHarness d = new SepoliaDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY);

        _assertPublicStack(d, in_);

        assertEq(d.daoTreasury(), in_.dao, "the treasury is the address DAO_WALLET names");
        assertEq(in_.dao.code.length, 0, "the script deploys nothing at the treasury's address");
    }

    /// @dev Mainnet and Sepolia: 0 Core, 1 attestation, 2 coordinator,
    ///      3 the list of keys, 4 members, 5 batch verifier.
    function _assertPublicSequence(Stack memory s) internal view {
        assertEq(s.core, AT_0, "nonce 0: FigaroCore");
        assertEq(s.attestation, AT_1, "nonce 1: AttestationCoordinator");
        assertEq(s.swapCoordinator, AT_2, "nonce 2: WitnessSwapAndCommitCoordinator");
        assertEq(s.keys, AT_3, "nonce 3: KeyRegistry, the list of keys");
        assertEq(s.members, AT_4, "nonce 4: MembersRegistry");
        assertEq(s.batchVerifier, AT_5, "nonce 5: FigaroBatchVerifier");
        assertEq(vm.getNonce(DEPLOYER), 6, "public stack: 6 transactions");
    }

    // ── The batch verifier alone ─────────────────────────────────

    /// @dev The script that redeploys the batch verifier beside a live stack:
    ///      one transaction, bound to the SP1 verifier and the program key it
    ///      was given, on the genesis root. `runFrom` is called directly
    ///      (vm.setEnv is process-global and tests run in parallel).
    function test_batchVerifierDeploy_deploysTheBatchVerifierAlone() public {
        address sp1 = address(new MockSP1Verifier());
        bytes32 vkey = keccak256("redeploy-vkey");
        BatchVerifierDeployHarness d = new BatchVerifierDeployHarness();
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY, sp1, vkey);

        assertEq(d.batchVerifier(), AT_0, "nonce 0: FigaroBatchVerifier");
        assertEq(vm.getNonce(DEPLOYER), 1, "the batch verifier alone: 1 transaction");
        _assertVerifier(d.batchVerifier(), sp1, vkey);
        _assertVerifierCode(d.batchVerifier(), sp1, vkey);
    }

    /// @dev With no key, the script broadcasts as the sender forge names: the
    ///      verifier lands at that sender's next nonce.
    function test_batchVerifierDeploy_withNoKeyBroadcastsAsTheSender() public {
        address sp1 = address(new MockSP1Verifier());
        bytes32 vkey = keccak256("redeploy-vkey");
        BatchVerifierDeployHarness d = new BatchVerifierDeployHarness();
        uint64 nonce = vm.getNonce(address(this));
        d.runFrom(address(this), 0, sp1, vkey);

        assertEq(d.batchVerifier(), vm.computeCreateAddress(address(this), nonce), "the sender's next nonce");
        assertEq(vm.getNonce(address(this)), nonce + 1, "1 transaction from the sender");
        _assertVerifier(d.batchVerifier(), sp1, vkey);
    }

    /// @dev A verifier or a program key left at zero is refused before
    ///      anything is broadcast.
    function test_batchVerifierDeploy_refusesAZeroVerifierOrKey() public {
        address sp1 = address(new MockSP1Verifier());
        BatchVerifierDeployHarness d = new BatchVerifierDeployHarness();
        vm.expectRevert(bytes("SP1_VERIFIER not set"));
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY, address(0), keccak256("redeploy-vkey"));
        vm.expectRevert(bytes("SP1_PROGRAM_VKEY not set"));
        d.runFrom(DEFAULT_SENDER, DEPLOYER_KEY, sp1, bytes32(0));
        assertEq(vm.getNonce(DEPLOYER), 0, "nothing was broadcast");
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

        _assertVerifier(s.batchVerifier, e.sp1Verifier, e.vkey);
    }

    function _assertVerifier(address batchVerifier, address sp1Verifier, bytes32 vkey) internal view {
        FigaroBatchVerifier bv = FigaroBatchVerifier(batchVerifier);
        assertEq(address(bv.verifier()), sp1Verifier, "verifier -> SP1 verifier");
        assertEq(bv.programVKey(), vkey, "verifier -> program key");
        assertEq(bv.stateRoot(), _genesisRoot(), "derived genesis root");
        assertEq(bv.batchCount(), 0, "a fresh verifier");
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
        _assertVerifierCode(s.batchVerifier, e.sp1Verifier, e.vkey);
    }

    function _assertVerifierCode(address batchVerifier, address sp1Verifier, bytes32 vkey) internal {
        _assertCode(
            batchVerifier,
            "FigaroBatchVerifier.sol:FigaroBatchVerifier",
            abi.encode(sp1Verifier, vkey),
            "FigaroBatchVerifier"
        );
    }

    /// @dev Deploys `artifact` again at `at`, from the deployer, with `args`,
    ///      in a snapshot, and requires the runtime code to equal what the
    ///      script left there. The address is the same, so an immutable that
    ///      caches `address(this)` (an EIP-712 domain) agrees; the sender is
    ///      the same, so one that stores `msg.sender` agrees too.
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
