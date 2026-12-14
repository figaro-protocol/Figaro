// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IFlorinMinter} from "src/rewards/IFlorinMinter.sol";
import {PROCESS_DESIGN_KIND} from "src/rewards/ProcessDesignKind.sol";

/// @notice The accrual surface this minter pays from. Local-minimal binding.
interface IUsageCounter {
    /// @notice The number of periods the counter has.
    /// @return That number.
    function periodCount() external view returns (uint256);
    /// @notice Whether `period` has ended, so its counts can no longer move.
    /// @param period The period.
    /// @return True once it has ended.
    function periodClosed(uint8 period) external view returns (bool);
    /// @notice The sum of every process design's tally in `period`.
    /// @param period The period.
    /// @return That sum.
    function totalTallyIn(uint8 period) external view returns (uint256);
    /// @dev The tally of the one count both paths feed: sellers served.
    /// @param processDesignHash The process design.
    /// @param period            The period.
    /// @return The process design's count of sellers served in the period.
    function tallyOf(bytes32 processDesignHash, uint8 period) external view returns (uint256);
}

/// @notice The one MembersRegistry field this contract reads: whether an
///         address holds a live member stake. This contract applies it to the
///         claimant, the designer of record.
interface IMemberStake {
    /// @notice `MembersRegistry.registered`.
    /// @param member The wallet asked about.
    /// @return True while `member` holds a live member stake.
    function registered(address member) external view returns (bool);
}

/// @notice The designer of record of a process design: `standing` of the list of keys
///         (`KeyRegistry`), read under the process design kind. It never reads the content
///         address, so the length a registrant chose for it does not change the gas of a claim.
interface IProcessDesignAuthor {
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

/// @title RpgfMinter — the designers' reserve, paid to the designers of record of process designs
/// @custom:security-contact figarosecurity@gmail.com
///
/// @notice Pays the designer of record of each process design its share of
///         each closed half-year, out of the designers' reserve. Only process
///         designs are paid: no clause and no registered agreement has a claim
///         here. Usage is counted on chain as it happens by `UsageCounter`, so
///         a period's payout is arithmetic over numbers that are already final.
///         There is nothing to post, nothing to bond and nothing to dispute.
///
/// @dev    THE RULES, as this contract applies them:
///           1. Each period (a half-year), `1 / divisor` of the florins still
///              in the reserve is released: `alloc(p) = (reserve − released) /
///              divisor`, where `released` is the sum of every earlier period's
///              allocation. A period with no counted use (`total(p) = 0`)
///              releases nothing, and the reserve left is unchanged.
///           2. A process design's tally in a period is its count of sellers
///              served there: one for each (process, seller) the counter
///              counted for it (`UsageCounter.tallyOf`).
///           3. The seasoning of a process design's registration and of each
///              seller's member stake is the counter's gate, at the count.
///           4. A period's allocation is shared among the process designs in
///              proportion to their tallies: a claim pays
///              `alloc(p) · tally / total(p)`, rounded down. The bound of
///              each rounding is below one florin-wei. A claim (the division
///              by `total(p)`) mints less than one florin-wei under its
///              exact share, and that fraction is never minted. A release
///              (the division by `divisor`) is less than one florin-wei
///              under its exact quotient, and that fraction stays in the
///              reserve left, which later releases are computed from.
///              Neither rounding mints above a period's allocation.
///           5. The designer claims whenever it likes; claims never expire.
///         No number in these rules depends on how much use a period had: the
///         release depends only on the reserve left, and the share only on
///         the tallies. No ceiling, no schedule, no maximum release, no floor.
///
/// @dev    FINALIZED IN ORDER. A period's allocation depends on every earlier
///         one, so it is written once, in period order, only for a closed
///         period (`finalize`, which anyone may call, and which `claim` calls
///         up to its period). Each period reads a closed period's total, which
///         can no longer move, so no snapshot is needed.
///
/// @dev    What is never minted:
///           - the share of a process design whose stake was withdrawn before
///             its claim, and the rounding of each claim: both are allocated,
///             and the reserve left does not get them back;
///           - the fraction of the reserve still unreleased after the last
///             period (255): each period with use releases only `1 / divisor`
///             of what is left, so the reserve is never released whole.
///         Claims never expire.
///
/// @dev    No owner, no pause, no sweep, no parameter that changes after
///         deploy. The reserve is enforced twice: allocations sum to at most
///         `reserve` and `minted[p] <= alloc[p]` here, and the florin's own cap
///         on this minter, which the deploy registers equal to `reserve`.
///
/// @dev DISCLAIMER: This contract is provided as-is, without warranty of any kind, express or implied. No liability is accepted for loss, damages, or bugs. Use at your own risk.
contract RpgfMinter {
    // ── Composition (immutable) ─────────────────────────────────────

    IFlorinMinter public immutable florin;
    IUsageCounter public immutable counter;
    /// @notice MembersRegistry — the claimant's live member stake (`NotLiveMember`).
    IMemberStake public immutable members;
    /// @notice The list of keys (`KeyRegistry`), read under `PROCESS_DESIGN_KIND`:
    ///         the designer of record of each process design.
    IProcessDesignAuthor public immutable processDesigns;

    /// @notice The designers' reserve, in florin-wei: the cap the florin
    ///         registers for this minter.
    uint256 public immutable reserve;
    /// @notice Each period with use releases `1 / divisor` of the reserve left.
    uint256 public immutable divisor;

    // ── State ───────────────────────────────────────────────────────

    /// @notice The sum of every finalized period's allocation.
    uint256 public released;
    /// @notice The number of periods finalized: periods `0 … finalizedThrough − 1`
    ///         have their allocation written.
    uint256 public finalizedThrough;
    /// @notice A finalized period's allocation, written once.
    mapping(uint8 => uint256) public alloc;
    /// @notice A finalized period's total tally, as read when it was finalized.
    mapping(uint8 => uint256) public total;
    /// @notice Florins minted per period: the backstop, `minted[p] <= alloc[p]`.
    mapping(uint8 => uint256) public minted;
    /// @notice period → process design → claimed. A process design is paid
    ///         once per period; it has one designer of record and the list
    ///         never reassigns it.
    mapping(uint8 => mapping(bytes32 => bool)) public claimed;

    // ── Events ──────────────────────────────────────────────────────

    /// @notice `account` claimed its share of a period.
    /// @param periodId The period claimed.
    /// @param account  The designer paid.
    /// @param amount   The florins minted to it, in florin-wei.
    /// @param tally    The summed tally of the process designs the claim paid.
    event Claimed(uint8 indexed periodId, address indexed account, uint256 amount, uint256 tally);
    /// @notice A period's allocation was written: `alloc` of `totalTally`
    ///         sellers served; `released` is the sum allocated through it.
    /// @param periodId   The period finalized.
    /// @param alloc      The florins the period releases, in florin-wei.
    /// @param totalTally The period's total tally.
    /// @param released   The sum of the allocations through this period.
    event PeriodFinalized(uint8 indexed periodId, uint256 alloc, uint256 totalTally, uint256 released);

    // ── Errors ──────────────────────────────────────────────────────

    error ZeroAddress();
    error ZeroReserve();
    error ZeroDivisor();
    /// @notice The claimant holds no live member stake (`MembersRegistry.registered`).
    error NotLiveMember(address account);
    error UnknownPeriod(uint8 periodId);
    error PeriodStillAccruing(uint8 periodId);
    error NoProcessDesigns();
    error DuplicateProcessDesign(bytes32 processDesignHash);
    /// @notice The caller is not the process design's registrant, or its stake was withdrawn.
    error NotDesignerOfRecord(bytes32 processDesignHash, address caller);
    error NothingToClaim();
    /// @notice The claim would take what the period minted above what it allocated.
    error MintAboveAllocation(uint8 periodId);

    // ── Constructor ─────────────────────────────────────────────────

    /// @param _florin          FlorinToken, through the minter interface it registers.
    /// @param _counter         UsageCounter — the accrual this pays from.
    /// @param _members         MembersRegistry — the claimant's live member stake.
    /// @param _processDesigns  The list of keys — the designer of record, under the process design kind.
    /// @param _reserve         The designers' reserve, in florin-wei, not zero.
    /// @param _divisor         Each period with use releases `1 / _divisor` of
    ///                         the reserve left; not zero.
    constructor(
        address _florin,
        address _counter,
        address _members,
        address _processDesigns,
        uint256 _reserve,
        uint256 _divisor
    ) {
        if (_florin == address(0) || _counter == address(0) || _members == address(0) || _processDesigns == address(0))
        {
            revert ZeroAddress();
        }
        if (_reserve == 0) revert ZeroReserve();
        if (_divisor == 0) revert ZeroDivisor();
        florin = IFlorinMinter(_florin);
        counter = IUsageCounter(_counter);
        members = IMemberStake(_members);
        processDesigns = IProcessDesignAuthor(_processDesigns);
        reserve = _reserve;
        divisor = _divisor;
    }

    // ── Views ───────────────────────────────────────────────────────

    /// @notice Number of claimable periods: the counter's.
    /// @return The counter's number of periods.
    function periodCount() public view returns (uint256) {
        return counter.periodCount();
    }

    /// @notice Period `p`'s allocation and total tally: as stored once it is
    ///         finalized; otherwise what finalizing every period up to it
    ///         would write now, from the counter's present totals. Writes
    ///         nothing.
    /// @param p The period.
    /// @return allocated  The florins the period releases, in florin-wei.
    /// @return totalTally The period's total tally.
    function allocation(uint8 p) public view returns (uint256 allocated, uint256 totalTally) {
        if (p < finalizedThrough) return (alloc[p], total[p]);
        uint256 r = released;
        for (uint256 q = finalizedThrough; q <= p; ++q) {
            totalTally = counter.totalTallyIn(uint8(q));
            allocated = _allocate(r, totalTally);
            r += allocated;
        }
    }

    /// @notice What `account` could claim for `periodId` with `designs`,
    ///         without sending a transaction. A process design already claimed
    ///         in the period counts zero, and a wallet that holds no live
    ///         member stake is quoted zero.
    /// @param periodId The period.
    /// @param account  The wallet the quote is for.
    /// @param designs  The process designs it would name.
    /// @return amount  What a claim would mint now, in florin-wei.
    function claimable(uint8 periodId, address account, bytes32[] calldata designs)
        external
        view
        returns (uint256 amount)
    {
        if (periodId >= periodCount()) revert UnknownPeriod(periodId);
        if (!members.registered(account)) return 0;
        (uint256 allocated, uint256 totalTally) = allocation(periodId);
        (amount,) = _entitlement(periodId, account, designs, allocated, totalTally);
    }

    // ── Finalize and claim ──────────────────────────────────────────

    /// @notice Write the allocation of every period not yet finalized, up to
    ///         and including `upTo`, in order. Anyone may call it, and in
    ///         chunks. Each period must be closed (`PeriodStillAccruing`). A
    ///         period already finalized is left as it is.
    /// @param upTo The last period to finalize.
    function finalize(uint8 upTo) external {
        _finalizeThrough(upTo);
    }

    /// @notice Mint your share of a closed period for the process designs you
    ///         name. Finalizes every period up to it first. Each process
    ///         design is paid once per period: one already claimed counts
    ///         zero, so a list may name it again and the call mints for the
    ///         rest. `NothingToClaim` when the unclaimed ones served no seller.
    ///         The claimant holds a live member stake (`NotLiveMember`), read
    ///         before any process design.
    /// @param periodId  The period being claimed.
    /// @param designs   Process designs the caller is designer of record for,
    ///                  each checked against the list of keys.
    function claim(uint8 periodId, bytes32[] calldata designs) external {
        if (periodId >= periodCount()) revert UnknownPeriod(periodId);
        if (!counter.periodClosed(periodId)) revert PeriodStillAccruing(periodId);
        if (designs.length == 0) revert NoProcessDesigns();
        if (!members.registered(msg.sender)) revert NotLiveMember(msg.sender);

        _finalizeThrough(periodId);
        (uint256 amount, uint256 tally) = _entitlement(periodId, msg.sender, designs, alloc[periodId], total[periodId]);
        if (amount == 0) revert NothingToClaim();

        uint256 spent = minted[periodId] + amount;
        if (spent > alloc[periodId]) revert MintAboveAllocation(periodId);

        for (uint256 i = 0; i < designs.length; ++i) {
            claimed[periodId][designs[i]] = true;
        }
        minted[periodId] = spent;

        emit Claimed(periodId, msg.sender, amount, tally);

        florin.mint(msg.sender, amount);
    }

    // ── Internals ───────────────────────────────────────────────────

    /// @dev Finalize periods `finalizedThrough … upTo`, each only once closed.
    ///      A call for a period already final writes nothing (the guard at
    ///      the end): `finalizedThrough` and `released` never move back.
    function _finalizeThrough(uint8 upTo) internal {
        uint256 r = released;
        uint256 next = finalizedThrough;
        for (uint256 q = next; q <= upTo; ++q) {
            uint8 p = uint8(q);
            if (!counter.periodClosed(p)) revert PeriodStillAccruing(p);
            uint256 totalTally = counter.totalTallyIn(p);
            uint256 allocated = _allocate(r, totalTally);
            r += allocated;
            alloc[p] = allocated;
            total[p] = totalTally;
            emit PeriodFinalized(p, allocated, totalTally, r);
        }
        if (uint256(upTo) + 1 > next) {
            released = r;
            finalizedThrough = uint256(upTo) + 1;
        }
    }

    /// @dev `(reserve − releasedSoFar) / divisor`, or zero for a period that
    ///      counted no use. `releasedSoFar` never exceeds `reserve`: each step
    ///      adds at most the reserve left.
    function _allocate(uint256 releasedSoFar, uint256 totalTally) internal view returns (uint256) {
        if (totalTally == 0) return 0;
        return (reserve - releasedSoFar) / divisor;
    }

    /// @dev Sum the tallies of the caller's process designs not yet claimed
    ///      in the period, and take their share of its allocation. Every
    ///      entry, claimed or not, is checked for duplicates and for the
    ///      wallet that registered it, so a list with one bad entry reverts
    ///      whole. A duplicate reverts rather than being summed: summed, it
    ///      would let a designer repeat one process design until it took the
    ///      whole allocation. Claiming in several calls floors each call's
    ///      share apart, so it can mint at most one wei less per extra call;
    ///      never more.
    function _entitlement(
        uint8 periodId,
        address account,
        bytes32[] calldata designs,
        uint256 allocated,
        uint256 totalTally
    ) internal view returns (uint256 amount, uint256 tally) {
        if (totalTally == 0) return (0, 0);
        for (uint256 i = 0; i < designs.length; ++i) {
            bytes32 design = designs[i];
            for (uint256 j = 0; j < i; ++j) {
                if (designs[j] == design) revert DuplicateProcessDesign(design);
            }
            if (!_isDesigner(design, account)) revert NotDesignerOfRecord(design, account);
            if (claimed[periodId][design]) continue;
            tally += counter.tallyOf(design, periodId);
        }
        if (tally == 0) return (0, 0);
        amount = (allocated * tally) / totalTally;
    }

    /// @dev Designer of record with a live stake: the wallet the list of keys
    ///      names as `registeredBy` under the process design kind, only while
    ///      its stake is not withdrawn. The counter reads the same stake at the
    ///      count and this function at the claim, so withdrawing it ends the
    ///      process design's earning and forfeits every closed period not yet
    ///      claimed. A designer claims before it withdraws.
    function _isDesigner(bytes32 design, address account) internal view returns (bool) {
        (address registeredBy,, bool depositWithdrawn) = processDesigns.standing(PROCESS_DESIGN_KIND, design);
        return registeredBy != address(0) && registeredBy == account && !depositWithdrawn;
    }
}
