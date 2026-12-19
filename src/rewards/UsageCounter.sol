// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "src/core/kernel/CommitmentTypes.sol";
import {PROCESS_DESIGN_KIND} from "src/rewards/ProcessDesignKind.sol";

/// @notice The minimal FigaroCore surface this contract reads. Local-minimal binding
///         per the coordinator exemplar — never a vendored dependency.
interface IFigaroCore {
    /// @notice An order's status in the Core.
    /// @param orderHash The order's identity.
    /// @return 0 for an order never committed, 1 for a committed one, 2 for a resolved one.
    function orderStatus(bytes32 orderHash) external view returns (uint8);
    /// @notice The Core's EIP-712 domain separator, under which every order's identity is derived.
    /// @return The domain separator.
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @notice The one MembersRegistry field this contract reads: the block time
///         at which a member's present stake began, zero when it has none.
///         This contract applies it to the SELLER of each counted order.
interface IMemberStake {
    /// @notice `MembersRegistry.liveSince`.
    /// @param member The wallet asked about.
    /// @return The block time its present stake began, zero when it holds none.
    function liveSince(address member) external view returns (uint64);
}

/// @notice The fields this contract reads from the list of keys (`KeyRegistry.standing`),
///         under the process design kind: a process design's registrant, its registration
///         time and whether its stake was withdrawn. It never reads the content address,
///         so the length a registrant chose for it does not change the gas of a count.
interface IProcessStake {
    /// @notice `KeyRegistry.standing`.
    /// @param kind The entry's kind.
    /// @param key  The entry's key.
    /// @return registeredBy     The wallet that registered the entry, zero when none did.
    /// @return registeredAt     The block time of the registration, zero when never registered.
    /// @return depositWithdrawn Whether the registrant has withdrawn its stake.
    function standing(bytes32 kind, bytes32 key)
        external
        view
        returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn);
}

/// @title UsageCounter — each seller of each resolved process, counted once under one process design
/// @custom:security-contact figarosecurity@gmail.com
///
/// @notice Counts, on chain and when it happens, the sellers each process
///         design served: one count for each seller of each resolved process
///         that names it. Only process designs are counted: no clause and no
///         registered agreement has a count here. This exists because the
///         chain cannot look backwards: `FigaroCore` never calls the
///         registries and carries no usage, and contracts cannot read events,
///         so a use not recorded as it happens could only be reconstructed
///         later by trusting someone's claim about the past.
///
/// @dev    ONE PROCESS, ONE PROCESS DESIGN. A resolved process is attributed
///         to exactly one process design: the one named by the provenance
///         leaf of its FIRST order, the order whose signed `processId` field
///         is zero (its order hash is the process id). The buyer and that
///         order's seller both signed the leaf as part of `checkoutHash`. The
///         attribution is stored once (`processUse`), announced by
///         `ProcessAttributed`, and never changes. Every other order of the
///         process is matched by its signed `processId` and carries no proof.
///         The membership of an agreement in the process design's tree is
///         not proved: every process design's tree is public, so such a proof
///         would only check that the declared bytes agree with each other.
///
/// @dev    HOW A USE IS VERIFIED. Nobody is trusted. The direct path proves,
///         from data the chain holds, that the order is real and RESOLVED
///         (`core.orderStatus == 2`) and, for a first order, that the
///         provenance leaf naming the process design is committed under the
///         order's `checkoutHash`. A process resolved in a proved batch never
///         acquires FigaroCore status; the guest proves the same facts, and
///         `applyBatchAccrual` counts its sellers into the same tally through
///         the same gates and the same `_count`.
///
/// @dev    THE GATES, read at the count from live chain state, on both paths:
///         a period is open; the process design is registered, its stake not
///         withdrawn, and registered at least `seasoning` seconds ago; the
///         seller's member stake is live and began at least `seasoning`
///         seconds ago; the process does not already belong to an earlier
///         period; this seller of this process is not already counted.
///
/// @dev    THE TALLY. A process design's tally in a period is the number of
///         (process, seller) pairs counted under it there: a process of three
///         sellers is three counts, and one seller in three processes is three
///         counts. Nothing else enters it: no payment, no token, no count of
///         processes apart from their sellers, no count of distinct sellers.
///         The same pairs give the same total however they are split among
///         process designs. A period's total is the sum of its tallies.
///
/// @dev    PERIODS, BY ARITHMETIC. Period `p` runs from `genesis + p·L` to
///         `genesis + (p+1)·L`, for 256 periods. A count lands in the period
///         open when it is submitted, not when its process resolved. A
///         period's counts are final once it ends, so a consumer paying for
///         period `p` reads numbers that can no longer move. A process belongs
///         whole to the period in which its first seller was counted: once a
///         later period is open, a seller of it not yet counted adds nothing.
///
/// @dev    NO OWNER, NO ADMIN, NO PAUSE, NO PARAMETER THAT CHANGES. Recording
///         is permissionless. Nothing here can be revoked, re-weighted or
///         swept, and nothing is taken from any trade.
///
/// @dev DISCLAIMER: This contract is provided as-is, without warranty of any kind, express or implied. No liability is accepted for loss, damages, or bugs. Use at your own risk.
contract UsageCounter {
    // ── Composition (immutable) ─────────────────────────────────────

    IFigaroCore public immutable core;

    /// @notice MembersRegistry, read for the seller of each counted order.
    ///         A seller is counted only while its member stake is live and has
    ///         stood for the seasoning time.
    IMemberStake public immutable members;

    /// @notice The list of keys (`KeyRegistry`), read under `processDesignKind` for each
    ///         counted process design: it counts only while registered, its stake live, and
    ///         registered for the seasoning time. A key nobody staked under that kind, a key
    ///         listed under another kind included, is a self-chosen `bytes32` and earns nothing.
    IProcessStake public immutable processDesigns;

    /// @notice The kind this contract reads entries of (`ProcessDesignKind.sol`).
    bytes32 public constant processDesignKind = PROCESS_DESIGN_KIND;

    /// @notice `FigaroBatchVerifier` — the ONLY address that may hand this
    ///         contract a batch's uses: a proof-gated writer, not an owner.
    /// @dev    It may call `applyBatchAccrual` only with uses an SP1 proof
    ///         committed under an immutable verification key. It cannot choose
    ///         the uses, cannot pass any gate this contract reads, and cannot be
    ///         repointed; no setter exists. A batch-resolved order never
    ///         acquires FigaroCore status, so the facts the direct path proves
    ///         here are proved off chain by the guest (`docs/DESIGN_DECISIONS.md`
    ///         § 15).
    address public immutable batchVerifier;

    /// @notice The key of the agreement format's reserved PROVENANCE leaf,
    ///         `keccak256("figaro-agreement-provenance")`: the leaf whose
    ///         committed bytes name the registered agreement an order
    ///         instantiates and the process design it came from.
    /// @dev    A constant of the format, registered nowhere. Its committed bytes
    ///         are exactly `{"agreementHash":"0x<64 lowercase hex>","processDesignHash":"0x<64
    ///         lowercase hex>"}`, reproduced here from the two keys claimed.
    ///         Fixing the key as a constant stops a caller from passing a
    ///         clause whose committed bytes happen to name the two keys.
    bytes32 public constant provenanceLeaf = keccak256("figaro-agreement-provenance");

    /// @notice Seconds a seller's member stake and a process design's
    ///         registration must have stood, at the count, before they count.
    ///         Set at deploy.
    /// @dev    The registries hold each start time; this contract holds the
    ///         rule. A fabricator must then commit its wallets and
    ///         its process design publicly for this long before they earn.
    uint64 public immutable seasoning;

    /// @notice The start of period 0, in unix seconds.
    uint64 public immutable genesis;

    /// @notice The length of every period, in seconds.
    uint64 public immutable periodLength;

    /// @notice The number of periods: the period index is one byte.
    uint256 public constant PERIOD_COUNT = 256;

    // ── Accrual ─────────────────────────────────────────────────────

    /// @notice processDesignHash → period → the (process, seller) pairs
    ///         counted under it there: the ONE tally of a process design,
    ///         whichever path brought each count.
    mapping(bytes32 => mapping(uint8 => uint256)) public tallyOf;

    /// @notice period → the sum of every process design's tally in it. Final
    ///         once the period ends.
    mapping(uint8 => uint256) public totalTallyIn;

    /// @dev A process's attribution and its period. Two storage slots.
    struct ProcessUse {
        /// @dev The process design the process's first order names; zero
        ///      until attributed, and never changed once set.
        bytes32 processDesignHash;
        /// @dev Whether a seller of the process is already counted.
        bool counted;
        /// @dev The period its first counted seller landed in.
        uint8 period;
    }

    /// @notice processId → the process design it is attributed to, whether
    ///         a seller of it is already counted, and in which period.
    /// @dev    A process belongs to the period open when its first seller is
    ///         counted. While that period is open every further seller of the
    ///         process adds one count; once a later period is open, a seller
    ///         of it not yet counted adds nothing. A batch-resolved process's id
    ///         is derived under the verifier's EIP-712 domain and a direct one's
    ///         under `FigaroCore`'s, so the two paths never present one id.
    mapping(bytes32 => ProcessUse) public processUse;

    /// @notice processId → seller → already counted. A seller of a process
    ///         counts ONCE EVER, in whichever period and by whichever path it
    ///         is first presented.
    /// @dev    The seller is in the key so that the tally of a process is the
    ///         same whoever presents its orders and in whatever sequence. Not
    ///         per period: a resolved order stays resolved and its struct is
    ///         public, so a per-period key would let one trade count again in
    ///         every period, paying for recording gas instead of adoption.
    mapping(bytes32 => mapping(address => bool)) public sellerCounted;

    // ── Events ──────────────────────────────────────────────────────

    /// @notice A resolved process was attributed to a process design, once,
    ///         on either path. It is never attributed again.
    /// @param processId         The process.
    /// @param processDesignHash The process design its first order names.
    event ProcessAttributed(bytes32 indexed processId, bytes32 indexed processDesignHash);

    /// @notice One seller of one process counted under its process design,
    ///         on either path.
    /// @param processDesignHash  The process design the process is attributed to.
    /// @param period    The period the count landed in.
    /// @param processId The resolved process.
    /// @param seller    The counted order's seller.
    /// @param tally     The process design's tally in the period after this count.
    event UsageRecorded(
        bytes32 indexed processDesignHash,
        uint8 indexed period,
        bytes32 indexed processId,
        address seller,
        uint256 tally
    );

    // ── Errors ──────────────────────────────────────────────────────

    error ZeroAddress();
    error ZeroPeriodLength();
    /// @notice Before `genesis`, no period is open.
    error AccrualNotOpen();
    /// @notice After the last period, accrual is closed for good.
    error AccrualClosed();
    error UnknownOrder();
    error OrderNotResolved();
    error AlreadyCounted();
    error InvalidInclusionProof();
    /// @notice Only a process's first order (signed `processId` zero) names
    ///         its process design.
    error NotRootOrder();
    /// @notice The process has no attribution yet: its first order must be
    ///         recorded with its provenance proof first.
    error ProcessNotAttributed(bytes32 processId);
    /// @notice The process is already attributed to another process design.
    error AttributedElsewhere(bytes32 processId, bytes32 attributedTo);
    /// @notice The process design is not registered, or its stake was withdrawn.
    error ProcessDesignNotLive(bytes32 processDesignHash);
    /// @notice The process design was registered less than `seasoning` ago.
    error ProcessDesignNotSeasoned(bytes32 processDesignHash);
    /// @notice The seller holds no live member stake.
    error SellerNotStaked(address seller);
    /// @notice The seller's member stake began less than `seasoning` ago.
    error SellerNotSeasoned(address seller);
    error NotBatchVerifier();
    error PeriodMismatch(uint8 open, uint8 claimed);
    error ProvenanceLeafMismatch(bytes32 expected, bytes32 claimed);

    // ── Constructor ─────────────────────────────────────────────────

    /// @param _core            FigaroCore — the order-status and domain source.
    /// @param _members         MembersRegistry — the seller's stake and its start.
    /// @param _processDesigns  The process designs' `KeyRegistry` — the process design's stake and its registration time.
    /// @param _batchVerifier   FigaroBatchVerifier — the proof-gated writer of a
    ///                         batch's uses. The verifier needs this contract's
    ///                         address too, so the deploy predicts the verifier's
    ///                         address and deploys this contract first; the
    ///                         verifier's constructor refuses a wrong prediction.
    /// @param _seasoning       Seconds a stake and a registration must have stood.
    /// @param _genesis         The start of period 0, in unix seconds.
    /// @param _periodLength    The length of every period, in seconds, not zero.
    constructor(
        address _core,
        address _members,
        address _processDesigns,
        address _batchVerifier,
        uint64 _seasoning,
        uint64 _genesis,
        uint64 _periodLength
    ) {
        if (
            _core == address(0) || _members == address(0) || _processDesigns == address(0)
                || _batchVerifier == address(0)
        ) {
            revert ZeroAddress();
        }
        if (_periodLength == 0) revert ZeroPeriodLength();
        core = IFigaroCore(_core);
        members = IMemberStake(_members);
        processDesigns = IProcessStake(_processDesigns);
        batchVerifier = _batchVerifier;
        seasoning = _seasoning;
        genesis = _genesis;
        periodLength = _periodLength;
    }

    // ── Views ───────────────────────────────────────────────────────

    /// @notice Number of accrual periods: 256.
    /// @return 256.
    function periodCount() external pure returns (uint256) {
        return PERIOD_COUNT;
    }

    /// @notice The period now open for accrual. Reverts before `genesis`
    ///         (`AccrualNotOpen`) and after the last period (`AccrualClosed`).
    /// @return The open period's number, 0 to 255.
    function currentPeriod() public view returns (uint8) {
        if (block.timestamp < genesis) revert AccrualNotOpen();
        uint256 p = (block.timestamp - genesis) / periodLength;
        if (p >= PERIOD_COUNT) revert AccrualClosed();
        return uint8(p);
    }

    /// @notice The instant at which `period` ends, in unix seconds.
    /// @param period The period.
    /// @return That instant.
    function periodEnd(uint8 period) public view returns (uint256) {
        return uint256(genesis) + (uint256(period) + 1) * uint256(periodLength);
    }

    /// @notice Whether a period has ended, so its counts can no longer move.
    ///         A consumer paying out for a period requires this.
    /// @param period The period.
    /// @return True once the block time has reached the period's end.
    function periodClosed(uint8 period) external view returns (bool) {
        return block.timestamp >= periodEnd(period);
    }

    // ── Recording (permissionless) ──────────────────────────────────

    /// @notice Count one resolved order's seller under the process design its
    ///         process is attributed to. Anyone may call; the proof and the
    ///         chain's state are what is trusted, never the caller.
    ///
    ///         For a process's FIRST order (signed `processId` zero), pass the
    ///         registered agreement and the process design its provenance leaf
    ///         names, with the leaf's proof under `checkoutHash`: the call
    ///         attributes the process, once, then counts. For any other order,
    ///         or for a first order of a process already attributed, pass zero
    ///         for `processDesignHash` and no proof: the call counts under the
    ///         stored attribution, and `agreementHash` is not read.
    ///
    ///         When this call attributes the process and a gate then refuses
    ///         the count (a seller or a process design not yet seasoned, for
    ///         example), the attribution stands and the call does not revert;
    ///         the seller may be counted later with no proof. Otherwise a
    ///         refused gate reverts with its reason.
    ///
    /// @param order              The order's commitment struct, exactly as signed.
    /// @param agreementHash      The registered agreement the provenance leaf names.
    /// @param processDesignHash  The process design the provenance leaf names,
    ///                           or zero to count under the stored attribution.
    /// @param proof              Merkle proof of the provenance leaf against
    ///                           `order.checkoutHash`; empty when
    ///                           `processDesignHash` is zero.
    function recordUse(
        CommitmentTypes.Commitment calldata order,
        bytes32 agreementHash,
        bytes32 processDesignHash,
        bytes32[] calldata proof
    ) external {
        uint8 period = currentPeriod();
        bytes32 processId = _requireResolvedOrder(order);

        bytes32 design;
        bool attributedNow;
        if (processDesignHash != bytes32(0)) {
            if (order.processId != bytes32(0)) revert NotRootOrder();
            _requireProvenance(order.checkoutHash, agreementHash, processDesignHash, proof);
            (design, attributedNow) = _attribute(processId, processDesignHash);
            if (design != processDesignHash) revert AttributedElsewhere(processId, design);
        } else {
            design = processUse[processId].processDesignHash;
            if (design == bytes32(0)) revert ProcessNotAttributed(processId);
        }

        bytes memory refusal = _refusal(design, period, processId, order.seller);
        if (refusal.length != 0) {
            // The call changed something only if it attributed: keep that.
            if (attributedNow) return;
            // Revert with the refusal's bytes as they are: the error selector
            // and its arguments that `_refusal` encoded. The block only reads
            // that allocated `bytes` (its length word, then its data) and ends
            // the call, so it writes no memory and leaves none in use behind it:
            // memory-safe. Assembly, because Solidity has no statement that
            // reverts with error bytes already encoded.
            assembly ("memory-safe") {
                revert(add(refusal, 32), mload(refusal))
            }
        }
        _count(design, period, processId, order.seller);
    }

    /// @dev Require the reserved provenance leaf naming `agreementHash` and
    ///      `processDesignHash` under `checkoutHash`. The leaf's bytes are
    ///      fully determined by the two keys (canonical JSON, keys sorted), so
    ///      they are reproduced here, never supplied: a wrong key on either
    ///      side derives a leaf that is not in the tree.
    function _requireProvenance(
        bytes32 checkoutHash,
        bytes32 agreementHash,
        bytes32 processDesignHash,
        bytes32[] calldata proof
    ) internal pure {
        bytes memory expected = abi.encodePacked(
            '{"agreementHash":"',
            _toLowerHexString(agreementHash),
            '","processDesignHash":"',
            _toLowerHexString(processDesignHash),
            '"}'
        );
        bytes32 leaf = CommitmentTypes.clauseLeaf(provenanceLeaf, keccak256(expected));
        if (!MerkleProof.verify(proof, checkoutHash, leaf)) revert InvalidInclusionProof();
    }

    // ── Recording (batch path, proof-gated) ─────────────────────────

    /// @notice One use a proved batch carries: one seller of one resolved
    ///         batch-path process, and the process design its first order
    ///         names when the use is that order's. A use the gates pass is one
    ///         count.
    struct BatchUse {
        /// @dev Non-zero only for a use proved through the process's first
        ///      order, whose provenance leaf the guest proved names it. Zero
        ///      means "the stored attribution".
        bytes32 processDesignHash;
        /// @dev The process, its id derived under the verifier's EIP-712 domain.
        bytes32 processId;
        /// @dev The seller of the order the use was proved through.
        address seller;
    }

    /// @notice Count the uses an SP1 proof committed for one batch.
    ///
    /// @dev    WHAT THE PROOF ESTABLISHED, so it is not re-checked: every
    ///         use's order is real and RESOLVED in the batch path's state; a
    ///         use naming a process design was proved through the process's
    ///         first order and its provenance leaf; the process id and the
    ///         seller are the order's; no (process, seller) appears twice.
    ///         `FigaroBatchVerifier` has matched these uses against
    ///         `usageAccrualHash`.
    ///
    /// @dev    WHAT THE PROOF CANNOT SEE, checked here exactly as on the direct
    ///         path: the open period, the attribution already stored, and the
    ///         gates of `_refusal`. A use that fails one is SKIPPED, never
    ///         reverted, because this call runs inside `settleBatch` and a
    ///         revert would undo the batch's token resolution. A use naming a
    ///         process design attributes its process even when its count is
    ///         skipped, as on the direct path.
    ///
    /// @param period            The period the uses land in; must be the open
    ///                          one. A batch proved before a boundary and
    ///                          submitted after it is refused whole, and its
    ///                          uses may be proved again in a later batch.
    /// @param claimedProvenanceLeaf The provenance leaf key the guest proved
    ///                          first orders against; must be `provenanceLeaf`.
    /// @param uses              The batch's uses, one per (process, seller).
    function applyBatchAccrual(uint8 period, bytes32 claimedProvenanceLeaf, BatchUse[] calldata uses) external {
        if (msg.sender != batchVerifier) revert NotBatchVerifier();

        // An empty batch is a no-op, and must be: trade does not stop when
        // the reward does, so a batch with no uses lands after the last
        // period, when `currentPeriod()` reverts.
        if (uses.length == 0) return;

        uint8 open = currentPeriod();
        if (period != open) revert PeriodMismatch(open, period);
        if (claimedProvenanceLeaf != provenanceLeaf) {
            revert ProvenanceLeafMismatch(provenanceLeaf, claimedProvenanceLeaf);
        }

        for (uint256 i = 0; i < uses.length; ++i) {
            BatchUse calldata u = uses[i];
            bytes32 design;
            if (u.processDesignHash != bytes32(0)) {
                (design,) = _attribute(u.processId, u.processDesignHash);
                // A process already attributed elsewhere: this naming is a
                // second provenance leaf of its first order, and never counts.
                if (design != u.processDesignHash) continue;
            } else {
                design = processUse[u.processId].processDesignHash;
                if (design == bytes32(0)) continue;
            }
            if (_refusal(design, period, u.processId, u.seller).length != 0) continue;
            _count(design, period, u.processId, u.seller);
        }
    }

    // ── The shared gates and count ──────────────────────────────────

    /// @dev Attribute `processId` to `processDesignHash` unless it already
    ///      has an attribution. Returns the process design it is attributed
    ///      to after the call, and whether this call wrote it. Never changes
    ///      an attribution.
    function _attribute(bytes32 processId, bytes32 processDesignHash)
        internal
        returns (bytes32 attributedTo, bool attributedNow)
    {
        ProcessUse storage pu = processUse[processId];
        attributedTo = pu.processDesignHash;
        if (attributedTo != bytes32(0)) return (attributedTo, false);
        pu.processDesignHash = processDesignHash;
        emit ProcessAttributed(processId, processDesignHash);
        return (processDesignHash, true);
    }

    /// @dev The reward's gates for counting `seller` of `processId` under
    ///      `processDesignHash` in `period`, read from live chain state at the
    ///      count. Returns the encoded error of the first gate that refuses,
    ///      empty when every gate passes. Writes nothing.
    function _refusal(bytes32 processDesignHash, uint8 period, bytes32 processId, address seller)
        internal
        view
        returns (bytes memory)
    {
        // The process design: registered, its stake live, and seasoned.
        (address registeredBy, uint64 registeredAt, bool depositWithdrawn) =
            processDesigns.standing(PROCESS_DESIGN_KIND, processDesignHash);
        if (registeredBy == address(0) || registeredAt == 0 || depositWithdrawn) {
            return abi.encodeWithSelector(ProcessDesignNotLive.selector, processDesignHash);
        }
        if (uint256(registeredAt) + seasoning > block.timestamp) {
            return abi.encodeWithSelector(ProcessDesignNotSeasoned.selector, processDesignHash);
        }
        // The seller: a live member stake, standing for the seasoning time.
        // Withdrawing clears the start and a new stake restarts it, so a
        // stake counts only after standing unbroken for that time.
        uint64 since = members.liveSince(seller);
        if (since == 0) return abi.encodeWithSelector(SellerNotStaked.selector, seller);
        if (uint256(since) + seasoning > block.timestamp) {
            return abi.encodeWithSelector(SellerNotSeasoned.selector, seller);
        }
        // The process belongs whole to the period of its first counted seller.
        ProcessUse storage pu = processUse[processId];
        if (pu.counted && pu.period != period) return abi.encodeWithSelector(AlreadyCounted.selector);
        // Once ever per seller of a process.
        if (sellerCounted[processId][seller]) return abi.encodeWithSelector(AlreadyCounted.selector);
        return "";
    }

    /// @dev The count itself, the one path both routes take once the gates
    ///      have passed: the seller of the process is counted once ever, the
    ///      process takes the period if it has none yet, and the process
    ///      design's tally and the period's total each rise by one.
    function _count(bytes32 processDesignHash, uint8 period, bytes32 processId, address seller) internal {
        sellerCounted[processId][seller] = true;

        ProcessUse storage pu = processUse[processId];
        if (!pu.counted) {
            pu.counted = true;
            pu.period = period;
        }

        uint256 tally = tallyOf[processDesignHash][period] + 1;
        tallyOf[processDesignHash][period] = tally;
        totalTallyIn[period] += 1;

        emit UsageRecorded(processDesignHash, period, processId, seller, tally);
    }

    // ── Internals ───────────────────────────────────────────────────

    /// @dev 0x-prefixed lowercase hex of a bytes32: the canonical-JSON
    ///      rendering of a bytes32-hex field value.
    function _toLowerHexString(bytes32 value) private pure returns (bytes memory out) {
        bytes16 alphabet = 0x30313233343536373839616263646566; // "0123456789abcdef"
        out = new bytes(66);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i = 0; i < 32; i++) {
            out[2 + i * 2] = alphabet[uint8(value[i]) >> 4];
            out[3 + i * 2] = alphabet[uint8(value[i]) & 0x0f];
        }
    }

    /// @dev Recompute the order hash from the signed struct and require
    ///      FigaroCore to report it RESOLVED (status 2). Returns the process id.
    ///      `AttestationCoordinator._requireKnownCommitment` inverted: that
    ///      gate wants an open process, this one a resolved one.
    function _requireResolvedOrder(CommitmentTypes.Commitment calldata c) internal view returns (bytes32 processId) {
        bytes32 structHash = CommitmentTypes.hashStruct(c);
        processId = c.processId == bytes32(0)
            ? CommitmentTypes.rootProcessId(core.DOMAIN_SEPARATOR(), structHash)
            : c.processId;
        bytes32 orderHash = CommitmentTypes.orderHashOf(processId, structHash);

        uint8 status = core.orderStatus(orderHash);
        if (status == 0) revert UnknownOrder();
        if (status != 2) revert OrderNotResolved();
    }
}
