// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title MembersRegistry — Participant self-declaration with reclaimable deposit
/// @custom:security-contact figarosecurity@gmail.com
/// @notice Members register with a metadata URI and a deposit in the chain's own currency — staked
///         intent to generate transactions. Surfacing derives from the live
///         stake: requesting withdrawal clears the registered guard, de-surfaces
///         the member (discovery readers fold `MemberWithdrawalRequested`), and
///         allows fresh re-registration. Pollution costs deposit × time-surfaced.
///         No admin, and nothing is taken from a stake. The one lifecycle state it
///         keeps is `liveSince`: the time a member's present stake began, or
///         zero when it has none. Whether a member is available for work is
///         signaled off the chain, never held here.
/// @dev DISCLAIMER: This contract is provided as-is, without warranty of any kind, express or implied. No liability is accepted for loss, damages, or bugs. Use at your own risk.
///
///         MEMBER, not seller. FigaroCore is actor-neutral — any wallet can hold
///         any role — but a registry that only admitted sellers gave a pure buyer
///         nowhere to publish a price, a whitelist, or a calendar. "Member" is
///         registry-tier vocabulary for "a wallet that publishes a declaration",
///         NOT a sixth protocol noun and NOT a role: role stays DERIVED from the
///         orders a wallet holds and the clauses they carry. Registering is how a
///         wallet PUBLISHES, never how it QUALIFIES — transacting through the
///         FigaroCore requires no registration at all.
///
///         This contract validates and emits — it does not aggregate. Profile
///         data and member availability are derived off-chain from event logs
///         (`MemberRegistered`, `MemberProfileUpdated`,
///         `MemberWithdrawalRequested`, `MemberWithdrawn`).
///         On-chain storage is limited to `liveSince`, which is also the guard
///         against a second registration (`registered` is a view over it), and
///         the pending-withdrawal release schedule.
///
///         The metadataURI JSON document is the member's composability surface:
///         it declares which clauses from the list of keys (`KeyRegistry`) the member operates
///         under and the member's catalog. It is ONE document — there is no
///         buyer half and no seller half. The document is already split on
///         stable↔volatile (identity envelope here, item list behind
///         `catalogURI`); a buyer/seller split would be a second, crossing
///         axis, and every field it would divide (`acceptedTokens`,
///         `catalogURI`, location, branding) serves either side unchanged.
///
///         The deposit exists for spam protection. `updateProfile` lets a
///         member whose stake is live publish a new metadataURI without
///         disturbing the deposit; once the member requests its withdrawal,
///         `updateProfile` refuses it until it registers again. Discovery
///         indexers key off the most recent `MemberRegistered` or
///         `MemberProfileUpdated` event for an address.
contract MembersRegistry {
    /// @notice Deposit amount, in the chain's own currency (wei). Immutable at deploy.
    /// @dev Sybil-resistance stake, not a fee. The protocol does not
    ///      redistribute it; no party has authority to seize it. See
    ///      `requestWithdrawal()` / `withdraw()` for the reclaim path.
    uint256 public immutable registrationDeposit;

    /// @notice Seconds between requesting a withdrawal and being able to claim
    ///         it. Immutable at deploy. Zero means claimable in the same block
    ///         (still a two-call sequence).
    /// @dev THE anti-rage-quit parameter, and what makes `registrationDeposit`
    ///      a real Sybil price. Without it a single deposit is recyclable:
    ///      register → transact → withdraw → re-register under a fresh address,
    ///      so fabricating N identities costs O(1) capital however much breadth
    ///      is fabricated. With it, an attacker must hold a deposit locked per
    ///      identity for the cooldown, and the capital cost of sustaining N
    ///      identities across a reward period P becomes `deposit · N · T / P`.
    ///
    ///      The list of keys (`KeyRegistry`), which holds clauses, agreements
    ///      and process designs under one rule, needs no wait. A key is the
    ///      hash of its content and holds no name, so there is nothing to
    ///      take but bytes: a designer whose bytes another
    ///      registered first registers a changed content under a new key. A
    ///      process design a rival keeps is priced by its stake being live at
    ///      the count and at the claim (`RpgfMinter._isDesigner`), and a
    ///      designer releases a new version by withdrawing the old key and
    ///      registering the new one. A rival that registers a key and
    ///      withdraws it in one transaction pays only gas and burns that key;
    ///      that is the accepted residual (`docs/DESIGN_DECISIONS.md` § 41).
    ///
    ///      The seller's stake is also SEASONED: `UsageCounter` counts a
    ///      seller only once `liveSince` is at least its seasoning time old,
    ///      so a recycled deposit must stand that long again before it adds
    ///      breadth, on top of the cooldown.
    uint256 public immutable withdrawalCooldown;

    /// @notice The block time at which `member`'s present stake began. Zero
    ///         means no live stake: the member never registered, or it asked
    ///         for its stake back.
    /// @dev Set at `register`, deleted at `requestWithdrawal`, set anew by a
    ///      later `register`. It is also the guard against a second
    ///      registration of one address. The registry states the fact and
    ///      holds no rule about it: a reader that needs a stake to have stood
    ///      for some time compares this with the block time itself.
    mapping(address => uint64) public liveSince;

    /// @notice Stake awaiting release for an address, in wei. Zero means nothing
    ///         pending. Accumulates if an address registers and requests again
    ///         before claiming.
    mapping(address => uint256) public pendingDeposit;

    /// @notice Timestamp from which `pendingDeposit` may be claimed. Zero means
    ///         no pending withdrawal.
    mapping(address => uint256) public releaseAt;

    // ── Events ──────────────────────────────────────────────────────────
    /// @notice `member` registered under a stake.
    /// @param member      The registering wallet.
    /// @param metadataURI The profile address it gave, as given.
    event MemberRegistered(address indexed member, string metadataURI);
    /// @notice A registered `member` published a new profile address.
    /// @param member      The member.
    /// @param metadataURI The new profile address, as given.
    event MemberProfileUpdated(address indexed member, string metadataURI);
    /// @dev The DE-SURFACING signal. Discovery and erasure readers fold this,
    ///      not `MemberWithdrawn` — the member leaves the surface at request
    ///      time, while the funds are still locked.
    /// @param member    The member that asked for its stake back.
    /// @param amount    The stake this request makes pending, in wei.
    /// @param releaseAt The block time from which `withdraw` pays it.
    event MemberWithdrawalRequested(address indexed member, uint256 amount, uint256 releaseAt);
    /// @notice `member` claimed its pending stake after the wait.
    /// @param member The wallet paid.
    /// @param amount The stake returned, in wei.
    event MemberWithdrawn(address indexed member, uint256 amount);

    // ── Errors ──────────────────────────────────────────────────────────
    error AlreadyRegistered();
    error NotRegistered();
    error WrongStake();
    error NothingPending();
    error CooldownActive(uint256 releaseAt);
    error TransferFailed();

    // ── Constructor ─────────────────────────────────────────────────────

    /// @param _registrationDeposit The exact stake `register` takes, in the chain's own currency (wei).
    /// @param _withdrawalCooldown  Seconds a requested withdrawal stays locked.
    constructor(uint256 _registrationDeposit, uint256 _withdrawalCooldown) {
        registrationDeposit = _registrationDeposit;
        withdrawalCooldown = _withdrawalCooldown;
    }

    // ── Views ───────────────────────────────────────────────────────────

    /// @notice Whether `member` currently holds a LIVE registration stake —
    ///         registered and not yet withdrawal-requested. `RpgfMinter` reads
    ///         it for the claimant at the claim. `UsageCounter` reads
    ///         `liveSince` instead, for the seller of each counted order, at
    ///         the count: while a seller's stake is down, or newer than the
    ///         seasoning time, its resolved-but-uncounted trades do not count;
    ///         once it has stood long enough they count in whichever period is
    ///         then open, unless their process was already a use in an
    ///         earlier one (see `UsageCounter._refusal`). The deposit itself
    ///         stays locked for the cooldown.
    /// @param member The wallet asked about.
    /// @return True while `member` holds a live stake.
    function registered(address member) external view returns (bool) {
        return liveSince[member] != 0;
    }

    /// @notice Whether `member` can claim a pending deposit right now.
    /// @dev    THE CHAIN ANSWERS THIS, never a client clock. `releaseAt` is a
    ///         block timestamp; a reader comparing it against wall-clock time is
    ///         wrong whenever the two drift — and on a chain they routinely do,
    ///         which silently disables (or wrongly enables) a claim affordance.
    ///         Same shape as `UsageCounter.periodClosed`: a time-dependent fact
    ///         is a view, so every reader gets the chain's own answer.
    /// @param member The wallet asked about.
    /// @return True when `member` has a pending stake whose wait is over.
    function withdrawable(address member) external view returns (bool) {
        return releaseAt[member] != 0 && block.timestamp >= releaseAt[member];
    }

    // ── Registration ────────────────────────────────────────────────────

    /// @notice Register as a member. Requires msg.value == registrationDeposit.
    ///         Exact match prevents excess currency from being trapped in the contract
    ///         (no sweep function, no owner). Deposit is reclaimable via
    ///         requestWithdrawal() then withdraw().
    /// @param metadataURI  IPFS or HTTPS URI pointing to the member's metadata JSON.
    ///                     The contract emits whatever string it is given, an
    ///                     empty one included, in public and for good: it does
    ///                     not check that the string is an address, and it
    ///                     cannot stop a caller from putting private text
    ///                     there. A registry lists and never admits: a
    ///                     member with an empty or unreadable profile address
    ///                     holds a stake, and a reader has no profile to
    ///                     fetch for it (`docs/DESIGN_DECISIONS.md` § 57).
    function register(string calldata metadataURI) external payable {
        if (liveSince[msg.sender] != 0) revert AlreadyRegistered();
        if (msg.value != registrationDeposit) revert WrongStake();

        liveSince[msg.sender] = uint64(block.timestamp);

        emit MemberRegistered(msg.sender, metadataURI);
    }

    // ── Profile Update ──────────────────────────────────────────────────

    /// @notice Update the metadata URI of a registered member. Caller-only:
    ///         only the registered address can update its own profile. No
    ///         deposit change — the deposit is a spam-protection knob, not a
    ///         metadata-binding knob.
    /// @dev Emits a distinct `MemberProfileUpdated` event so off-chain
    ///      indexers can distinguish registrations from profile updates
    ///      (analytics) while still computing "current metadataURI" as the
    ///      most-recent event of either type for an address.
    /// @param metadataURI  New IPFS or HTTPS URI pointing to the member's metadata JSON.
    function updateProfile(string calldata metadataURI) external {
        if (liveSince[msg.sender] == 0) revert NotRegistered();
        emit MemberProfileUpdated(msg.sender, metadataURI);
    }

    // ── Deposit Withdrawal ──────────────────────────────────────────────

    /// @notice Start reclaiming the registration deposit. Clears the dedup guard
    ///         immediately, so the member de-surfaces and can re-register at
    ///         once — but the stake only becomes claimable after the cooldown.
    /// @dev Splitting de-surfacing from release is deliberate: discovery
    ///      removal and erasure of the published declaration are IMMEDIATE (no
    ///      participant is held on a surface they asked to leave), while the
    ///      capital stays committed for the cooldown so the deposit prices
    ///      identity rather than merely renting it. Requesting again before
    ///      claiming accumulates the amount and restarts the clock on the whole
    ///      pending balance.
    function requestWithdrawal() external {
        if (liveSince[msg.sender] == 0) revert NotRegistered();

        // De-surface immediately — enables clean re-registration
        delete liveSince[msg.sender];

        uint256 amount = registrationDeposit;
        uint256 unlockAt = block.timestamp + withdrawalCooldown;
        pendingDeposit[msg.sender] += amount;
        releaseAt[msg.sender] = unlockAt;

        emit MemberWithdrawalRequested(msg.sender, amount, unlockAt);
    }

    /// @notice Claim a deposit whose cooldown has elapsed.
    function withdraw() external {
        uint256 unlockAt = releaseAt[msg.sender];
        if (unlockAt == 0) revert NothingPending();
        if (block.timestamp < unlockAt) revert CooldownActive(unlockAt);

        uint256 amount = pendingDeposit[msg.sender];
        delete pendingDeposit[msg.sender];
        delete releaseAt[msg.sender];

        emit MemberWithdrawn(msg.sender, amount);

        if (amount > 0) {
            (bool ok,) = msg.sender.call{value: amount}("");
            if (!ok) revert TransferFailed();
        }
    }
}
