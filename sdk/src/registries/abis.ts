/**
 * The registries' interfaces, written by hand: the list of keys
 * (`KeyRegistry`), the kinds this project's tools list in it, and the member
 * registry (`MembersRegistry`). `sdk/tests/abiParity.test.ts` compares them
 * with the compiled ABIs in `abi/`.
 */

import { keccak256, parseAbi, stringToHex } from "viem";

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
    "function requestWithdrawal(bytes32 kind, bytes32 key) external",
    "function withdraw(bytes32 kind, bytes32 key, address to) external",
    "function bindings(bytes32 kind, bytes32 key) view returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn, string contentURI)",
    "function standing(bytes32 kind, bytes32 key) view returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn)",
    "function registrationDeposit() view returns (uint256)",
    "function withdrawalCooldown() view returns (uint256)",
    "function releaseAt(bytes32 kind, bytes32 key) view returns (uint256)",
    "function withdrawable(bytes32 kind, bytes32 key) view returns (bool)",
    "event Registered(bytes32 indexed kind, bytes32 indexed key, address indexed registeredBy, string contentURI)",
    "event WithdrawalRequested(bytes32 indexed kind, bytes32 indexed key, address indexed registeredBy, uint256 amount, uint256 releaseAt)",
    "event DepositWithdrawn(bytes32 indexed kind, bytes32 indexed key, address indexed registeredBy, address to, uint256 amount)",
    "error WrongDeposit(uint256 provided, uint256 required)",
    "error ZeroKind()",
    "error ZeroKey()",
    "error EmptyContentURI()",
    "error AlreadyRegistered(bytes32 kind, bytes32 key)",
    "error NotRegistered(bytes32 kind, bytes32 key)",
    "error NotRegisteredBy(address caller, address registeredBy)",
    "error AlreadyWithdrawn()",
    "error NothingPending()",
    "error CooldownActive(uint256 releaseAt)",
    "error ZeroRecipient()",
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

// ── MembersRegistry ABI ────────────────────────────────────────────────────

// Withdrawal is TWO calls: `requestWithdrawal` de-surfaces immediately and starts
// the cooldown; `withdraw` releases the ETH once `releaseAt` has passed. Readers
// that care about who is CURRENTLY surfaced fold `MemberWithdrawalRequested` —
// `MemberWithdrawn` is only the custody event and can arrive much later.
export const MEMBERS_REGISTRY_ABI = parseAbi([
    "function register(string metadataURI) external payable",
    "function updateProfile(string metadataURI) external",
    "function requestWithdrawal() external",
    "function withdraw(address to) external",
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
    "event MemberWithdrawn(address indexed member, address to, uint256 amount)",
    "error AlreadyRegistered()",
    "error NotRegistered()",
    "error WrongStake()",
    "error NothingPending()",
    "error CooldownActive(uint256 releaseAt)",
    "error ZeroRecipient()",
    "error TransferFailed()",
]);
