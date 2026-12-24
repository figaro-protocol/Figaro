// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {BatchHashes} from "test/helpers/BatchHashes.sol";
import {FigaroBatchVerifier} from "src/core/verifier/FigaroBatchVerifier.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import {MockSP1Verifier} from "src/mocks/MockSP1Verifier.sol";
import {MockERC20} from "src/mocks/MockERC20.sol";
import {MockERC1271Wallet} from "src/mocks/MockERC1271Wallet.sol";
import {FigaroBatchVerifierFixture} from "test/core/verifier/FigaroBatchVerifierTest.t.sol";

/// A contract that does call a registry's register function: the control that
/// shows the recording below catches such a call.
contract CallsRegister {
    function go(address registry) external payable {
        KeyRegistry(registry).register{value: msg.value}(keccak256("figaro:clause"), bytes32(uint256(1)), "ipfs://x");
    }
}

/// "Registering never enters a batch" on the contract side, proved by what a
/// batch does and not by how the code is compiled. A real batch runs through
/// `settleBatch` (a deposit leg, a payout leg, an attestation of a clause key no
/// registry holds, and a resolution) under Foundry's state-diff recording, which
/// lists every call made during it. The test reads that list: no one calls a
/// write function of either registry (the list of keys, the members registry), and the verifier itself makes
/// no call at all, read or write, to any of them. The operation stream's own
/// tags are the proof program's side (not tested here).
contract BatchVerifierNeverRegistersTest is FigaroBatchVerifierFixture {
    bytes32 constant CLAUSE_KEY = keccak256("a clause no registry holds");

    MembersRegistry members;

    address depositor = address(0xDE9);

    function setUp() public override {
        super.setUp();
        members = new MembersRegistry(0, 0);
        token.mint(depositor, 1_000 ether);
        vm.prank(depositor);
        token.approve(address(verifier), type(uint256).max);
    }

    /// Every write function of the two registries, the list of keys and the
    /// members registry: the signature of each.
    function _writes() internal pure returns (bytes4[6] memory sels) {
        sels = [
            KeyRegistry.register.selector,
            KeyRegistry.withdrawDeposit.selector,
            MembersRegistry.register.selector,
            MembersRegistry.updateProfile.selector,
            MembersRegistry.requestWithdrawal.selector,
            MembersRegistry.withdraw.selector
        ];
    }

    function _selectorOf(bytes memory data) internal pure returns (bytes4 sel) {
        if (data.length >= 4) {
            sel = bytes4(data[0]) | (bytes4(data[1]) >> 8) | (bytes4(data[2]) >> 16) | (bytes4(data[3]) >> 24);
        }
    }

    function _isCall(VmSafe.AccountAccessKind k) internal pure returns (bool) {
        return k == VmSafe.AccountAccessKind.Call || k == VmSafe.AccountAccessKind.StaticCall
            || k == VmSafe.AccountAccessKind.DelegateCall || k == VmSafe.AccountAccessKind.CallCode;
    }

    /// How many recorded calls, made by `caller` (any caller when zero) to `target`
    /// (any target when zero), carry `sel` (any selector when zero).
    function _count(VmSafe.AccountAccess[] memory log, address caller, address target, bytes4 sel)
        internal
        pure
        returns (uint256 n)
    {
        for (uint256 i = 0; i < log.length; i++) {
            VmSafe.AccountAccess memory a = log[i];
            if (!_isCall(a.kind)) continue;
            if (caller != address(0) && a.accessor != caller) continue;
            if (target != address(0) && a.account != target) continue;
            if (sel != bytes4(0) && _selectorOf(a.data) != sel) continue;
            n++;
        }
    }

    /// Calls in the log, by anyone, to any registry in `regs`, carrying a write selector.
    function _registryWrites(VmSafe.AccountAccess[] memory log, address[2] memory regs)
        internal
        pure
        returns (uint256 n)
    {
        bytes4[6] memory sels = _writes();
        for (uint256 r = 0; r < regs.length; r++) {
            for (uint256 s = 0; s < sels.length; s++) {
                n += _count(log, address(0), regs[r], sels[s]);
            }
        }
    }

    function _registries() internal view returns (address[2] memory) {
        return [address(registry), address(members)];
    }

    /// Run one batch: a deposit leg, the resolution's payout legs, an attestation
    /// of an unregistered clause key, and a resolve entry; return the recorded calls.
    function _runBatchRecorded() internal returns (VmSafe.AccountAccess[] memory log) {
        bytes memory authorization = bytes("guardian-approval");
        vm.etch(buyer, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(buyer).approve(_walletDigest(), authorization);

        FigaroBatchVerifier.NetPosition[] memory payouts = _walletPositions();
        FigaroBatchVerifier.NetPosition[] memory positions = new FigaroBatchVerifier.NetPosition[](3);
        positions[0] = FigaroBatchVerifier.NetPosition(address(token), depositor, 200 ether, 0);
        (positions[1], positions[2]) = (payouts[0], payouts[1]);

        FigaroBatchVerifier.AttestationData[] memory atts = new FigaroBatchVerifier.AttestationData[](1);
        atts[0] = FigaroBatchVerifier.AttestationData(
            keccak256("order"), WALLET_PROCESS, seller, CLAUSE_KEY, 0, keccak256("content")
        );
        FigaroBatchVerifier.BatchEventData memory events = FigaroBatchVerifier.BatchEventData(atts);

        bytes memory operations = _walletEntry(authorization);
        bytes memory pv = _pvWithOperations(positions, events, keccak256("never-registers-root"), operations);

        vm.startStateDiffRecording();
        verifier.settleBatch(hex"", pv, positions, events, operations);
        log = vm.stopAndReturnStateDiff();
        assertEq(verifier.stateRoot(), keccak256("never-registers-root"), "the batch lands");
    }

    function test_aBatchMakesNoCallToARegistrysWriteFunction() public {
        VmSafe.AccountAccess[] memory log = _runBatchRecorded();
        assertGt(_count(log, address(verifier), address(0), bytes4(0)), 0, "the recording sees the verifier's calls");
        assertEq(_registryWrites(log, _registries()), 0, "no call to a registry's write function, by anyone");
    }

    function test_theVerifierMakesNoCallToAnyRegistryReadOrWrite() public {
        VmSafe.AccountAccess[] memory log = _runBatchRecorded();
        address v = address(verifier);
        assertGt(_count(log, v, address(0), bytes4(0)), 0, "the recording sees the verifier's calls");
        assertEq(verifier.batchCount(), 1, "the batch attested an unregistered clause key and landed");
        assertEq(_count(log, v, address(registry), bytes4(0)), 0, "no call to the list of keys");
        assertEq(_count(log, v, address(members), bytes4(0)), 0, "no call to the members registry");
    }

    function test_theRecordingCatchesAContractThatDoesCallRegister() public {
        CallsRegister caller = new CallsRegister();
        vm.deal(address(this), 1 ether);
        vm.startStateDiffRecording();
        caller.go{value: DEPOSIT}(address(registry));
        VmSafe.AccountAccess[] memory log = vm.stopAndReturnStateDiff();
        assertEq(
            _count(log, address(caller), address(registry), KeyRegistry.register.selector),
            1,
            "the recording sees the caller's register"
        );
        assertEq(_registryWrites(log, _registries()), 1, "the registry-write count is not zero for a writer");
    }
}
