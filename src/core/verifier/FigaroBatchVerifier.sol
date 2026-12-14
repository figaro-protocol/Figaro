// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "src/core/verifier/ISP1Verifier.sol";
import "src/core/kernel/CommitmentTypes.sol";

/// @notice Minimal UsageCounter surface the verifier writes — the RPGF
///         bridge. Local-minimal binding per the coordinator exemplar,
///         never a vendored dependency; the struct is re-declared here
///         for the same reason the interface is.
interface IUsageCounter {
    struct BatchUse {
        bytes32 processDesignHash;
        bytes32 processId;
        address seller;
    }

    /// @notice Count a batch's uses. Only the verifier the counter names may call.
    /// @param period                The usage period the proof applied the claims under.
    /// @param claimedProvenanceLeaf The key of the reserved provenance leaf the proof read.
    /// @param uses                  One entry for each seller to count.
    function applyBatchAccrual(uint8 period, bytes32 claimedProvenanceLeaf, BatchUse[] calldata uses) external;
    /// @notice The one batch verifier the counter accepts counts from.
    /// @return That verifier's address.
    function batchVerifier() external view returns (address);
}

/// @title FigaroBatchVerifier — Resolves batched Figaro operations via SP1 proof
/// @custom:security-contact figarosecurity@gmail.com
/// @notice Accepts a zero-knowledge proof that a batch of protocol operations
///         (commits, resolves, attestations) produces a valid state transition.
///         The contract verifies the proof, reconciles net token positions,
///         re-emits protocol-compatible attestation events, and advances the
///         state root. Registry writes are NOT batched: each is a
///         registration the registering wallet sends itself, with a stake in
///         the chain's own currency, on the direct path.
/// @dev DISCLAIMER: This contract is provided as-is, without warranty of any kind, express or implied. No liability is accepted for loss, damages, or bugs. Use at your own risk.
///
///         The Core's philosophy: no owner, no fee, no upgrade path. If the program
///         changes, deploy a new verifier.
///
///         A batched attestation binds what `AttestationCoordinator` binds on
///         the direct path: the attesting party, an open order, the leaf's
///         inclusion under the signed `checkoutHash`, and the `contentRef`.
///         The guest reads no clause, no spec and no content, and this
///         contract reads no registry: a clause nobody has seen is attested
///         through a batch with no change to the program or to this contract,
///         and a reader checks a disclosed content against the spec its clause
///         key names, as on the direct path.
///
///         RPGF: a batch-resolved process never acquires FigaroCore status,
///         so `UsageCounter`'s direct path — which requires
///         `FigaroCore.orderStatus == RESOLVED` — can never see batched
///         trade. Without a bridge the 600M would measure a shrinking
///         fraction of real adoption exactly as the protocol scales, so
///         this contract carries the uses across: the guest proves each
///         use — a seller of a resolved process and, for the process's
///         first order, the process design its provenance leaf names —
///         and the counter counts every use into the same tally a direct
///         call feeds. The gates the proof cannot see (open period, the
///         attribution already stored, the seller's and the process
///         design's live and seasoned stakes, a seller already counted)
///         are the counter's own and are checked there, not here.
///
///         Public values (ABI-encoded, 9 × 32-byte words):
///           0: prevStateRoot     (bytes32)
///           1: newStateRoot      (bytes32)
///           2: chainId           (uint64, left-padded to 32 bytes)
///           3: verifyingContract (address, left-padded to 32 bytes)
///           4: tokenOpsHash      (bytes32)
///           5: attestationEventsHash (bytes32)
///           6: usageAccrualHash  (bytes32)
///           7: blockTimestamp    (uint64, left-padded to 32 bytes)
///           8: operationsHash    (bytes32) — keccak256 of the batch's operation
///              stream: every commit and resolve the batch applied, whole,
///              every attestation authorized by a party's wallet code, and
///              every usage claim. `settleBatch` takes the stream as calldata
///              and refuses a batch whose bytes do not hash to this word, so a
///              batch cannot land without publishing, in its own transaction,
///              the signed operations behind its root; with the `usage`
///              argument's period and provenance leaf and the public values'
///              chain binding and clock, they rebuild the state behind it.
///
///         A resolve comes in two forms, as `FigaroCore.resolveProcess`'s
///         `msg.sender == rootBuyer` admits the buyer's key and any code the
///         buyer's wallet installed while it held the key. The first, the
///         buyer's ECDSA signature, the guest recovers. The second, bytes the
///         buyer's own account code validates (ERC-1271), the guest cannot
///         check: it applies the resolve on the process, the value and the
///         order list alone and publishes the bytes in the stream's `0x04`
///         entry. `settleBatch` reads the entry, derives the
///         `ResolveProcess(processId, runningTotal)` digest under this
///         contract's domain, requires the buyer's account to have code, and
///         calls its `isValidSignature`, before any token moves; any answer
///         but the magic value reverts the whole batch, because the proven
///         root already holds the resolve, so the entry cannot be dropped
///         alone. On both paths only the buyer's wallet, by its key or by its
///         code, resolves.
///
///         An attestation comes in the same two forms, as
///         `AttestationCoordinator`'s `msg.sender == target.seller` (or
///         `target.buyer`) admits the party's key and any code its wallet
///         installed while it held the key. The signed form the guest
///         recovers, and its event is bound by public value 5. The second,
///         bytes the party's own account code validates for the same
///         `AttestSeller` / `AttestBuyer` digest, the guest applies with every
///         check but the recovery and publishes in the stream's `0x05` entry,
///         outside public value 5. `settleBatch` derives the target's ids and
///         the digest under this contract's domain from the entry's
///         commitment, takes the attester from its role byte, asks that
///         account's `isValidSignature` before any token moves, and emits the
///         coordinator's `Attestation` event on the magic value. Any other
///         answer, or an account with no code, reverts the batch by name
///         (`WalletCodeAttestationRefused`, `AttesterHasNoCode`), as a
///         wallet-code resolve's refusal does: a batch that lands carries the
///         `Attestation` of every `0x05` entry in its stream, so the stream
///         it publishes says what happened, and no submitter's gas limit
///         lands a batch without an attestation the code validates. A call
///         that ran out of gas is a refusal like any other; no reading of
///         the gas left tells one from the other when the code runs a call
///         frame below the account, as a proxy's does.
contract FigaroBatchVerifier is ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;
    using CommitmentTypes for CommitmentTypes.Commitment;

    // ── Immutables ────────────────────────────────────────────────

    ISP1Verifier public immutable verifier;
    /// @notice The circuit the bound verifier names (`VERIFIER_HASH()`): one
    ///         routed `SP1Verifier`, never a gateway, so no route owner can
    ///         freeze the path between a proven batch and its resolution.
    bytes32 public immutable verifierHash;
    bytes32 public immutable programVKey;
    /// @notice The RPGF counter this verifier is the proof-gated writer for.
    IUsageCounter public immutable usageCounter;

    // No constant bounds the age of the time the guest checked deadlines
    // against (public value 7). `settleBatch` refuses a time later than this
    // block and nothing else about it: only a commit reads that time, and
    // each commit's deadline is checked again here against this block, as
    // `FigaroCore.commit` checks it (`DeadlineExpired`, in `_walkOperations`).
    // So an old time bonds no commitment past its deadline, and a proof that
    // took long to make still lands. A resolve reads no time; a bound on the
    // time's age would stop a buyer whose own proof was slow from closing
    // its process, on a path with no other way out. An old proof can land
    // a second time while the root has not moved: no token moves, and no
    // use counts that a fresh proof could not (`docs/DESIGN_DECISIONS.md` § 27).

    /// @notice The length of the public values, in bytes: nine 32-byte words.
    ///         A stream of any other length is another program's, or a
    ///         malformed one, and is refused by name before anything reads it.
    uint256 public constant PUBLIC_VALUES_LENGTH = 288;

    // ── State ─────────────────────────────────────────────────────

    bytes32 public stateRoot;
    uint64 public batchCount;

    // ── Structs (calldata-submitted, hash-verified) ───────────────

    struct NetPosition {
        address token;
        address user;
        uint256 deposit;
        uint256 payout;
    }

    struct AttestationData {
        bytes32 orderHash;
        bytes32 processId;
        address attester;
        bytes32 clauseId;
        uint8 stage;
        bytes32 contentRef;
    }

    /// @dev The batch's signed attestations, hash-verified against
    ///      `attestationEventsHash`. A struct of one array: a calldata struct
    ///      is one word on the stack of `settleBatch` where a bare array is two.
    struct BatchEventData {
        AttestationData[] attestations;
    }

    /// @dev The batch's uses, hash-verified against
    ///      `usageAccrualHash`. Kept as its own parameter rather than
    ///      folded into `BatchEventData`: this is not event data, it is
    ///      a state write to another contract, and the two stay
    ///      separate. All three fields enter the hash preimage.
    struct BatchUsageData {
        /// @dev The period the uses land in. The COUNTER decides
        ///      whether this is the open one — the sequencer's clock has
        ///      no authority here.
        uint8 period;
        /// @dev The provenance leaf key the guest proved first orders'
        ///      claims against; the counter matches it to its own.
        bytes32 provenanceLeaf;
        /// @dev One entry per (process, seller) the batch's claims proved,
        ///      in the order of the claims.
        IUsageCounter.BatchUse[] uses;
    }

    // ── Events (protocol-compatible re-emissions) ─────────────────

    // ── The Core's own order and process events, emitted from the stream ──
    // A batched order is published as a direct one is: the same events, the
    // same fields, the same ids (derived under this contract's EIP-712 domain,
    // the one the batch's signatures were made under), so an event reader
    // folds both paths by filtering on two addresses.

    /// @notice A batched order was committed: `FigaroCore.OrderCommitted`, field for field.
    /// @param orderHash      The order's identity.
    /// @param processId      The process it belongs to.
    /// @param buyer          The process's buyer.
    /// @param seller         The order's seller.
    /// @param token          The process's token.
    /// @param payment        The order's payment.
    /// @param runningTotal   The process's running total through this order.
    /// @param checkoutHash   The fingerprint of the signed agreement.
    /// @param salt           The commitment's salt.
    /// @param commitDeadline The time after which the commitment was no longer admissible.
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
    /// @notice The seller of a batched order, indexed: `FigaroCore.OrderSeller`.
    /// @param orderHash The order's identity.
    /// @param seller    The order's seller.
    event OrderSeller(bytes32 indexed orderHash, address indexed seller);
    /// @notice A batched order was resolved: `FigaroCore.OrderResolved`.
    /// @param orderHash    The order's identity.
    /// @param processId    The process it belongs to.
    /// @param sellerPayout What the order pays its seller: its bond and its payment.
    /// @param buyerPayout  What the order returns to the buyer: its bond less the payment.
    event OrderResolved(
        bytes32 indexed orderHash, bytes32 indexed processId, uint256 sellerPayout, uint256 buyerPayout
    );
    /// @notice A batched process was resolved whole: `FigaroCore.ProcessResolved`.
    /// @param processId  The process.
    /// @param buyer      Its buyer, who authorized the resolution.
    /// @param orderCount The number of orders resolved.
    event ProcessResolved(bytes32 indexed processId, address indexed buyer, uint256 orderCount);

    /// @notice The batch's operation stream and the inputs its replay needs
    ///         beside it: the clock the guest checked deadlines against and
    ///         the usage period and provenance leaf its claims were applied
    ///         under (the chain id and the verifying contract are the chain's
    ///         and this contract's). Emitted in the same transaction as
    ///         `BatchSettled`, so the state behind any root is rebuilt from
    ///         this contract's logs alone, however the call reached it.
    /// @param batchId        The batch's number, counted by this contract.
    /// @param blockTimestamp The clock the proof checked deadlines against.
    /// @param usagePeriod    The usage period the claims were applied under.
    /// @param provenanceLeaf The key of the reserved provenance leaf the proof read.
    /// @param operations     The operation stream, as proved.
    event BatchOperations(
        uint64 indexed batchId, uint64 blockTimestamp, uint8 usagePeriod, bytes32 provenanceLeaf, bytes operations
    );

    /// @notice Summary event emitted per resolved batch.
    /// @param batchId       The batch's number, counted by this contract.
    /// @param prevStateRoot The state root the batch was proved from.
    /// @param newStateRoot  The state root after it.
    /// @param positionCount The number of net positions it moved.
    event BatchSettled(
        uint64 indexed batchId, bytes32 indexed prevStateRoot, bytes32 indexed newStateRoot, uint256 positionCount
    );

    /// @notice The batch resolved its TOKEN positions, but its uses were not
    ///         counted because `UsageCounter.applyBatchAccrual` reverted — the
    ///         open period advanced across a boundary (`PeriodMismatch`), the
    ///         reward's first period has not begun (`AccrualNotOpen`), its last
    ///         period ended (`AccrualClosed`), or the proven provenance leaf
    ///         did not match. Resolution is decoupled from the
    ///         reward on purpose: a reward-tier gate must never unwind
    ///         another party's trade. The uses stay uncounted, so a later batch
    ///         may prove them again; until one does, the reward under-pays,
    ///         never over-pays. A call its submitter starved of gas is not
    ///         skipped: it reverts the batch (`AccrualStarvedOfGas`).
    /// @param batchId The batch whose accrual was skipped.
    /// @param reason  The low-level revert data from the counter (for indexers).
    event BatchAccrualSkipped(uint64 indexed batchId, bytes reason);

    /// @dev WARNING: This event shares its topic hash with AttestationCoordinator.Attestation.
    ///      Indexers MUST filter by contract address to distinguish batch from direct events.
    /// @param orderHash  The order attested about.
    /// @param processId  The process it belongs to.
    /// @param attester   The order's seller or buyer, who attests.
    /// @param clauseId   The key of the clause attested against.
    /// @param stage      The clause's stage the attestation belongs to.
    /// @param contentRef The fingerprint of the attestation's content.
    event Attestation(
        bytes32 indexed orderHash,
        bytes32 indexed processId,
        address indexed attester,
        bytes32 clauseId,
        uint8 stage,
        bytes32 contentRef
    );

    // ── Errors ────────────────────────────────────────────────────

    error StateRootMismatch(bytes32 expected, bytes32 actual);
    error ChainIdMismatch(uint64 expected, uint64 actual);
    error VerifyingContractMismatch(address expected, address actual);
    error PositionHashMismatch();
    error AttestationHashMismatch();
    error UsageAccrualHashMismatch();
    error OperationsHashMismatch();
    error MalformedOperationStream();
    error VerifierNotPinned();
    error BatchTimestampOutOfRange(uint64 committed, uint64 current);
    /// @dev A commit entry of the stream names a deadline before this
    ///      block's timestamp: `FigaroCore.commit`'s refusal, by its name.
    error DeadlineExpired();
    /// @dev The accrual call failed having consumed the gas it was handed:
    ///      its submitter's gas limit starved it, never a gate of the counter.
    ///      Landing the batch would leave its uses uncounted for want of gas.
    error AccrualStarvedOfGas();
    error PublicValuesLengthMismatch(uint256 expected, uint256 actual);
    error FeeOnTransferDetected();
    error ZeroVerifier();
    error VerifierNotContract();
    error ZeroUsageCounter();
    /// @notice The counter names another verifier, so it would refuse every
    ///         accrual this one hands it.
    error UsageCounterNotBoundToThis();
    /// @dev A resolve in the wallet-code form names a buyer whose account
    ///      has no code to ask: only the buyer's ECDSA signature can resolve
    ///      for it, in the first form.
    error BuyerHasNoCode(bytes32 processId, address buyer);
    /// @dev The buyer's account code did not answer the resolve's digest and
    ///      bytes with the ERC-1271 magic value (it answered otherwise,
    ///      reverted, or returned no word).
    error WalletCodeAuthorizationRefused(bytes32 processId, address buyer);
    /// @dev A wallet-code attestation names an attesting party whose account
    ///      has no code: nothing can validate its bytes.
    error AttesterHasNoCode(bytes32 orderHash, address attester);
    /// @dev The attesting party's account code did not validate the
    ///      attestation's bytes with the ERC-1271 magic value (it answered
    ///      otherwise, reverted, ran out of gas, or returned no word).
    error WalletCodeAttestationRefused(bytes32 orderHash, address attester);

    // ── Constructor ───────────────────────────────────────────────

    /// @param _verifier       The SP1 verifier contract for one proof form, pinned by its
    ///                        `VERIFIER_HASH()`; a gateway, which has none, is refused.
    /// @param _programVKey    The verification key of the Figaro guest program.
    /// @param _usageCounter   The counter this verifier hands each batch's uses to.
    ///         The state root starts at `genesisRoot()`, the empty state's,
    ///         computed here and never supplied: a verifier always starts on a
    ///         state anyone can rebuild from nothing.
    constructor(address _verifier, bytes32 _programVKey, address _usageCounter) EIP712("FigaroCore", "3") {
        if (_verifier == address(0)) revert ZeroVerifier();
        if (_verifier.code.length == 0) revert VerifierNotContract();
        if (_usageCounter == address(0)) revert ZeroUsageCounter();
        // The pin: the bound contract names its circuit. A gateway has no
        // `VERIFIER_HASH()` and is refused here, so the path from a proven
        // batch to its resolution has no owner who can freeze it.
        bytes32 named = bytes32(0);
        try ISP1VerifierWithHash(_verifier).VERIFIER_HASH() returns (bytes32 h) {
            named = h;
        } catch {
            revert VerifierNotPinned();
        }
        if (named == bytes32(0)) revert VerifierNotPinned();
        // The counter is deployed first and names its verifier immutably; a
        // counter naming another would refuse every accrual from this one.
        if (IUsageCounter(_usageCounter).batchVerifier() != address(this)) revert UsageCounterNotBoundToThis();
        verifier = ISP1Verifier(_verifier);
        verifierHash = named;
        programVKey = _programVKey;
        usageCounter = IUsageCounter(_usageCounter);
        stateRoot = genesisRoot();
    }

    /// @notice The root of the empty mirror state: the guest's state tree over
    ///         no entries is zero (`prover/lib/src/state_tree.rs`; a set's root
    ///         is a function of the set, and the empty set's is zero).
    /// @return Zero.
    function genesisRoot() public pure returns (bytes32) {
        return bytes32(0);
    }

    // ── Internal decode struct (avoids stack-too-deep) ─────────

    struct DecodedPV {
        bytes32 prevRoot;
        bytes32 newRoot;
        uint64 chainId;
        address verifyingContract;
        bytes32 tokenOpsHash;
        bytes32 attEventsHash;
        bytes32 usageAccrualHash;
        uint64 blockTimestamp;
        bytes32 operationsHash;
    }

    // ── Batch resolution ──────────────────────────────────────────

    /// @notice Resolve a batch of Figaro protocol operations.
    /// @param proof        The SP1 validity proof for the batch.
    /// @param publicValues ABI-encoded public values (9 × 32-byte words).
    /// @param positions    Net token positions to reconcile (hash-verified against proof).
    /// @param events       Attestation events to re-emit (hash-verified).
    /// @param usage        The batch's uses (hash-verified). Pass an empty
    ///                     array for a batch that credits no usage.
    /// @param operations   The batch's operation stream (hash-verified against
    ///                     public value 8): every commit and resolve it applied,
    ///                     whole, every attestation authorized by a party's
    ///                     wallet code, and every usage claim, in the guest's canonical
    ///                     bytes (`prover/lib/src/operation_stream.rs`). The
    ///                     contract reads it for the Core's events, asks the
    ///                     buyer's code about each `0x04` entry and the
    ///                     attesting party's code about each `0x05` entry
    ///                     (emitting its `Attestation` on the magic value,
    ///                     reverting on any other answer),
    ///                     before any token moves; it is published so that anyone can
    ///                     rebuild the state behind the new root from this
    ///                     transaction and the ones before it.
    function settleBatch(
        bytes calldata proof,
        bytes calldata publicValues,
        NetPosition[] calldata positions,
        BatchEventData calldata events,
        BatchUsageData calldata usage,
        bytes calldata operations
    ) external nonReentrant {
        if (publicValues.length != PUBLIC_VALUES_LENGTH) {
            revert PublicValuesLengthMismatch(PUBLIC_VALUES_LENGTH, publicValues.length);
        }

        // ── 1. Verify the SP1 proof ───────────────────────────────
        verifier.verifyProof(programVKey, publicValues, proof);

        // ── 2. Decode and validate public values ──────────────────
        DecodedPV memory pv = _decodePV(publicValues);

        if (pv.prevRoot != stateRoot) {
            revert StateRootMismatch(stateRoot, pv.prevRoot);
        }
        // The proof program and the public values hold the chain id in 64
        // bits. The cast is exact on every chain whose id is below 2^64,
        // which holds for every chain known. On a chain whose id was 2^64
        // or more the cast would truncate, and a signature made by key
        // under the truncated id could not be told from one made for a
        // chain that holds that id: this contract is not for such a chain.
        if (pv.chainId != uint64(block.chainid)) {
            revert ChainIdMismatch(uint64(block.chainid), pv.chainId);
        }
        if (pv.verifyingContract != address(this)) {
            revert VerifyingContractMismatch(address(this), pv.verifyingContract);
        }
        // The committed time is never later than this block: the guest
        // checked every commit's deadline against it, and a time ahead of
        // the chain would publish a clock no block had reached. Its age is
        // not bounded. A commit proven at an old time, `0` included, is held
        // to its deadline below, against this block (`DeadlineExpired`), so
        // an expired commitment is refused as the direct path refuses it.
        if (pv.blockTimestamp > block.timestamp) {
            revert BatchTimestampOutOfRange(pv.blockTimestamp, uint64(block.timestamp));
        }

        // ── 3. Verify auxiliary data hashes ───────────────────────
        if (_hashPositions(positions) != pv.tokenOpsHash) {
            revert PositionHashMismatch();
        }
        if (_hashAttestations(events.attestations) != pv.attEventsHash) {
            revert AttestationHashMismatch();
        }
        if (_hashUsage(usage) != pv.usageAccrualHash) {
            revert UsageAccrualHashMismatch();
        }
        if (keccak256(operations) != pv.operationsHash) {
            revert OperationsHashMismatch();
        }

        // ── 4. Ask the buyer's code about every wallet-code resolve and the
        //    attesting party's code about every wallet-code attestation (a
        //    yes emits its `Attestation`); any refusal of either reverts the
        //    batch. Both are asked against the state before the batch moves
        //    a token: the state the relay's own check read, never a payout's.
        //    The same walk refuses a commit whose deadline is before this
        //    block (`DeadlineExpired`), as `FigaroCore.commit` does.
        _walkOperations(operations, false);

        // ── 5. Execute token transfers ────────────────────────────
        _executePositions(positions);

        // ── 6. Publish the batch's orders and resolutions as the Core does ─
        _emitAttestations(events.attestations);
        _walkOperations(operations, true);

        // ── 7. Hand the batch's uses to the counter ─────────────────
        //    The uses are the proof's; the reward's own gates (open
        //    period, the attribution already stored, the seller's and the
        //    process design's live and seasoned stakes, a seller already
        //    counted) are the counter's and are enforced there. A batch with no usage claims passes an empty array and
        //    the call is a no-op — which is what keeps trade resolving after
        //    accrual closes.
        //
        //    DECOUPLED FROM RESOLUTION: the call is wrapped so
        //    a whole-batch revert — a period boundary crossed in flight
        //    (`PeriodMismatch`), no period open yet or any more
        //    (`AccrualNotOpen`, `AccrualClosed`), a provenance mismatch — can NEVER unwind the
        //    token resolution executed in step 5. A reward-tier gate must not
        //    block another party's trade. The counter skips a use that fails
        //    a per-use gate (it does not revert on those); this catch covers
        //    the whole-batch reverts that remain. On failure no use of the
        //    batch is counted, and a later batch may prove them again
        //    (conservative under-pay, never over-pay). `batchCount + 1` is the
        //    id this batch receives at step 8.
        //
        //    The catch is a catch-ALL, but it does NOT silently swallow a
        //    misconfiguration: the counter's only non-gate revert is
        //    `NotBatchVerifier` (msg.sender != its immutable batchVerifier), and
        //    the constructor refuses a counter whose batchVerifier is not this
        //    contract (`UsageCounterNotBoundToThis`), however the pair was
        //    deployed. `NotBatchVerifier` is therefore unreachable at runtime.
        //    A revert that reaches this catch is a whole-call accrual gate
        //    (the period, the provenance leaf), or a call its submitter
        //    starved of gas. A gate skips: no use of the batch is counted, a
        //    later batch may prove them again, and the event carries the
        //    reason. A starved call reverts the batch (`_applyAccrual`).
        _applyAccrual(usage);

        // ── 8. Advance state ──────────────────────────────────────
        stateRoot = pv.newRoot;
        uint64 newBatchId = ++batchCount;

        emit BatchOperations(newBatchId, pv.blockTimestamp, usage.period, usage.provenanceLeaf, operations);
        emit BatchSettled(newBatchId, pv.prevRoot, pv.newRoot, positions.length);
    }

    /// @dev Hand the batch's uses to the counter (step 7). The call receives
    ///      at most 63/64 of the gas left at it (EIP-150), and the counter's
    ///      whole-call gates (the writer, the period, the provenance leaf)
    ///      are read before its loop, at a cost of a few thousand gas. So a
    ///      call that failed and handed back less than 1/32 of the gas this
    ///      frame held before it consumed what it was given: its submitter's
    ///      gas limit starved it (in its own frame, or in a registry read one
    ///      frame down, which hands the counter back at most 1/64 of its
    ///      remainder). The batch reverts then, so no gas limit lands a batch
    ///      with its uses dropped for want of gas; only a gate the counter
    ///      itself refuses is skipped. A gate's refusal in a frame of a few
    ///      thousand gas, where the gates' cost exceeds 31/32 of the frame,
    ///      reverts the batch alike; a frame that small cannot pay for the
    ///      tail of `settleBatch` either.
    function _applyAccrual(BatchUsageData calldata usage) private {
        uint256 gasBefore = gasleft();
        try usageCounter.applyBatchAccrual(usage.period, usage.provenanceLeaf, usage.uses) {
        // uses counted
        }
        catch (bytes memory reason) {
            if (gasleft() < gasBefore / 32) revert AccrualStarvedOfGas();
            emit BatchAccrualSkipped(batchCount + 1, reason);
        }
    }

    // ── Decode helper ─────────────────────────────────────────────

    function _decodePV(bytes calldata publicValues) internal pure returns (DecodedPV memory pv) {
        (
            pv.prevRoot,
            pv.newRoot,
            pv.chainId,
            pv.verifyingContract,
            pv.tokenOpsHash,
            pv.attEventsHash,
            pv.usageAccrualHash
        ) = abi.decode(publicValues, (bytes32, bytes32, uint64, address, bytes32, bytes32, bytes32));
        // Words 7 and 8 are blockTimestamp and operationsHash — read from the
        // calldata slice rather than a wider tuple abi.decode, which tips
        // settleBatch over the legacy-codegen stack limit. The SP1 verifier
        // already bound the whole 288-byte stream to the proof, so these read
        // committed words.
        pv.blockTimestamp = uint64(uint256(bytes32(publicValues[224:256])));
        pv.operationsHash = bytes32(publicValues[256:288]);
    }

    // ── Hash functions (byte-exact parity with the Rust mirror) ───────

    /// @dev Pack: token(20) + user(20) + deposit(32) + payout(32) = 104 bytes per position.
    ///      Assembly, because the hash must cover the exact bytes the proof
    ///      program packs, and Solidity offers no in-place packed write:
    ///      `abi.encodePacked` in a loop would allocate and copy the whole
    ///      buffer once for each position. The block writes into one buffer
    ///      allocated at its final length.
    function _hashPositions(NetPosition[] calldata positions) internal pure returns (bytes32) {
        uint256 len = positions.length;
        bytes memory packed = new bytes(len * 104);
        uint256 offset;
        for (uint256 i = 0; i < len; i++) {
            address token = positions[i].token;
            address user = positions[i].user;
            uint256 dep = positions[i].deposit;
            uint256 pay = positions[i].payout;
            // Write this position's 104 bytes at its offset in `packed`: the
            // two addresses left-aligned, then the two amounts. The last
            // store ends at the position's byte 104, so every write stays inside
            // the buffer `new bytes` allocated: memory-safe.
            assembly ("memory-safe") {
                let dst := add(add(packed, 32), offset)
                mstore(dst, shl(96, token))
                mstore(add(dst, 20), shl(96, user))
                mstore(add(dst, 40), dep)
                mstore(add(dst, 72), pay)
            }
            offset += 104;
        }
        return keccak256(packed);
    }

    /// @dev Pack: orderHash(32) + processId(32) + attester(20) + clauseId(32) + stage(1) + contentRef(32)
    ///      = 149 bytes per attestation. Assembly for the reason `_hashPositions`
    ///      gives: one buffer at its final length, written in place.
    function _hashAttestations(AttestationData[] calldata attestations) internal pure returns (bytes32) {
        uint256 len = attestations.length;
        bytes memory packed = new bytes(len * 149);
        uint256 offset;
        for (uint256 i = 0; i < len; i++) {
            bytes32 orderHash = attestations[i].orderHash;
            bytes32 processId = attestations[i].processId;
            address attester = attestations[i].attester;
            bytes32 clauseId = attestations[i].clauseId;
            uint8 stage = attestations[i].stage;
            bytes32 contentRef = attestations[i].contentRef;
            // Write this attestation's 149 bytes at its offset in `packed`.
            // The last store, `contentRef` at byte 117, ends at byte 149, so
            // every write stays inside the buffer `new bytes` allocated:
            // memory-safe.
            assembly ("memory-safe") {
                let dst := add(add(packed, 32), offset)
                mstore(dst, orderHash)
                mstore(add(dst, 32), processId)
                mstore(add(dst, 64), shl(96, attester))
                mstore(add(dst, 84), clauseId)
                // stage is 1 byte at offset 116
                mstore8(add(dst, 116), stage)
                mstore(add(dst, 117), contentRef)
            }
            offset += 149;
        }
        return keccak256(packed);
    }

    /// @dev Pack: period(1) ++ provenanceLeaf(32)
    ///            ++ len(uses)(8) ++ [processDesignHash(32) ++ processId(32) ++ seller(20)]*
    ///      — span 41 + 84n bytes for n uses —
    ///      matching the Rust `compute_usage_accrual_hash`.
    ///
    ///      Unlike the sibling hashers above, this layout's trailing
    ///      field is NARROWER than a word (a seller is 20 bytes), so its
    ///      `mstore` writes past the buffer. The buffer therefore carries
    ///      32 bytes of slack and its length is truncated to the exact span
    ///      before hashing — the overrun lands in the slack, and keccak sees
    ///      only the packed bytes. Assembly for the reason `_hashPositions`
    ///      gives: one buffer, written in place, byte for byte as the proof
    ///      program packs it.
    function _hashUsage(BatchUsageData calldata usage) internal pure returns (bytes32) {
        uint256 useCount = usage.uses.length;
        uint256 span = 41 + useCount * 84;
        bytes memory packed = new bytes(span + 32);

        uint8 period = usage.period;
        bytes32 provenance = usage.provenanceLeaf;
        // Write the 41-byte header at the start of `packed`: the period byte,
        // the provenance leaf, then the count of uses as 8 big-endian bytes.
        // The last store ends at byte 65, inside the buffer of span + 32
        // bytes that `new bytes` allocated: memory-safe.
        assembly ("memory-safe") {
            let dst := add(packed, 32)
            mstore8(dst, period)
            mstore(add(dst, 1), provenance)
            mstore(add(dst, 33), shl(192, useCount))
        }

        uint256 offset = 41;
        for (uint256 i = 0; i < useCount; i++) {
            bytes32 processDesignHash = usage.uses[i].processDesignHash;
            bytes32 processId = usage.uses[i].processId;
            address seller = usage.uses[i].seller;
            // Write this use's 84 bytes at its offset: the process design,
            // the process, then the seller left-aligned. The seller's store
            // runs 12 bytes past the use; for the last use those bytes land in
            // the 32 bytes of slack, so every write stays inside the
            // allocated buffer: memory-safe.
            assembly ("memory-safe") {
                let dst := add(add(packed, 32), offset)
                mstore(dst, processDesignHash)
                mstore(add(dst, 32), processId)
                mstore(add(dst, 64), shl(96, seller))
            }
            offset += 84;
        }

        // Drop the slack so keccak covers exactly the packed span.
        assembly ("memory-safe") {
            mstore(packed, span)
        }
        return keccak256(packed);
    }

    // ── Token execution ───────────────────────────────────────────

    /**
     * @dev BATCH RESOLUTION DOS RISK
     * A batch valid when proven still reverts whole when: another batch lands first (`StateRootMismatch`); a
     * pull's approval or balance is gone; a token takes a cut or refuses a payout; wallet code refuses or is absent
     * at step 4; a commit is past its deadline at this block; a usage call is starved of gas. Every other check after the proof refuses only a wrong or foreign batch.
     * Mitigation: the relay rechecks approvals and each party's code just before it submits; users keep both.
     */

    /// @dev Reconcile net positions in two passes over the guest's order: every
    ///      pull (deposit > payout, from a user who approved its net deposit) before
    ///      any push (payout > deposit), so no payout waits on a pull listed after
    ///      it: per token, the batch lands when its holding plus its pulls covers its payouts.
    function _executePositions(NetPosition[] calldata positions) internal {
        for (uint256 i = 0; i < positions.length; i++) {
            NetPosition calldata p = positions[i];
            if (p.deposit > p.payout) _pullExact(IERC20(p.token), p.user, p.deposit - p.payout);
        }
        for (uint256 i = 0; i < positions.length; i++) {
            NetPosition calldata p = positions[i];
            if (p.payout > p.deposit) {
                uint256 net = p.payout - p.deposit;
                // Only normal resolution — transfer from contract balance
                IERC20(p.token).safeTransfer(p.user, net);
            }
        }
        // deposit == payout → no transfer in either pass
    }

    /// @dev Pull exactly `amount` from `from`. Rejects fee-on-transfer tokens.
    ///      Matches FigaroCore._pullExact() pattern.
    function _pullExact(IERC20 token, address from, uint256 amount) internal {
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(from, address(this), amount);
        if (token.balanceOf(address(this)) - before != amount) {
            revert FeeOnTransferDetected();
        }
    }

    // ── The operation stream, read for its events ───────────────────
    // The stream's bytes are the guest's (`prover/lib/src/operation_stream.rs`):
    // `0x01 commitment sig sig` for a commit, `0x02 processId sig count
    // commitment*` for a resolution, `0x03 commitment flag [agreementHash
    // processDesignHash proof]` for a usage claim (flag 0x01 for a process's
    // first order, which names its process design; 0x00 for any other),
    // `0x04 processId len authorization count commitment*` for a
    // resolution authorized by the buyer's wallet code, `0x05 role commitment
    // clauseId stage contentRef len authorization` for an attestation
    // authorized by the attesting party's wallet code; a commitment is 252
    // packed bytes, a signature 65, a count or a length a big-endian uint16.
    // A proven batch's stream is well-formed by construction (the proof bound
    // its hash); the malformed-stream refusal below is the decoder's, never a
    // judgment. The judgments the stream carries to this contract are the
    // wallet code's: the buyer's code on a wallet-code resolve
    // (`_checkWalletCode`) and the attesting party's code on a wallet-code
    // attestation (`_attestByWalletCode`); a refusal of either reverts the
    // batch. One check is the chain's own: each commit's deadline against
    // this block (`DeadlineExpired`).

    uint256 private constant COMMITMENT_BYTES = 252;
    uint256 private constant SIGNATURE_BYTES = 65;
    /// @dev The deadline's offset in a packed commitment, its last word
    ///      (`_readCommitment`).
    uint256 private constant COMMITMENT_DEADLINE_OFFSET = 220;

    /// @dev The batch path's resolve authorization, the type the guest's
    ///      `resolve_struct_hash` hashes (`prover/lib/src/eip712.rs`).
    bytes32 private constant RESOLVE_PROCESS_TYPEHASH =
        keccak256("ResolveProcess(bytes32 processId,uint256 runningTotal)");
    /// @dev The coordinator's two attestation authorizations, the types the
    ///      guest's `attest_seller_struct_hash` / `attest_buyer_struct_hash`
    ///      hash (`prover/lib/src/eip712.rs`).
    bytes32 private constant ATTEST_SELLER_TYPEHASH =
        keccak256("AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)");
    bytes32 private constant ATTEST_BUYER_TYPEHASH =
        keccak256("AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)");
    /// @dev ERC-1271's magic value, `isValidSignature(bytes32,bytes)`'s selector.
    bytes4 private constant ERC1271_MAGIC_VALUE = 0x1626ba7e;

    /// @dev Walk the stream. With `publish` false (step 4), ask the buyer's
    ///      code about every `0x04` entry and the attesting party's code about
    ///      every `0x05` entry, emitting the `Attestation` of each `0x05` its
    ///      code validates and nothing else, and refuse any `0x01` entry whose
    ///      deadline is before this block; with `publish` true (step 6), emit
    ///      the Core's events for every commit and resolution.
    function _walkOperations(bytes calldata s, bool publish) internal {
        uint256 p = 0;
        uint256 n = s.length;
        while (p < n) {
            uint256 tag = _byteAt(s, p);
            p += 1;
            if (tag == 0x01) {
                // A cut entry is the decoder's refusal before its deadline is read.
                if (p + COMMITMENT_BYTES + 2 * SIGNATURE_BYTES > n) revert MalformedOperationStream();
                if (publish) {
                    _emitCommitted(_readCommitment(s, p));
                } else if (uint256(_wordAt(s, p + COMMITMENT_DEADLINE_OFFSET)) < block.timestamp) {
                    // `FigaroCore.commit`'s first gate, against this block:
                    // the guest checked the deadline against the proven
                    // clock, which may trail this block by any length of
                    // time; a commitment whose deadline has
                    // passed here is refused, as the Core refuses it, before
                    // any token moves.
                    revert DeadlineExpired();
                }
                p += COMMITMENT_BYTES + 2 * SIGNATURE_BYTES;
            } else if (tag == 0x02) {
                bytes32 processId = _wordAt(s, p);
                p += 32 + SIGNATURE_BYTES;
                uint256 count = _countAt(s, p);
                p += 2;
                if (publish) {
                    address buyer = address(0);
                    for (uint256 i = 0; i < count; i++) {
                        CommitmentTypes.Commitment memory c = _readCommitment(s, p + i * COMMITMENT_BYTES);
                        buyer = c.buyer;
                        _emitResolved(processId, c);
                    }
                    emit ProcessResolved(processId, buyer, count);
                }
                p += count * COMMITMENT_BYTES;
            } else if (tag == 0x04) {
                p = _resolveByWalletCode(s, p, publish);
            } else if (tag == 0x05) {
                p = _attestByWalletCode(s, p, publish);
            } else if (tag == 0x03) {
                p += COMMITMENT_BYTES; // the order
                uint256 flag = _byteAt(s, p);
                p += 1;
                if (flag == 1) {
                    // A first order's claim: the agreement, the process
                    // design and the provenance leaf's proof.
                    p += 64;
                    p += 2 + _countAt(s, p) * 32;
                } else if (flag != 0) {
                    revert MalformedOperationStream();
                }
            } else {
                revert MalformedOperationStream();
            }
            if (p > n) revert MalformedOperationStream();
        }
    }

    /// @dev A `0x04` entry from its process id on. With `publish` false the
    ///      buyer's code is asked; with `publish` true the entry publishes as
    ///      a `0x02` one does. The cumulative value is the listed payments' sum
    ///      (the guest applied the resolve only while the process held it,
    ///      every order of the process listed) and the buyer is the listed
    ///      orders' (every order of a process carries its root buyer).
    ///      Returns the offset past the entry.
    function _resolveByWalletCode(bytes calldata s, uint256 p, bool publish) private returns (uint256) {
        bytes32 processId = _wordAt(s, p);
        uint256 len = _countAt(s, p + 32);
        uint256 at = p + 34;
        if (at + len + 2 > s.length) revert MalformedOperationStream();
        bytes calldata authorization = s[at:at + len];
        p = at + len;
        uint256 count = _countAt(s, p);
        p += 2;
        if (count == 0 || p + count * COMMITMENT_BYTES > s.length) revert MalformedOperationStream();
        address buyer = address(bytes20(_wordAt(s, p + 32)));
        if (!publish) {
            _checkWalletCode(processId, buyer, _sumListedPayments(s, p, count), authorization);
            return p + count * COMMITMENT_BYTES;
        }
        for (uint256 i = 0; i < count; i++) {
            _emitResolved(processId, _readCommitment(s, p));
            p += COMMITMENT_BYTES;
        }
        emit ProcessResolved(processId, buyer, count);
        return p;
    }

    /// @dev A `0x05` entry from its role byte on: `role(1) commitment(252)
    ///      clauseId(32) stage(1) contentRef(32) len(2) authorization`. With
    ///      `publish` false the target's ids are derived under this contract's
    ///      domain as `_emitCommitted` derives them, the attester is the
    ///      role's party of the commitment (`0x00` its seller, `0x01` its
    ///      buyer; any other byte is malformed), and that account is asked
    ///      about the role's digest; the coordinator's `Attestation` is emitted
    ///      on the magic value, and an account with no code or any other
    ///      answer reverts the batch. With `publish` true the entry is passed
    ///      over: its event was emitted at step 4.
    ///      Returns the offset past the entry.
    function _attestByWalletCode(bytes calldata s, uint256 p, bool publish) private returns (uint256 end) {
        uint256 role = _byteAt(s, p);
        if (role > 1) revert MalformedOperationStream();
        uint256 at = p + 1;
        uint256 len = _countAt(s, at + COMMITMENT_BYTES + 65);
        end = at + COMMITMENT_BYTES + 67 + len;
        if (end > s.length) revert MalformedOperationStream();
        if (!publish) _askAttesterCode(s, at, role == 0, s[end - len:end]);
    }

    /// @dev The `0x05` entry's question, in its own frame so its locals fit
    ///      the stack under coverage's un-optimized build: `at` is the
    ///      commitment's offset. Emits the `Attestation` on the magic value.
    ///      An account with no code is refused by name, and any answer but
    ///      the magic value refuses the batch: a landed batch carries the
    ///      `Attestation` of every `0x05` entry in its stream.
    function _askAttesterCode(bytes calldata s, uint256 at, bool asSeller, bytes calldata authorization) private {
        (bytes32 processId, bytes32 orderHash, address attester) = _attestTarget(s, at, asSeller);
        if (attester.code.length == 0) revert AttesterHasNoCode(orderHash, attester);
        bytes32 digest = _attestDigest(s, at + COMMITMENT_BYTES, asSeller, processId, orderHash);
        if (!_askCode(attester, digest, authorization)) revert WalletCodeAttestationRefused(orderHash, attester);
        _emitAttestationAt(s, at + COMMITMENT_BYTES, orderHash, processId, attester);
    }

    /// @dev The `0x05` entry's target, from the commitment at `at`: its ids,
    ///      derived under this contract's domain as `_emitCommitted` derives
    ///      them, and the role's party.
    function _attestTarget(bytes calldata s, uint256 at, bool asSeller)
        private
        view
        returns (bytes32 processId, bytes32 orderHash, address attester)
    {
        CommitmentTypes.Commitment memory c = _readCommitment(s, at);
        bytes32 structHash = c.hashStruct();
        processId = c.processId == bytes32(0) ? _hashTypedDataV4(structHash) : c.processId;
        orderHash = keccak256(abi.encodePacked(processId, structHash));
        attester = asSeller ? c.seller : c.buyer;
    }

    /// @dev The coordinator's `Attestation` for a validated `0x05` entry, its
    ///      clauseId, stage and contentRef read at `q`.
    function _emitAttestationAt(bytes calldata s, uint256 q, bytes32 orderHash, bytes32 processId, address attester)
        private
    {
        bytes32 clauseId = _wordAt(s, q);
        uint8 stage = uint8(_byteAt(s, q + 32));
        emit Attestation(orderHash, processId, attester, clauseId, stage, _wordAt(s, q + 33));
    }

    /// @dev The role's attestation digest under this contract's domain, from
    ///      the entry's clauseId, stage and contentRef at `q`: `AttestSeller`
    ///      for the seller, `AttestBuyer` for the buyer, as the guest hashes them.
    function _attestDigest(bytes calldata s, uint256 q, bool asSeller, bytes32 processId, bytes32 orderHash)
        private
        view
        returns (bytes32)
    {
        bytes32 clauseId = _wordAt(s, q);
        uint8 stage = uint8(_byteAt(s, q + 32));
        bytes32 contentRef = _wordAt(s, q + 33);
        if (asSeller) {
            return
                _hashTypedDataV4(keccak256(abi.encode(ATTEST_SELLER_TYPEHASH, orderHash, clauseId, stage, contentRef)));
        }
        return _hashTypedDataV4(
            keccak256(abi.encode(ATTEST_BUYER_TYPEHASH, processId, orderHash, clauseId, stage, contentRef))
        );
    }

    /// @dev The sum of the listed orders' payments: the process's cumulative
    ///      value as the guest left it. Its own frame keeps the resolve
    ///      entry's locals within the stack under coverage's un-optimized build.
    function _sumListedPayments(bytes calldata s, uint256 p, uint256 count) private pure returns (uint256 sum) {
        for (uint256 i = 0; i < count; i++) {
            sum += uint256(_wordAt(s, p + i * COMMITMENT_BYTES + 92));
        }
    }

    /// @dev Ask the buyer's account code whether `authorization` authorizes
    ///      resolving `processId` at `runningTotal` (`_askCode`). An
    ///      account with no code is refused by name, and any answer but the
    ///      magic value refuses the batch.
    function _checkWalletCode(bytes32 processId, address buyer, uint256 runningTotal, bytes calldata authorization)
        private
        view
    {
        if (buyer.code.length == 0) revert BuyerHasNoCode(processId, buyer);
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(RESOLVE_PROCESS_TYPEHASH, processId, runningTotal)));
        if (!_askCode(buyer, digest, authorization)) revert WalletCodeAuthorizationRefused(processId, buyer);
    }

    /// @dev The ERC-1271 question: a STATICCALL of `account`'s
    ///      `isValidSignature(digest, authorization)` with the gas left,
    ///      reading one word of the answer (a longer answer is never copied).
    ///      The whole answer word is compared with the magic value left-aligned
    ///      and zero-padded, as OpenZeppelin's `SignatureChecker` compares it;
    ///      a revert, a call that ran out of gas, a short answer or any other
    ///      word is a no. No gas cap is set: the call receives 63/64 of what
    ///      is left (EIP-150). Both callers revert the batch on a no.
    function _askCode(address account, bytes32 digest, bytes calldata authorization) private view returns (bool yes) {
        bytes memory query = abi.encodeWithSelector(ERC1271_MAGIC_VALUE, digest, authorization);
        bool ok;
        bytes32 answer;
        assembly ("memory-safe") {
            ok := staticcall(gas(), account, add(query, 32), mload(query), 0, 32)
            if lt(returndatasize(), 32) { ok := 0 }
            answer := mload(0)
        }
        yes = ok && answer == bytes32(ERC1271_MAGIC_VALUE);
    }

    // The stream is read with `calldataload` at an offset into `s`: a word,
    // a byte or a big-endian uint16, each bounds-checked by the caller's
    // final `p > n` refusal (a read past the end loads zero bytes, which the
    // check then rejects as a short stream).

    function _wordAt(bytes calldata s, uint256 p) private pure returns (bytes32 w) {
        assembly ("memory-safe") {
            w := calldataload(add(s.offset, p))
        }
    }

    function _byteAt(bytes calldata s, uint256 p) private pure returns (uint256 b) {
        assembly ("memory-safe") {
            b := shr(248, calldataload(add(s.offset, p)))
        }
    }

    function _countAt(bytes calldata s, uint256 p) private pure returns (uint256 c) {
        assembly ("memory-safe") {
            c := shr(240, calldataload(add(s.offset, p)))
        }
    }

    function _readCommitment(bytes calldata s, uint256 p) private pure returns (CommitmentTypes.Commitment memory c) {
        c.processId = _wordAt(s, p);
        c.buyer = address(bytes20(_wordAt(s, p + 32)));
        c.seller = address(bytes20(_wordAt(s, p + 52)));
        c.token = address(bytes20(_wordAt(s, p + 72)));
        c.payment = uint256(_wordAt(s, p + 92));
        c.runningTotal = uint256(_wordAt(s, p + 124));
        c.checkoutHash = _wordAt(s, p + 156);
        c.salt = uint256(_wordAt(s, p + 188));
        c.commitDeadline = uint256(_wordAt(s, p + COMMITMENT_DEADLINE_OFFSET));
    }

    /// @dev The ids FigaroCore derives at commit, under this contract's domain:
    ///      a root order's processId is its EIP-712 digest, an extension names
    ///      its process; the orderHash is keccak256(processId ‖ structHash).
    ///      The two events in `FigaroCore.commit`'s order: `OrderCommitted`,
    ///      then `OrderSeller`.
    function _emitCommitted(CommitmentTypes.Commitment memory c) private {
        bytes32 structHash = c.hashStruct();
        bytes32 processId = c.processId == bytes32(0) ? _hashTypedDataV4(structHash) : c.processId;
        bytes32 orderHash = keccak256(abi.encodePacked(processId, structHash));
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
        emit OrderSeller(orderHash, c.seller);
    }

    /// @dev The payouts FigaroCore.resolveProcess computes: the seller its bond
    ///      and payment (2G + P), the buyer its bond less the payment (P).
    function _emitResolved(bytes32 processId, CommitmentTypes.Commitment memory c) private {
        bytes32 orderHash = keccak256(abi.encodePacked(processId, c.hashStruct()));
        emit OrderResolved(orderHash, processId, c.runningTotal * 2 + c.payment, c.payment);
    }
    // ── Event re-emission ─────────────────────────────────────────

    function _emitAttestations(AttestationData[] calldata attestations) internal {
        for (uint256 i = 0; i < attestations.length; i++) {
            emit Attestation(
                attestations[i].orderHash,
                attestations[i].processId,
                attestations[i].attester,
                attestations[i].clauseId,
                attestations[i].stage,
                attestations[i].contentRef
            );
        }
    }
}
