// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "src/core/kernel/CommitmentTypes.sol";

/// @notice The minimal FigaroCore surface this contract reads. Local-minimal binding
///         per the coordinator exemplar — never a vendored dependency.
interface IFigaroCore {
    function orderStatus(bytes32 orderHash) external view returns (uint8);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @notice The one MembersRegistry field this contract reads: the block time
///         at which a member's present stake began, zero when it has none.
///         This contract applies it to the SELLER of each counted order.
interface IMemberStake {
    function liveSince(address member) external view returns (uint64);
}

/// @notice The ProcessRegistry field this contract reads: a process design's
///         registrant, its registration time and whether its stake was
///         withdrawn.
interface IProcessStake {
    function bindings(bytes32 processDesignHash)
        external
        view
        returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn, string memory contentURI);
}

/// @title UsageCounter — each resolved process, counted once as one use of one process design
/// @custom:security-contact figarosecurity@gmail.com
/// @custom:audit-status UNAUDITED — This contract has not been reviewed by an independent security auditor.
///
/// @notice Counts, on chain and when it happens, the resolved processes each
///         process design was run as, and the distinct sellers who took part
///         in them. Only process designs are counted: no clause and no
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
///         `applyBatchAccrual` counts its uses into the same tally through the
///         same gates and the same `_count`.
///
/// @dev    THE GATES, read at the count from live chain state, on both paths:
///         a period is open; the process design is registered, its stake not
///         withdrawn, and registered at least `seasoning` seconds ago; the
///         seller's member stake is live and began at least `seasoning`
///         seconds ago; the process is not already a use in an earlier
///         period; this seller of this process is not already counted.
///
/// @dev    PERIODS, BY ARITHMETIC. Period `p` runs from `genesis + p·L` to
///         `genesis + (p+1)·L`, for 256 periods. A period's counts are final
///         once it ends, so a consumer paying for period `p` reads numbers
///         that can no longer move. A process belongs whole to the period in
///         which its first seller was counted.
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
    ///         A seller adds to a process design's breadth only while its
    ///         member stake is live and has stood for the seasoning time, so
    ///         every unit of breadth costs one stake held for that long.
    IMemberStake public immutable members;

    /// @notice ProcessRegistry, read for each counted process design: it
    ///         counts only while registered, its stake live, and registered
    ///         for the seasoning time. A process design key nobody staked is
    ///         a self-chosen `bytes32` and earns nothing.
    IProcessStake public immutable processDesigns;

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

    /// @notice The minimum-support floor: a process design scores ZERO in a
    ///         period until at least this many distinct live, seasoned sellers
    ///         have been counted under it there. Counting is unaffected below
    ///         the floor; the score springs to its full value when the floor
    ///         is crossed. Set at deploy.
    uint64 public immutable minSellers;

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

    struct Accrual {
        /// @dev The uses: resolved processes attributed to this process
        ///      design, counted in this period.
        uint64 c;
        /// @dev Distinct live, seasoned sellers counted under this process
        ///      design in this period. Every seller of a counted process may
        ///      add to it, so `d` may exceed `c`; it is zero where `c` is.
        uint64 d;
        /// @dev `icbrt(c * d^2 * 1e18)`, zero below the floor, cached so the
        ///      period total moves by a delta on every count.
        uint256 score;
    }

    /// @notice processDesignHash → period → accrual: the ONE tally of a
    ///         process design, whichever path brought each use.
    mapping(bytes32 => mapping(uint8 => Accrual)) public accrualOf;

    /// @notice period → summed score of every process design in it. Final
    ///         once the period ends.
    mapping(uint8 => uint256) public totalScoreIn;

    /// @dev A process's attribution and its use. Two storage slots.
    struct ProcessUse {
        /// @dev The process design the process's first order names; zero
        ///      until attributed, and never changed once set.
        bytes32 processDesignHash;
        /// @dev Whether the process is already a use of it.
        bool counted;
        /// @dev The period that use landed in.
        uint8 period;
    }

    /// @notice processId → the process design it is attributed to, whether
    ///         it is already a use of it, and in which period.
    /// @dev    A process is ONE use of its process design, counted in the
    ///         period open when its first seller is counted. While that
    ///         period is open every further seller of the process adds
    ///         breadth and no use; once a later period is open, a seller of
    ///         it not yet counted adds nothing. A batch-resolved process's id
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

    /// @notice processDesignHash → period → seller → already counted in the
    ///         breadth of that period. Its only job is `d`.
    /// @dev    Breadth counts distinct staked sellers, never (buyer, seller)
    ///         pairs: n units of breadth cost n live, seasoned stakes, exactly
    ///         linear. No scoring function can tell a fabricated counterparty
    ///         from a genuine one, so the score weights only what a stake priced.
    mapping(bytes32 => mapping(uint8 => mapping(address => bool))) public sellerSeen;

    // ── Events ──────────────────────────────────────────────────────

    /// @notice A resolved process was attributed to a process design, once,
    ///         on either path. It is never attributed again.
    event ProcessAttributed(bytes32 indexed processId, bytes32 indexed processDesignHash);

    /// @notice One seller of one process counted under its process design,
    ///         on either path.
    /// @param processDesignHash  The process design the process is attributed to.
    /// @param period    The period the count landed in.
    /// @param processId The resolved process.
    /// @param seller    The counted order's seller.
    /// @param c         The process design's uses in the period after this count.
    /// @param d         Its distinct sellers in the period after this count.
    /// @param score     Its score in the period after this count.
    event UsageRecorded(
        bytes32 indexed processDesignHash,
        uint8 indexed period,
        bytes32 indexed processId,
        address seller,
        uint64 c,
        uint64 d,
        uint256 score
    );

    // ── Errors ──────────────────────────────────────────────────────

    error ZeroAddress();
    error ZeroMinSellers();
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
    /// @param _processDesigns  ProcessRegistry — the process design's stake and its registration time.
    /// @param _batchVerifier   FigaroBatchVerifier — the proof-gated writer of a
    ///                         batch's uses. The verifier needs this contract's
    ///                         address too, so the deploy predicts the verifier's
    ///                         address and deploys this contract first; the
    ///                         verifier's constructor refuses a wrong prediction.
    /// @param _minSellers      The minimum-support floor, at least 1 (1 disables it).
    /// @param _seasoning       Seconds a stake and a registration must have stood.
    /// @param _genesis         The start of period 0, in unix seconds.
    /// @param _periodLength    The length of every period, in seconds, not zero.
    constructor(
        address _core,
        address _members,
        address _processDesigns,
        address _batchVerifier,
        uint64 _minSellers,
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
        if (_minSellers == 0) revert ZeroMinSellers();
        if (_periodLength == 0) revert ZeroPeriodLength();
        core = IFigaroCore(_core);
        members = IMemberStake(_members);
        processDesigns = IProcessStake(_processDesigns);
        batchVerifier = _batchVerifier;
        minSellers = _minSellers;
        seasoning = _seasoning;
        genesis = _genesis;
        periodLength = _periodLength;
    }

    // ── Views ───────────────────────────────────────────────────────

    /// @notice Number of accrual periods: 256.
    function periodCount() external pure returns (uint256) {
        return PERIOD_COUNT;
    }

    /// @notice The period now open for accrual. Reverts before `genesis`
    ///         (`AccrualNotOpen`) and after the last period (`AccrualClosed`).
    function currentPeriod() public view returns (uint8) {
        if (block.timestamp < genesis) revert AccrualNotOpen();
        uint256 p = (block.timestamp - genesis) / periodLength;
        if (p >= PERIOD_COUNT) revert AccrualClosed();
        return uint8(p);
    }

    /// @notice The instant at which `period` ends, in unix seconds.
    function periodEnd(uint8 period) public view returns (uint256) {
        return uint256(genesis) + (uint256(period) + 1) * uint256(periodLength);
    }

    /// @notice Whether a period has ended, so its counts can no longer move.
    ///         A consumer paying out for a period requires this.
    function periodClosed(uint8 period) external view returns (bool) {
        return block.timestamp >= periodEnd(period);
    }

    /// @notice A process design's score for a period: the one tally's,
    ///         whichever path each use took. A reward consumer divides it by
    ///         `totalScoreIn`.
    function scoreOf(bytes32 processDesignHash, uint8 period) external view returns (uint256) {
        return accrualOf[processDesignHash][period].score;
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
            assembly {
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
    ///         names when the use is that order's.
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
        (address registeredBy, uint64 registeredAt, bool depositWithdrawn,) = processDesigns.bindings(processDesignHash);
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
    ///      have passed: the seller is counted, the process becomes a use if
    ///      it is not one yet, and the first count of the seller under the
    ///      process design in the period adds breadth.
    function _count(bytes32 processDesignHash, uint8 period, bytes32 processId, address seller) internal {
        bool firstSeller = !sellerSeen[processDesignHash][period][seller];
        sellerCounted[processId][seller] = true;
        if (firstSeller) sellerSeen[processDesignHash][period][seller] = true;

        ProcessUse storage pu = processUse[processId];
        bool newUse = !pu.counted;
        if (newUse) {
            pu.counted = true;
            pu.period = period;
        }

        Accrual storage a = accrualOf[processDesignHash][period];
        unchecked {
            if (newUse) a.c += 1;
            if (firstSeller) a.d += 1;
        }

        uint256 previous = a.score;
        uint256 updated = _score(a.c, a.d);
        a.score = updated;
        // The running total moves by the delta, never a sum.
        totalScoreIn[period] = totalScoreIn[period] + updated - previous;

        emit UsageRecorded(processDesignHash, period, processId, seller, a.c, a.d, updated);
    }

    // ── Scoring ─────────────────────────────────────────────────────

    /// @notice `icbrt(c * d^2 * 1e18)`: breadth weighted twice as heavily as
    ///         volume, ZERO below the floor (`d < minSellers`).
    /// @dev    Value traded is deliberately not a term: the adoption signal is
    ///         the same per staked seller whatever the amounts. The floor sits
    ///         here, not in `_count`, so counting below it is never refused,
    ///         only unscored until support arrives.
    function _score(uint64 c, uint64 d) internal view returns (uint256) {
        if (c == 0 || d < minSellers) return 0;
        return icbrt(uint256(c) * uint256(d) * uint256(d) * 1e18);
    }

    /// @notice The largest x whose cube fits a uint256, floor(cbrt(2^256 - 1)),
    ///         so `mid * mid * mid` below never overflows.
    uint256 internal constant CUBE_MAX = 48740834812604276470692694;

    /// @notice Floor integer cube root. Mirrors the SDK's `icbrt` so the on-chain
    ///         score and any off-chain recompute agree exactly.
    function icbrt(uint256 n) public pure returns (uint256) {
        if (n < 8) return n > 0 ? 1 : 0;
        uint256 lo = 1;
        uint256 hi = n < CUBE_MAX ? n : CUBE_MAX;
        while (lo < hi) {
            uint256 mid = (lo + hi + 1) >> 1;
            if (mid * mid * mid <= n) {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        return lo;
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
        processId = c.processId == bytes32(0)
            ? keccak256(abi.encodePacked("\x19\x01", core.DOMAIN_SEPARATOR(), CommitmentTypes.hashStruct(c)))
            : c.processId;

        bytes32 orderHash = keccak256(abi.encodePacked(processId, CommitmentTypes.hashStruct(c)));

        uint8 status = core.orderStatus(orderHash);
        if (status == 0) revert UnknownOrder();
        if (status != 2) revert OrderNotResolved();
    }
}
