// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Vm} from "forge-std/Vm.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";

/// @notice The domain a signing test reads from the contract it signs for.
///         `FigaroCore` exposes `DOMAIN_SEPARATOR()`; the batch verifier and
///         every other OpenZeppelin `EIP712` contract expose `eip712Domain()`.
interface IEip712Domain {
    function eip712Domain()
        external
        view
        returns (
            bytes1 fields,
            string memory name,
            string memory version,
            uint256 chainId,
            address verifyingContract,
            bytes32 salt,
            uint256[] memory extensions
        );
}

interface IDomainSeparator {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @notice The one home of the tests' EIP-712 signing. Every domain separator
///         is read from the contract the signature is for, never written out
///         here: a test that wrote the formula would agree with itself when
///         the contract's domain drifted. The written-out formula lives in one
///         test only, `Eip712ParityTest`, which pins it.
library SigningTestHelper {
    using CommitmentTypes for CommitmentTypes.Commitment;

    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    /// @dev The digest EIP-712 signs: `0x1901 ‖ domain ‖ structHash`.
    function typedDataHash(bytes32 domainSeparator, bytes32 structHash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
    }

    /// @dev A 65-byte `r ‖ s ‖ v` signature of `digest` by `key`.
    function sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    /// @dev A commitment signed under `domainSeparator`.
    function signCommitment(bytes32 domainSeparator, CommitmentTypes.Commitment memory c, uint256 key)
        internal
        pure
        returns (bytes memory)
    {
        return sign(key, typedDataHash(domainSeparator, c.hashStruct()));
    }

    /// @dev A commitment signed under the domain `target` itself reports
    ///      through `DOMAIN_SEPARATOR()` (`FigaroCore`, the coordinator's core).
    function signCommitment(address target, CommitmentTypes.Commitment memory c, uint256 key)
        internal
        view
        returns (bytes memory)
    {
        return signCommitment(IDomainSeparator(target).DOMAIN_SEPARATOR(), c, key);
    }

    /// @dev The domain separator of an OpenZeppelin `EIP712` contract that has
    ///      no `DOMAIN_SEPARATOR()` (the batch verifier), built from the name,
    ///      version, chain id and address the contract reports in
    ///      `eip712Domain()` (ERC-5267), so every value is the contract's.
    function domainOf(address target) internal view returns (bytes32) {
        (, string memory name, string memory version, uint256 chainId, address verifyingContract,,) =
            IEip712Domain(target).eip712Domain();
        return keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH, keccak256(bytes(name)), keccak256(bytes(version)), chainId, verifyingContract
            )
        );
    }

    /// @dev The Permit2 digest a party signs to fund a bond through the swap
    ///      coordinator `spender`: a `PermitWitnessTransferFrom` of `maxInput`
    ///      of `inputToken` carrying the coordinator's `SwapWitness` hash
    ///      `witness`, under the Permit2 domain `permit2Domain`.
    function permitWitnessDigest(
        bytes32 permit2Domain,
        address spender,
        bytes32 witness,
        address inputToken,
        uint256 maxInput,
        uint256 nonce,
        uint256 deadline
    ) internal pure returns (bytes32) {
        bytes32 typeHash = keccak256(
            abi.encodePacked(
                "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,",
                "SwapWitness witness)SwapWitness(address router,address inputToken,uint256 maxInput,bytes32 swapDataHash,bytes32 commitmentHash,uint8 role)TokenPermissions(address token,uint256 amount)"
            )
        );
        bytes32 tokenPermissionsHash =
            keccak256(abi.encode(keccak256("TokenPermissions(address token,uint256 amount)"), inputToken, maxInput));
        bytes32 structHash = keccak256(abi.encode(typeHash, tokenPermissionsHash, spender, nonce, deadline, witness));
        return typedDataHash(permit2Domain, structHash);
    }

    /// @dev The ids `FigaroCore` derives for `c` under `domainSeparator`: the
    ///      process id is the order's own for a later order and its EIP-712
    ///      digest for a first order; the order hash is
    ///      `keccak256(processId ‖ structHash)`.
    function orderIds(bytes32 domainSeparator, CommitmentTypes.Commitment memory c)
        internal
        pure
        returns (bytes32 processId, bytes32 orderHash)
    {
        bytes32 structHash = c.hashStruct();
        processId = c.processId == bytes32(0) ? typedDataHash(domainSeparator, structHash) : c.processId;
        orderHash = keccak256(abi.encodePacked(processId, structHash));
    }

    /// @dev The hash of the order `c` as an order of `processId`:
    ///      `keccak256(processId ‖ structHash)`, whatever process id `c`
    ///      itself names.
    function orderHashIn(bytes32 processId, CommitmentTypes.Commitment memory c) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(processId, c.hashStruct()));
    }

    /// @dev The digest a buyer's wallet code is asked about for a resolve on
    ///      the batch path: `ResolveProcess` over the process and the running
    ///      total of its listed orders.
    function resolveDigest(bytes32 domainSeparator, bytes32 processId, uint256 runningTotal)
        internal
        pure
        returns (bytes32)
    {
        return typedDataHash(
            domainSeparator,
            keccak256(
                abi.encode(keccak256("ResolveProcess(bytes32 processId,uint256 runningTotal)"), processId, runningTotal)
            )
        );
    }

    /// @dev The digest a party's wallet code is asked about for an attestation
    ///      on the batch path: `AttestSeller` for the order's seller,
    ///      `AttestBuyer` for its buyer, written apart from the verifier.
    function attestDigest(
        bytes32 domainSeparator,
        bool asSeller,
        bytes32 processId,
        bytes32 orderHash,
        bytes32 clauseId,
        uint8 stage,
        bytes32 contentRef
    ) internal pure returns (bytes32) {
        bytes32 structHash = asSeller
            ? keccak256(
                abi.encode(
                    keccak256("AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)"),
                    orderHash,
                    clauseId,
                    stage,
                    contentRef
                )
            )
            : keccak256(
                abi.encode(
                    keccak256(
                        "AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)"
                    ),
                    processId,
                    orderHash,
                    clauseId,
                    stage,
                    contentRef
                )
            );
        return typedDataHash(domainSeparator, structHash);
    }

    /// @dev The same digest for the order `c`, its ids derived under `domainSeparator`.
    function attestDigest(
        bytes32 domainSeparator,
        bool asSeller,
        CommitmentTypes.Commitment memory c,
        bytes32 clauseId,
        uint8 stage,
        bytes32 contentRef
    ) internal pure returns (bytes32) {
        (bytes32 processId, bytes32 orderHash) = orderIds(domainSeparator, c);
        return attestDigest(domainSeparator, asSeller, processId, orderHash, clauseId, stage, contentRef);
    }

    // ── Order lists ──────────────────────────────────────────────────

    /// @dev The order list of a process that holds `c` alone.
    function listOf(CommitmentTypes.Commitment memory c)
        internal
        pure
        returns (CommitmentTypes.Commitment[] memory list)
    {
        list = new CommitmentTypes.Commitment[](1);
        list[0] = c;
    }

    /// @dev The order list of a process that holds `a` and `b`.
    function listOf(CommitmentTypes.Commitment memory a, CommitmentTypes.Commitment memory b)
        internal
        pure
        returns (CommitmentTypes.Commitment[] memory list)
    {
        list = new CommitmentTypes.Commitment[](2);
        list[0] = a;
        list[1] = b;
    }

    // ── The operation stream's entries (`prover/lib/src/operation_stream.rs`) ──

    /// @dev The stream's 252-byte commitment.
    function packCommitment(CommitmentTypes.Commitment memory c) internal pure returns (bytes memory) {
        return abi.encodePacked(
            c.processId, c.buyer, c.seller, c.token, c.payment, c.runningTotal, c.checkoutHash, c.salt, c.commitDeadline
        );
    }

    /// @dev The commitments of `list`, packed one after another.
    function packCommitments(CommitmentTypes.Commitment[] memory list) internal pure returns (bytes memory packed) {
        for (uint256 i = 0; i < list.length; i++) {
            packed = bytes.concat(packed, packCommitment(list[i]));
        }
    }

    /// @dev A commit, `0x01`: the commitment and the two 65-byte signatures.
    function commitEntry(CommitmentTypes.Commitment memory c, bytes memory buyerSig, bytes memory sellerSig)
        internal
        pure
        returns (bytes memory)
    {
        return bytes.concat(hex"01", packCommitment(c), buyerSig, sellerSig);
    }

    /// @dev A signed resolve, `0x02`: processId, the buyer's signature,
    ///      count(2), and `count` packed commitments (`listed`).
    function signedResolveEntry(bytes32 processId, bytes memory signature, uint256 count, bytes memory listed)
        internal
        pure
        returns (bytes memory)
    {
        return bytes.concat(hex"02", processId, signature, bytes2(uint16(count)), listed);
    }

    /// @dev A resolve by the buyer's wallet code, `0x04`: processId, len(2),
    ///      authorization, count(2), and `count` packed commitments (`listed`).
    function walletResolveEntry(bytes32 processId, bytes memory authorization, uint256 count, bytes memory listed)
        internal
        pure
        returns (bytes memory)
    {
        return bytes.concat(
            hex"04", processId, bytes2(uint16(authorization.length)), authorization, bytes2(uint16(count)), listed
        );
    }

    /// @dev An attestation by a party's wallet code, `0x05`: role(1, 0 the
    ///      seller, 1 the buyer), the target commitment, clauseId, stage(1),
    ///      contentRef, len(2), authorization.
    function walletAttestEntry(
        uint8 role,
        CommitmentTypes.Commitment memory c,
        bytes32 clauseId,
        uint8 stage,
        bytes32 contentRef,
        bytes memory authorization
    ) internal pure returns (bytes memory) {
        return bytes.concat(
            hex"05",
            bytes1(role),
            packCommitment(c),
            clauseId,
            bytes1(stage),
            contentRef,
            bytes2(uint16(authorization.length)),
            authorization
        );
    }

    // ── Fixtures ─────────────────────────────────────────────────────

    /// @dev The first order of a process: the running total is its payment,
    ///      and its deadline an hour after this block.
    function rootOrder(
        address buyer,
        address seller,
        address token,
        uint256 payment,
        bytes32 checkoutHash,
        uint256 salt
    ) internal view returns (CommitmentTypes.Commitment memory) {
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

    /// @dev The commitment a JSON fixture holds at `at`. A number is read
    ///      whether the fixture writes it as a JSON number or as a decimal
    ///      string (a uint256 does not fit JSON's number).
    function commitmentAt(string memory json, string memory at)
        internal
        pure
        returns (CommitmentTypes.Commitment memory c)
    {
        c.processId = VM.parseJsonBytes32(json, string.concat(at, ".processId"));
        c.buyer = VM.parseJsonAddress(json, string.concat(at, ".buyer"));
        c.seller = VM.parseJsonAddress(json, string.concat(at, ".seller"));
        c.token = VM.parseJsonAddress(json, string.concat(at, ".token"));
        c.payment = VM.parseJsonUint(json, string.concat(at, ".payment"));
        c.runningTotal = VM.parseJsonUint(json, string.concat(at, ".runningTotal"));
        c.checkoutHash = VM.parseJsonBytes32(json, string.concat(at, ".checkoutHash"));
        c.salt = VM.parseJsonUint(json, string.concat(at, ".salt"));
        c.commitDeadline = VM.parseJsonUint(json, string.concat(at, ".commitDeadline"));
    }

    /// @dev Write `c`'s nine fields into the JSON object `key`, as the
    ///      harvested fixtures hold them: the commitment's own process id
    ///      under `commitmentProcessId` (a fixture's `processId` is the one
    ///      the Core derives), each number a decimal string. Returns the
    ///      object so far.
    function serializeCommitment(string memory key, CommitmentTypes.Commitment memory c)
        internal
        returns (string memory)
    {
        VM.serializeBytes32(key, "commitmentProcessId", c.processId);
        VM.serializeAddress(key, "buyer", c.buyer);
        VM.serializeAddress(key, "seller", c.seller);
        VM.serializeAddress(key, "token", c.token);
        VM.serializeString(key, "payment", VM.toString(c.payment));
        VM.serializeString(key, "runningTotal", VM.toString(c.runningTotal));
        VM.serializeBytes32(key, "checkoutHash", c.checkoutHash);
        VM.serializeString(key, "salt", VM.toString(c.salt));
        return VM.serializeString(key, "commitDeadline", VM.toString(c.commitDeadline));
    }
}
