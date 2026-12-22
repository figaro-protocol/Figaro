/**
 * @figaro-protocol/sdk — ABIs
 *
 * Canonical ABI definitions for all Figaro contracts.
 * These are the source of truth — the frontend should eventually import from here.
 */

import { keccak256, parseAbi, parseAbiItem, stringToHex } from "viem";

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
    "event OrderCommitted(bytes32 indexed orderHash, bytes32 indexed processId, address indexed buyer, address seller, address token, uint256 payment, uint256 runningTotal, bytes32 checkoutHash, uint256 salt, uint256 commitDeadline)",
    "event OrderSeller(bytes32 indexed orderHash, address indexed seller)",
    "event OrderResolved(bytes32 indexed orderHash, bytes32 indexed processId, uint256 sellerPayout, uint256 buyerPayout)",
    "event ProcessResolved(bytes32 indexed processId, address indexed buyer, uint256 orderCount)",
    // EIP-5267's event, inherited from OpenZeppelin's EIP712.
    "event EIP712DomainChanged()",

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

export const EV_ORDER_COMMITTED = parseAbiItem(
    "event OrderCommitted(bytes32 indexed orderHash, bytes32 indexed processId, address indexed buyer, address seller, address token, uint256 payment, uint256 runningTotal, bytes32 checkoutHash, uint256 salt, uint256 commitDeadline)",
);

export const EV_ORDER_SELLER = parseAbiItem(
    "event OrderSeller(bytes32 indexed orderHash, address indexed seller)",
);

export const EV_ORDER_RESOLVED = parseAbiItem(
    "event OrderResolved(bytes32 indexed orderHash, bytes32 indexed processId, uint256 sellerPayout, uint256 buyerPayout)",
);

export const EV_PROCESS_RESOLVED = parseAbiItem(
    "event ProcessResolved(bytes32 indexed processId, address indexed buyer, uint256 orderCount)",
);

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
    // FINGERPRINT `clauseDataHash` (`keccak256(clauseData)`) + merkle `proof` so
    // the clause is provably part of the signed agreement. The content
    // FINGERPRINT `contentRef` (`keccak256(content)`) is supplied too — never the
    // preimage, so a `private` clause's plaintext never touches public calldata;
    // it lives off-chain (encrypted IPFS) bound to this hash. There is no on-chain
    // clause-content validator. Matches the batched path's bytes32 convention.
    `function attestAsSeller(${COMMITMENT_TUPLE} target, bytes32 clauseId, uint8 stage, bytes32 clauseDataHash, bytes32[] proof, bytes32 contentRef) external`,
    `function attestAsBuyer(${COMMITMENT_TUPLE} target, bytes32 clauseId, uint8 stage, bytes32 clauseDataHash, bytes32[] proof, bytes32 contentRef) external`,
    "event Attestation(bytes32 indexed orderHash, bytes32 indexed processId, address indexed attester, bytes32 clauseId, uint8 stage, bytes32 contentRef)",
    "error InvalidInclusionProof(bytes32 checkoutHash, bytes32 clauseId)",
    "error NotAuthorized()",
    "error UnknownOrder()",
    "error OrderAlreadyResolved()",
]);

export const EV_ATTESTATION = parseAbiItem(
    "event Attestation(bytes32 indexed orderHash, bytes32 indexed processId, address indexed attester, bytes32 clauseId, uint8 stage, bytes32 contentRef)",
);

// ── WitnessSwapAndCommitCoordinator ABI ─────────────────────────────────────
//
// Off-protocol executor: fund a FigaroCore bond from a swapped input token,
// with the swap route bound into the party's Permit2 witness signature. The
// coordinator funds the party in-place (FigaroCore pulls the bond from
// `c.buyer`/`c.seller`, never `msg.sender`), so the commitment stays
// bilaterally signed and the coordinator is never a counterparty.

/** The coordinator's per-leg `SwapFunding` struct as an ABI tuple string.
 *  `enabled = false` skips the leg (the party self-funds the bond currency). */
export const SWAP_FUNDING_TUPLE =
    "(bool enabled, address inputToken, uint256 maxInput, uint256 permitNonce, uint256 permitDeadline, bytes permitSignature, bytes swapData)";

export const WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI = parseAbi([
    "function figaroCore() view returns (address)",
    "function permit2() view returns (address)",
    "function router() view returns (address)",
    // Recomputes the Permit2 witness a party must sign for a leg — binds
    // {router, inputToken, maxInput, keccak256(swapData), commitmentHash, role}
    // so the signature covers the exact swap route, the one commitment the
    // leg funds and the party's place in it (0 buyer, 1 seller).
    "function swapWitness(address inputToken, uint256 maxInput, bytes swapData, bytes32 commitmentHash, uint8 role) view returns (bytes32)",
    `function swapAndCommit(${COMMITMENT_TUPLE} c, bytes buyerSig, bytes sellerSig, ${SWAP_FUNDING_TUPLE} buyerFunding, ${SWAP_FUNDING_TUPLE} sellerFunding) external returns (bytes32 processId, bytes32 orderHash)`,
    "error NothingToFund()",
    "error SwapCallFailed()",
    "error OutputBelowBond(uint256 received, uint256 required)",
    // The guard against a call back into the swap, and the token library's
    // refusal of a transfer or an approval a token did not make.
    "error ReentrancyGuardReentrantCall()",
    "error SafeERC20FailedOperation(address token)",
]);

// ── KeyRegistry ABI ─────────────────────────────────────────────────────────

// One list, one deployment (`FigaroAddresses.keyRegistry`), one stake and one
// rule for every kind. An entry is found by its kind and its key together: the
// same key under two kinds is two entries, and a reader asks for the kind it
// means. A key is a fingerprint of content: a clause's is
// `computeClauseKey(spec)`, an agreement's `agreementHashOf`, a process
// design's `processDesignHashOf`; a reader verifies a fetched document by
// recomputing it (`anchorClauseSpec`, `anchorRegisteredAgreement`,
// `anchorProcessDesign`). `registeredAt == 0` reads as never registered.
// `standing` is `bindings` without the content address, for a contract that
// reads an entry without copying a string.
export const KEY_REGISTRY_ABI = parseAbi([
    "function register(bytes32 kind, bytes32 key, string contentURI) external payable",
    "function withdrawDeposit(bytes32 kind, bytes32 key) external",
    "function bindings(bytes32 kind, bytes32 key) view returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn, string contentURI)",
    "function standing(bytes32 kind, bytes32 key) view returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn)",
    "function registrationDeposit() view returns (uint256)",
    "event Registered(bytes32 indexed kind, bytes32 indexed key, address indexed registeredBy, string contentURI)",
    "event DepositWithdrawn(bytes32 indexed kind, bytes32 indexed key, address indexed registeredBy, uint256 amount)",
    "error WrongDeposit(uint256 provided, uint256 required)",
    "error ZeroKind()",
    "error ZeroKey()",
    "error EmptyContentURI()",
    "error AlreadyRegistered(bytes32 kind, bytes32 key)",
    "error NotRegistered(bytes32 kind, bytes32 key)",
    "error NotRegisteredBy(address caller, address registeredBy)",
    "error AlreadyWithdrawn()",
    "error TransferFailed()",
]);


// ── The kinds this project's tools list ─────────────────────────────────────

// The kinds the SDK, the reference frontend and the seeding register and read
// in the list of keys, each the hash of a plain string. The kind is an open
// namespace: the contract holds no list of kinds and gives none a rule of its
// own, and another builder may list under kinds of its own.

/** `keccak256("figaro:clause")` — a clause, keyed by `computeClauseKey(spec)`. */
export const CLAUSE_KIND = keccak256(stringToHex("figaro:clause"));
/** `keccak256("figaro:agreement")` — a registered agreement, keyed by `agreementHashOf`. */
export const AGREEMENT_KIND = keccak256(stringToHex("figaro:agreement"));
/** `keccak256("figaro:process-design")` — a process design, keyed by `processDesignHashOf`. */
export const PROCESS_DESIGN_KIND = keccak256(stringToHex("figaro:process-design"));

// ── ERC-20 ABI (standard + EIP-2612 permit + the Transfer event) ──────────

export const ERC20_ABI = parseAbi([
    "function balanceOf(address account) view returns (uint256)",
    "function approve(address spender, uint256 amount) external returns (bool)",
    "function allowance(address owner, address spender) view returns (uint256)",
    "function name() view returns (string)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
    "function nonces(address owner) view returns (uint256)",
    "function DOMAIN_SEPARATOR() view returns (bytes32)",
    "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external",
    "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

// ── The proof gateway (an outside contract: SP1's verifier gateway) ─────────

/** The one getter Figaro's readers call: the verifier a proof selector leads
 *  to, and whether its owner froze it. */
export const PROOF_GATEWAY_ABI = parseAbi(["function routes(bytes4) view returns (address verifier, bool frozen)"]);

// ── MembersRegistry ABI ────────────────────────────────────────────────────

// Withdrawal is TWO calls: `requestWithdrawal` de-surfaces immediately and starts
// the cooldown; `withdraw` releases the ETH once `releaseAt` has passed. Readers
// that care about who is CURRENTLY surfaced fold `MemberWithdrawalRequested` —
// `MemberWithdrawn` is only the custody event and can arrive much later.
export const MEMBERS_REGISTRY_ABI = parseAbi([
    "function register(string metadataURI) external payable",
    "function updateProfile(string metadataURI) external",
    "function requestWithdrawal() external",
    "function withdraw() external",
    "function registered(address member) view returns (bool)",
    "function liveSince(address member) view returns (uint64)",
    "function registrationDeposit() view returns (uint256)",
    "function withdrawalCooldown() view returns (uint256)",
    "function pendingDeposit(address member) view returns (uint256)",
    "function releaseAt(address member) view returns (uint256)",
    // Ask the CHAIN whether a claim is due — never compare `releaseAt` against a
    // client clock; block time and wall time drift, and the comparison silently
    // disables a legitimate claim.
    "function withdrawable(address member) view returns (bool)",
    "event MemberRegistered(address indexed member, string metadataURI)",
    "event MemberProfileUpdated(address indexed member, string metadataURI)",
    "event MemberWithdrawalRequested(address indexed member, uint256 amount, uint256 releaseAt)",
    "event MemberWithdrawn(address indexed member, uint256 amount)",
    "error AlreadyRegistered()",
    "error NotRegistered()",
    "error WrongStake()",
    "error NothingPending()",
    "error CooldownActive(uint256 releaseAt)",
    "error TransferFailed()",
]);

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
    "event OrderCommitted(bytes32 indexed orderHash, bytes32 indexed processId, address indexed buyer, address seller, address token, uint256 payment, uint256 runningTotal, bytes32 checkoutHash, uint256 salt, uint256 commitDeadline)",
    "event OrderSeller(bytes32 indexed orderHash, address indexed seller)",
    "event OrderResolved(bytes32 indexed orderHash, bytes32 indexed processId, uint256 sellerPayout, uint256 buyerPayout)",
    "event ProcessResolved(bytes32 indexed processId, address indexed buyer, uint256 orderCount)",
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
    // EIP-5267's event, inherited from OpenZeppelin's EIP712.
    "event EIP712DomainChanged()",
    "event Attestation(bytes32 indexed orderHash, bytes32 indexed processId, address indexed attester, bytes32 clauseId, uint8 stage, bytes32 contentRef)",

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

// ── RouteDeposits ABI ───────────────────────────────────────────────────────
//
// A route's deposits beside the Core (`docs/DESIGN_DECISIONS.md` § 63): its
// events and its errors. A reader finds the contract from a process's own
// commit, whose transaction carries the route's `ProcessCommitted` beside the
// Core's `OrderCommitted`; no deployment record names it. The calls are not
// declared here: nothing in the SDK sends one yet.

/** `RouteDeposits.Leg` as an ABI tuple string. */
const ROUTE_LEG_TUPLE =
    "(uint32 k, uint112 start, uint112 rise, string itemId, string name, bytes32[] fixedLeaves, bytes32[] keys)";

export const ROUTE_DEPOSITS_ABI = parseAbi([
    `event RouteCreated(bytes32 indexed id, (address token, uint64 closeAt, uint64 outcomeEnd, uint64 signEnd, uint64 commitEnd, bytes32 commerceKey, uint256 nonce, ${ROUTE_LEG_TUPLE}[] legs) route)`,
    "event Pledged(bytes32 indexed id, uint256 indexed i, (address shipper, uint32 q, uint8 mask, bytes32 data) pledge, bytes32[] dataHashes)",
    "event TruckDeposited(bytes32 indexed id, uint256 indexed leg, uint256 j, address haulier, uint32 least)",
    "event OutcomeStands(bytes32 indexed id, uint256 n, uint256 takers, uint256 loads, uint256 carried)",
    `event OrderMade(bytes32 indexed id, uint256 indexed p, uint256 o, ${COMMITMENT_TUPLE} c)`,
    "event HandedIn(bytes32 indexed id, uint256 indexed p, uint256 o, address party, bytes signature)",
    "event NotReady(bytes32 indexed id, uint256 indexed p, uint256 o, bool haulier)",
    "event ProcessCommitted(bytes32 indexed id, uint256 indexed p)",
    "event Paid(bytes32 indexed id, address indexed party, uint256 amount)",

    // Every error abi/RouteDeposits.json compiles; sdk/tests/abiParity requires it.
    "error AlreadyDone()",
    "error BadEntry()",
    "error BadRoute()",
    "error DoesNotWork(uint256 leg)",
    "error ECDSAInvalidSignature()",
    "error ECDSAInvalidSignatureLength(uint256 length)",
    "error ECDSAInvalidSignatureS(bytes32 s)",
    "error FeeOnTransferDetected()",
    "error NoApproval()",
    "error NotAllReady()",
    "error NotBetter()",
    "error NotPossible()",
    "error NothingToClaim()",
    "error ReentrancyGuardReentrantCall()",
    "error SafeERC20FailedOperation(address token)",
    "error StringsInsufficientHexLength(uint256 value, uint256 length)",
    "error Unready(uint256 o, bool haulier)",
    "error WrongEntries()",
    "error WrongOrder()",
    "error WrongSignature()",
    "error WrongTime()",
]);
