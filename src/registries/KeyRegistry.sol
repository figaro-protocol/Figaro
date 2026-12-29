// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title KeyRegistry — one staked, first-write list of content-addressed keys, each under its kind
/// @custom:security-contact figarosecurity@gmail.com
/// @notice One contract, one deployment, one stake and one rule for every kind
///         of content a designer lists: this project's tools list clauses,
///         registered agreements and process designs here. The members
///         registry is a contract of its own. This contract reads no other.
///
///         AN ENTRY IS FOUND BY ITS KIND AND ITS KEY TOGETHER. The kind is any
///         32 bytes but zero: an open namespace. The contract holds no list of
///         kinds and gives no kind a rule of its own; a builder lists a kind
///         this project never named exactly as it lists one it did. A key taken
///         under one kind stays free under every other, so the same 32 bytes
///         are two entries under two kinds, with two stakes and two
///         withdrawals. A reader that holds a rule for one kind reads entries
///         of that kind only, and an entry of another kind is to it an
///         unlisted key.
///
///         The zero kind is refused (`ZeroKind`), as the zero key is: zero is
///         what a caller sends when it set no kind, and an entry under it is
///         found by no reader that names a kind. Refusing it removes no kind a
///         builder could choose.
///
///         A KEY IS A FINGERPRINT OF CONTENT. What the key hashes is the
///         kind's own format, and a reader checks it, never this contract. In
///         this project's formats: a clause's key is `keccak256` of the
///         canonical spec without its `block` (the SDK's `computeClauseKey`);
///         a registered agreement's key is the merkle root over its clause
///         leaves (`agreementHashOf`); a process design's key is the merkle
///         root over its agreements and its terms (`processDesignHashOf`). The
///         contract takes the kind and the key as given and never sees the
///         content; `contentURI` is where a reader fetches the document to
///         recompute the key.
///
///         FIRST WRITE, PERMANENT. The first wallet to register a (kind, key)
///         is its designer of record, whoever wrote the content. A (kind,
///         key) is never registered twice, by anyone, whether its stake is live
///         or withdrawn: a withdrawn entry can never be registered again.
///         Content is public before it is registered, so a front-runner can
///         register someone else's key under its kind, and nothing here
///         refuses it. A front-runner that keeps the key keeps its stake locked
///         for as long as it holds it. One that registers and asks for its
///         stake back at once leaves the key withdrawn for good, and its stake
///         stays locked for `withdrawalCooldown`: killing a key costs that
///         wait on a whole stake, for each key, never gas alone.
///
///         THE STAKE. `register` takes exactly `registrationDeposit` in the
///         native token, one figure for every kind. It is a listing
///         price, never a charge: no party can seize it, and only the
///         registrant reclaims it, once, in two calls. `requestWithdrawal`
///         marks the entry withdrawn at once, and a reader surfaces only
///         entries whose stake is live. `withdraw` pays the stake, to the
///         address the registrant names, once `withdrawalCooldown` has
///         passed. The wait is the time in which processes already running
///         on the entry go on while no new one is offered it. Withdrawing
///         leaves the entry's registrant, time and URI in place, so what was
///         committed under the key keeps resolving. No stake moves from one
///         entry to another.
///
///         The registration time is stored so that a reader can tell how
///         long an entry has stood. This contract holds no rule about it.
///
///         No owner, no admin, no pause, no upgrade, nothing taken, no transfer
///         and no removal of an entry. Three functions change state:
///         `register`, `requestWithdrawal` and `withdraw`. Two read an entry:
///         `bindings`, whole, and `standing`, without the content address;
///         `withdrawable` says whether a requested stake can be claimed.
///
/// @dev Storage is one binding per (kind, key), and one word per requested
///      stake from the request until it is paid, when it is cleared;
///      everything else is the event.
///      DISCLAIMER: This contract is provided as-is, without warranty of any
///      kind, express or implied. No liability is accepted for loss, damages,
///      or bugs. Use at your own risk.
contract KeyRegistry {
    /// @notice The stake in wei that `register` takes, exactly, for every
    ///         kind. Fixed at deploy.
    uint256 public immutable registrationDeposit;

    /// @notice Seconds between `requestWithdrawal` and the first block in
    ///         which `withdraw` pays. Fixed at deploy. Zero means the stake is
    ///         claimable in the block of the request, still in two calls.
    uint256 public immutable withdrawalCooldown;

    struct Binding {
        address registeredBy;
        uint64 registeredAt;
        // Packs into the first storage slot with registeredBy and registeredAt.
        bool depositWithdrawn;
        string contentURI;
    }

    /// @notice kind → key → its binding. `registeredAt == 0` means the entry
    ///         was never registered; once set, no field but `depositWithdrawn`
    ///         changes, and it is set by `requestWithdrawal`.
    mapping(bytes32 => mapping(bytes32 => Binding)) public bindings;

    /// @notice kind → key → the block time from which a requested stake may
    ///         be claimed. Zero means no stake is waiting: none was requested,
    ///         or it was paid. Written by `requestWithdrawal`, cleared by
    ///         `withdraw`.
    mapping(bytes32 => mapping(bytes32 => uint256)) public releaseAt;

    /// @notice An entry's registrant, registration time and withdrawn flag,
    ///         without its content address: the fields of `bindings` a reader
    ///         that never fetches the document needs. `bindings` copies the
    ///         content address, a string of any length the registrant chose,
    ///         so a contract that calls it pays gas for that length;
    ///         this view reads one storage slot whatever the address's length.
    /// @param kind The entry's kind.
    /// @param key  The entry's key.
    /// @return registeredBy     The wallet that registered the entry, zero when none did.
    /// @return registeredAt     The block time of the registration, zero when never registered.
    /// @return depositWithdrawn Whether the registrant has asked for its stake back.
    function standing(bytes32 kind, bytes32 key)
        external
        view
        returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn)
    {
        Binding storage binding = bindings[kind][key];
        return (binding.registeredBy, binding.registeredAt, binding.depositWithdrawn);
    }

    // ── Events ──────────────────────────────────────────────────────────

    /// @notice An entry was registered.
    /// @param kind         The entry's kind, as the registrant named it.
    /// @param key          The content's fingerprint.
    /// @param registeredBy The designer of record.
    /// @param contentURI   Where a reader fetches the document.
    event Registered(bytes32 indexed kind, bytes32 indexed key, address indexed registeredBy, string contentURI);

    /// @notice The registrant asked for an entry's stake back. The entry is
    ///         withdrawn from this event on: a reader stops surfacing it here,
    ///         while the stake stays locked until `releaseAt`. The binding stays.
    /// @param kind         The entry's kind.
    /// @param key          The entry's key.
    /// @param registeredBy The registrant.
    /// @param amount       The stake that waits, always `registrationDeposit`.
    /// @param releaseAt    The block time from which `withdraw` pays it.
    event WithdrawalRequested(
        bytes32 indexed kind, bytes32 indexed key, address indexed registeredBy, uint256 amount, uint256 releaseAt
    );

    /// @notice The registrant claimed an entry's stake after the wait.
    /// @param kind         The entry's kind.
    /// @param key          The entry's key.
    /// @param registeredBy The registrant, who claimed it.
    /// @param to           The address it named to receive the stake.
    /// @param amount       The stake returned, always `registrationDeposit`.
    event DepositWithdrawn(
        bytes32 indexed kind, bytes32 indexed key, address indexed registeredBy, address to, uint256 amount
    );

    // ── Errors ──────────────────────────────────────────────────────────

    error WrongDeposit(uint256 provided, uint256 required);
    error ZeroKind();
    error ZeroKey();
    error EmptyContentURI();
    error AlreadyRegistered(bytes32 kind, bytes32 key);
    error NotRegistered(bytes32 kind, bytes32 key);
    error NotRegisteredBy(address caller, address registeredBy);
    error AlreadyWithdrawn();
    error NothingPending();
    error CooldownActive(uint256 releaseAt);
    error ZeroRecipient();
    error TransferFailed();

    /// @param _registrationDeposit The stake each registration takes (wei).
    /// @param _withdrawalCooldown  Seconds a requested stake stays locked.
    constructor(uint256 _registrationDeposit, uint256 _withdrawalCooldown) {
        registrationDeposit = _registrationDeposit;
        withdrawalCooldown = _withdrawalCooldown;
    }

    /// @notice Whether the stake of an entry can be claimed in this block.
    /// @dev The chain answers this, never a reader's clock: `releaseAt` is a
    ///      block time.
    /// @param kind The entry's kind.
    /// @param key  The entry's key.
    /// @return True when a stake was requested and its wait is over.
    function withdrawable(bytes32 kind, bytes32 key) external view returns (bool) {
        uint256 unlockAt = releaseAt[kind][key];
        return unlockAt != 0 && block.timestamp >= unlockAt;
    }

    /// @notice Register a key under a kind, with the exact stake. Anyone may
    ///         call. Reverts on a wrong stake, a zero kind, a zero key, an
    ///         empty URI, or a (kind, key) already registered, by anyone, live
    ///         or withdrawn.
    /// @param kind       The entry's kind: any 32 bytes but zero.
    /// @param key        The content's fingerprint.
    /// @param contentURI Where a reader fetches the document (typically IPFS).
    ///                   The contract stores and emits whatever non-empty
    ///                   string it is given, for good, in public: it does not
    ///                   check that the string is an address, and it cannot
    ///                   stop a caller from putting private text there.
    function register(bytes32 kind, bytes32 key, string calldata contentURI) external payable {
        if (msg.value != registrationDeposit) revert WrongDeposit(msg.value, registrationDeposit);
        if (kind == bytes32(0)) revert ZeroKind();
        if (key == bytes32(0)) revert ZeroKey();
        if (bytes(contentURI).length == 0) revert EmptyContentURI();
        if (bindings[kind][key].registeredAt != 0) revert AlreadyRegistered(kind, key);

        bindings[kind][key] = Binding({
            registeredBy: msg.sender,
            registeredAt: uint64(block.timestamp),
            depositWithdrawn: false,
            contentURI: contentURI
        });

        emit Registered(kind, key, msg.sender, contentURI);
    }

    /// @notice Ask for the stake of an entry back. Callable only by its
    ///         registrant, once. The entry is withdrawn at once, so a reader
    ///         stops surfacing it; the stake is claimable through `withdraw`
    ///         after `withdrawalCooldown`. The binding is not cleared.
    /// @dev Whether processes that use the key are still open is not checked:
    ///      no contract counts them. They go on during the wait and after it.
    /// @param kind The entry's kind.
    /// @param key  The entry's key.
    function requestWithdrawal(bytes32 kind, bytes32 key) external {
        Binding storage binding = bindings[kind][key];
        if (binding.registeredAt == 0) revert NotRegistered(kind, key);
        if (msg.sender != binding.registeredBy) revert NotRegisteredBy(msg.sender, binding.registeredBy);
        if (binding.depositWithdrawn) revert AlreadyWithdrawn();

        binding.depositWithdrawn = true;
        uint256 unlockAt = block.timestamp + withdrawalCooldown;
        releaseAt[kind][key] = unlockAt;

        emit WithdrawalRequested(kind, key, msg.sender, registrationDeposit, unlockAt);
    }

    /// @notice Claim a requested stake whose wait is over. Callable only by
    ///         the entry's registrant; pays `registrationDeposit` once, to the
    ///         address the registrant names. No one can release it early.
    /// @dev The registrant names the recipient because an account whose code
    ///      refuses the native token could never receive its own stake. A
    ///      refused transfer reverts whole, so the stake stays claimable.
    /// @param kind The entry's kind.
    /// @param key  The entry's key.
    /// @param to   The address that receives the stake. Never zero.
    function withdraw(bytes32 kind, bytes32 key, address to) external {
        Binding storage binding = bindings[kind][key];
        if (binding.registeredAt == 0) revert NotRegistered(kind, key);
        if (msg.sender != binding.registeredBy) revert NotRegisteredBy(msg.sender, binding.registeredBy);
        if (to == address(0)) revert ZeroRecipient();
        uint256 unlockAt = releaseAt[kind][key];
        if (unlockAt == 0) revert NothingPending();
        if (block.timestamp < unlockAt) revert CooldownActive(unlockAt);

        // Checks-effects-interactions: clear, then transfer.
        delete releaseAt[kind][key];
        emit DepositWithdrawn(kind, key, msg.sender, to, registrationDeposit);

        (bool ok,) = to.call{value: registrationDeposit}("");
        if (!ok) revert TransferFailed();
    }
}
