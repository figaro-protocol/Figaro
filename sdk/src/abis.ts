/**
 * @figaro-protocol/sdk — ABIs
 *
 * The interfaces of the Core's three contracts, written by hand.
 * `sdk/tests/abiParity.test.ts` compares them with the compiled ABIs in `abi/`.
 */

import { parseAbi, parseAbiItem } from "viem";

// ── Commitment struct type (shared across ABI strings) ──────────────────────
// Matches CommitmentTypes.Commitment in Solidity:
//   (bytes32 processId, address buyer, address seller, address token,
//    uint256 payment, uint256 runningTotal, bytes32 checkoutHash,
//    uint256 salt, uint256 commitDeadline)

/** The Core's `Commitment` struct as an ABI tuple string. A core primitive —
 *  exported so contracts the frontend composes with (which take a Commitment as
 *  a calldata arg) can build their ABIs without re-stating the FigaroCore struct. */
export const COMMITMENT_TUPLE =
    "(bytes32 processId, address buyer, address seller, address token, uint256 payment, uint256 runningTotal, bytes32 checkoutHash, uint256 salt, uint256 commitDeadline)";

// ── Event signatures two or three ABIs below carry ──────────────────────────

const SIG_ORDER_COMMITTED =
    "event OrderCommitted(bytes32 indexed orderHash, bytes32 indexed processId, address indexed buyer, address seller, address token, uint256 payment, uint256 runningTotal, bytes32 checkoutHash, uint256 salt, uint256 commitDeadline)";
const SIG_ORDER_SELLER =
    "event OrderSeller(bytes32 indexed orderHash, address indexed seller)";
const SIG_ORDER_RESOLVED =
    "event OrderResolved(bytes32 indexed orderHash, bytes32 indexed processId, uint256 sellerPayout, uint256 buyerPayout)";
const SIG_PROCESS_RESOLVED =
    "event ProcessResolved(bytes32 indexed processId, address indexed buyer, uint256 orderCount)";
const SIG_ATTESTATION =
    "event Attestation(bytes32 indexed orderHash, bytes32 indexed processId, address indexed attester, bytes32 clauseId, uint8 stage, bytes32 contentRef)";
// EIP-5267's event, inherited from OpenZeppelin's EIP712.
const SIG_DOMAIN_CHANGED =
    "event EIP712DomainChanged()";

// ── FigaroCore ABI ──────────────────────────────────────────────────────────

export const CORE_ABI = parseAbi([
    // ── Unified commitment (dual-signed, atomic bond lock) ──────────
    `function commit(${COMMITMENT_TUPLE} c, bytes buyerSig, bytes sellerSig) external returns (bytes32 processId, bytes32 orderHash)`,

    // ── Resolution (buyer dominance, atomic, direct transfer) ───────
    `function resolveProcess(bytes32 processId, ${COMMITMENT_TUPLE}[] commitments) external`,

    // ── Process state views ─────────────────────────────────────────
    "function processes(bytes32 processId) view returns (address rootBuyer, address token, uint256 runningTotal, uint256 activeOrderCount)",
    "function orderStatus(bytes32 orderHash) view returns (uint8)",

    // ── Events ──────────────────────────────────────────────────────
    SIG_ORDER_COMMITTED,
    SIG_ORDER_SELLER,
    SIG_ORDER_RESOLVED,
    SIG_PROCESS_RESOLVED,
    SIG_DOMAIN_CHANGED,

    // ── Errors (must mirror src/core/kernel/FigaroCore.sol) ──────────────────────
    // Carried in the ABI so viem can decode reverts by name rather than
    // surfacing raw 4-byte selectors. Order matches the contract.
    "error DeadlineExpired()",
    "error InvalidBuyerSignature()",
    "error InvalidSellerSignature()",
    "error ZeroPayment()",
    "error ProcessAlreadyExists()",
    "error UnknownProcess()",
    "error RunningTotalMismatch(uint256 expected, uint256 actual)",
    "error NotProcessBuyer()",
    "error TokenMismatch()",
    "error OrderNotCommitted(bytes32 orderHash)",
    "error NoActiveOrders()",
    "error IncompleteOrderList(uint256 required, uint256 provided)",
    "error DuplicateCommitment()",
    "error FeeOnTransferDetected()",
    "error InvalidRootRunningTotal()",
    "error ProcessAlreadyResolved()",

    // ── Denomination-token errors (ERC-6093, OpenZeppelin ERC-20) ──────
    // Not FigaroCore errors: FigaroCore pulls bonds with safeTransferFrom, so a
    // shortfall reverts inside the token contract and its selector bubbles
    // up through the FigaroCore call. Carried here so viem decodes e.g.
    // ERC20InsufficientAllowance by name instead of a raw 4-byte selector.
    "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
    "error ERC20InvalidSender(address sender)",
    "error ERC20InvalidReceiver(address receiver)",
    "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
    "error ERC20InvalidApprover(address approver)",
    "error ERC20InvalidSpender(address spender)",

    // ── OpenZeppelin library errors FigaroCore compiles ────────────────
    // ECDSA.recover at commit, SafeERC20 on every transfer, nonReentrant on
    // commit and resolve, ShortStrings under EIP712. sdk/tests/abiParity
    // requires every error in abi/FigaroCore.json here.
    "error ECDSAInvalidSignature()",
    "error ECDSAInvalidSignatureLength(uint256 length)",
    "error ECDSAInvalidSignatureS(bytes32 s)",
    "error SafeERC20FailedOperation(address token)",
    "error ReentrancyGuardReentrantCall()",
    "error InvalidShortString()",
    "error StringTooLong(string str)",
]);

// ── Individual event ABIs (for log filtering) ───────────────────────────────

export const EV_ORDER_COMMITTED = parseAbiItem(SIG_ORDER_COMMITTED);

export const EV_ORDER_SELLER = parseAbiItem(SIG_ORDER_SELLER);

export const EV_ORDER_RESOLVED = parseAbiItem(SIG_ORDER_RESOLVED);

export const EV_PROCESS_RESOLVED = parseAbiItem(SIG_PROCESS_RESOLVED);

// ── AttestationCoordinator ABI ──────────────────────────────────────────────
//
// THE one home for this ABI (maintainer ruling): the coordinator's
// FigaroCore reads are DESIGN, not a defect. `core.orderStatus` anchors every
// attestation to a live committed order (without it, a merkle proof shows a
// clause is in *some* agreement, not THE order's agreement) and
// `core.DOMAIN_SEPARATOR` derives root processIds with no silent-drift risk.
// Read-side role *display* is indexer-derived in the UI; write-side role
// *verification* stays here — that is what makes the record evidence.

export const ATTESTATION_COORDINATOR_ABI = parseAbi([
    "function core() view returns (address)",
    // Both paths take the full Commitment(s) so the coordinator can
    // recover `checkoutHash` without new FigaroCore state, and carry the clause
    // FINGERPRINT `clauseDataHash` (`hashClauseData`) + merkle `proof` so
    // the clause is provably part of the signed agreement. The content
    // FINGERPRINT `contentRef` (`keccak256(content)`) is supplied too — never the
    // preimage, so a `private` clause's plaintext never touches public calldata;
    // it stays off-chain, bound to this hash. There is no on-chain
    // clause-content validator. Matches the batched path's bytes32 convention.
    `function attestAsSeller(${COMMITMENT_TUPLE} target, bytes32 clauseId, uint8 stage, bytes32 clauseDataHash, bytes32[] proof, bytes32 contentRef) external`,
    `function attestAsBuyer(${COMMITMENT_TUPLE} target, bytes32 clauseId, uint8 stage, bytes32 clauseDataHash, bytes32[] proof, bytes32 contentRef) external`,
    SIG_ATTESTATION,
    "error InvalidInclusionProof(bytes32 checkoutHash, bytes32 clauseId)",
    "error NotAuthorized()",
    "error UnknownOrder()",
    "error OrderAlreadyResolved()",
]);

export const EV_ATTESTATION = parseAbiItem(SIG_ATTESTATION);

// ── FigaroBatchVerifier ABI ──────────────────────────────────────────────────
// The batch-resolution verifier (proof-based scaling). settleBatch carries the
// proof, the eight-word public values, the net positions, the attestations to
// re-emit and, last, the batch's operation stream: every commit and resolve it
// applied, whole, and every attestation authorized by wallet code, in the
// guest's canonical bytes, hash-bound to public value 7 — published with the
// settle so the state behind the root can be rebuilt from the chain alone.

export const BATCH_VERIFIER_ABI = parseAbi([
    // ── Batch resolution ────────────────────────────────────────────
    "function settleBatch(bytes proof, bytes publicValues, (address token, address user, uint256 deposit, uint256 payout)[] positions, ((bytes32 orderHash, bytes32 processId, address attester, bytes32 clauseId, uint8 stage, bytes32 contentRef)[] attestations) events, bytes operations) external",

    // ── The Core's own order and process events, emitted from the stream ──
    // Filter on the verifier's address beside FigaroCore's: the same events,
    // the same fields, ids derived under the verifier's EIP-712 domain.
    SIG_ORDER_COMMITTED,
    SIG_ORDER_SELLER,
    SIG_ORDER_RESOLVED,
    SIG_PROCESS_RESOLVED,
    // The batch's whole operation stream and its replay inputs: the state
    // behind any root is rebuilt from these logs alone.
    "event BatchOperations(uint64 indexed batchId, uint64 blockTimestamp, bytes operations)",

    // ── Views ────────────────────────────────────────────────────────
    "function stateRoot() view returns (bytes32)",
    "function genesisRoot() pure returns (bytes32)",
    "function verifierHash() view returns (bytes32)",
    "function batchCount() view returns (uint64)",
    "function verifier() view returns (address)",
    "function programVKey() view returns (bytes32)",

    // ── Events (Attestation shares its topic with the coordinator's —
    //    indexers filter by address) ─────────────────────────────────
    "event BatchSettled(uint64 indexed batchId, bytes32 indexed prevStateRoot, bytes32 indexed newStateRoot, uint256 positionCount)",
    SIG_DOMAIN_CHANGED,
    SIG_ATTESTATION,

    // ── Errors (every error abi/FigaroBatchVerifier.json compiles;
    //    sdk/tests/abiParity requires it) ───────────────────────────
    "error StateRootMismatch(bytes32 expected, bytes32 actual)",
    "error ChainIdMismatch(uint64 expected, uint64 actual)",
    "error VerifyingContractMismatch(address expected, address actual)",
    "error PositionHashMismatch()",
    "error AttestationHashMismatch()",
    "error FeeOnTransferDetected()",
    // A resolve in the wallet-code form: the buyer's account has no code, or
    // its `isValidSignature` did not answer with the ERC-1271 magic value.
    "error BuyerHasNoCode(bytes32 processId, address buyer)",
    "error WalletCodeAuthorizationRefused(bytes32 processId, address buyer)",
    // An attestation in the wallet-code form: the attesting party's account
    // has no code, or its `isValidSignature` did not answer with the ERC-1271
    // magic value. Either reverts the whole batch.
    "error AttesterHasNoCode(bytes32 orderHash, address attester)",
    "error WalletCodeAttestationRefused(bytes32 orderHash, address attester)",
    // The settle's own checks on its inputs: the proof's public values, the
    // batch's timestamp window, the published operation stream.
    "error PublicValuesLengthMismatch(uint256 expected, uint256 actual)",
    "error BatchTimestampOutOfRange(uint64 committed, uint64 current)",
    // A commit in the stream whose deadline is before the landing block:
    // FigaroCore.commit's own refusal, by its name.
    "error DeadlineExpired()",
    "error OperationsHashMismatch()",
    "error MalformedOperationStream()",
    // Constructor guards: a deployment refused names its cause.
    "error ZeroVerifier()",
    "error VerifierNotContract()",
    "error VerifierNotPinned()",
    // OpenZeppelin library errors the verifier compiles: SafeERC20 on every
    // transfer, nonReentrant on settleBatch, ShortStrings under EIP712.
    "error SafeERC20FailedOperation(address token)",
    "error ReentrancyGuardReentrantCall()",
    "error InvalidShortString()",
    "error StringTooLong(string str)",
]);
