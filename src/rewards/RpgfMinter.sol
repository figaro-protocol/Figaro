// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IFlorinMinter} from "src/rewards/IFlorinMinter.sol";

/// @notice The accrual surface this minter pays from. Local-minimal binding.
interface IUsageCounter {
    function periodCount() external view returns (uint256);
    function periodClosed(uint8 period) external view returns (bool);
    function totalScoreIn(uint8 period) external view returns (uint256);
    /// @dev The score of the one tally both paths feed.
    function scoreOf(bytes32 processDesignHash, uint8 period) external view returns (uint256);
}

/// @notice The one MembersRegistry field this contract reads: whether an
///         address holds a live member stake. This contract applies it to the
///         claimant, the designer of record.
interface IMemberStake {
    function registered(address member) external view returns (bool);
}

/// @notice The designer of record of a process design: `ProcessRegistry.bindings`.
interface IProcessDesignAuthor {
    function bindings(bytes32 processDesignHash)
        external
        view
        returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn, string memory contentURI);
}

/// @title RpgfMinter — the designers' reserve, paid to the designers of record of process designs
/// @custom:security-contact figarosecurity@gmail.com
/// @custom:audit-status UNAUDITED — This contract has not been reviewed by an independent security auditor.
///
/// @notice Pays the designer of record of each process design for the
///         resolved processes run from it, once per process design per
///         closed period, out of the 600M reserve. Only process designs are
///         paid: no clause and no registered agreement has a claim here.
///         Usage is counted on chain as it happens by `UsageCounter`, so a
///         period's payout is arithmetic over numbers that are already final.
///         There is nothing to post, nothing to bond and nothing to dispute.
///
/// @dev    HOW MUCH A PERIOD RELEASES. Fixed at deploy:
///           - `periodAmount[p]`, the scheduled budget of each of the first
///             `scheduledPeriods()` periods, zero after them;
///           - `maxRelease`, the most any one period releases;
///           - `openingCeiling`, the most a unit of score earns in period 0,
///             in florin-wei per raw score unit (a raw score of 1e6 is one
///             unit of score).
///         With `carry(−1) = 0`, period `p`'s effective budget is
///         `B(p) = periodAmount[p] + carry(p−1)`, its allocation
///         `alloc(p) = min(B(p), maxRelease, r(p) · S(p))` where `S(p)` is its
///         total score and `r(p)` its ceiling, and what it does not allocate
///         rolls into the next period: `carry(p) = B(p) − alloc(p)`. A claim
///         pays `score · alloc(p) / S(p)`: `score · r(p)` while the ceiling
///         binds, the pro rata share of the budget otherwise. So the supply
///         never runs ahead of the schedule, a thin period cannot hand one
///         actor its whole budget, and what is not allocated waits for a
///         later period.
///
/// @dev    THE CEILING SETS ITSELF, AND ONLY FALLS. `r(0) = openingCeiling`,
///         and as each period is finalized the next ceiling is
///         `r(p+1) = max(r(p) / 2, min(r(p), alloc(p) / S(p)))`, or `r(p)` when
///         `S(p)` is zero, never below one. The same rule runs in all 256
///         periods. While the ceiling binds, the realized rate `alloc(p)/S(p)`
///         is the ceiling and nothing changes; once a period's score asks
///         more than the period releases (the smaller of its budget and the
///         maximum release), the ceiling falls toward the rate that period
///         actually paid, to no less than half of it in one step (the half
///         rounded down, which differs from an exact half by under one
///         florin-wei per raw unit); it never rises. So a
///         period capped by the maximum release lowers it too, and a period
///         with a score but nothing left to release halves it. No price and
///         no setter enters it: the realized rate is a quantity this contract
///         already holds. A florin has no counter-value fixed at deploy, so no
///         table of rates could compare what a unit earns with what it costs
///         to fabricate; a period that shares its budget reveals that rate.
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
///             so they do not roll over;
///           - the carry left after the last period (255): no period follows
///             to allocate it. Under the ceiling, a period allocates at most
///             `r(p) · S(p)`, so with thin use the carry can stay large, and
///             with a ceiling that fell low it drains slowly.
///         Claims never expire.
///
/// @dev    No owner, no pause, no sweep, no parameter that changes after
///         deploy. The reserve is enforced twice: `minted[p] <= alloc[p]` here,
///         and the florin's own cap on this minter.
///
/// @dev DISCLAIMER: This contract is provided as-is, without warranty of any kind, express or implied. No liability is accepted for loss, damages, or bugs. Use at your own risk.
contract RpgfMinter {
    // ── Composition (immutable) ─────────────────────────────────────

    IFlorinMinter public immutable florin;
    IUsageCounter public immutable counter;
    /// @notice MembersRegistry — the claimant's live member stake (`NotLiveMember`).
    IMemberStake public immutable members;
    /// @notice ProcessRegistry — the designer of record of each process design.
    IProcessDesignAuthor public immutable processDesigns;

    /// @notice The most any one period releases, in florin-wei.
    uint256 public immutable maxRelease;
    /// @notice Period 0's ceiling, in florin-wei per raw score unit.
    uint256 public immutable openingCeiling;
    /// @notice The most one period may lower the ceiling: by this factor.
    uint256 public constant CEILING_STEP_DIVISOR = 2;

    /// @notice The scheduled budget of each of the first periods, in
    ///         florin-wei. Set at deploy; no function writes it after.
    uint256[] public periodAmount;

    // ── State ───────────────────────────────────────────────────────

    /// @notice What the last finalized period did not allocate, rolling into
    ///         the next one.
    uint256 public carry;
    /// @notice The number of periods finalized: periods `0 … finalizedThrough − 1`
    ///         have their allocation written.
    uint256 public finalizedThrough;
    /// @notice The present ceiling: the one period `finalizedThrough` will be
    ///         allocated with, in florin-wei per raw score unit. Written only
    ///         at a finalization, by the rule above; never above the ceiling
    ///         before it, never zero. The ceiling a finalized period used is
    ///         in its `PeriodFinalized` event.
    uint256 public ceiling;
    /// @notice A finalized period's allocation, written once.
    mapping(uint8 => uint256) public alloc;
    /// @notice A finalized period's total score, as read when it was finalized.
    mapping(uint8 => uint256) public total;
    /// @notice Florins minted per period: the backstop, `minted[p] <= alloc[p]`.
    mapping(uint8 => uint256) public minted;
    /// @notice period → process design → claimed. A process design is paid
    ///         once per period; it has one designer of record and the registry
    ///         never reassigns it.
    mapping(uint8 => mapping(bytes32 => bool)) public claimed;

    // ── Events ──────────────────────────────────────────────────────

    event Claimed(uint8 indexed periodId, address indexed account, uint256 amount, uint256 score);
    /// @notice A period's allocation was written: `alloc` of `totalScore`,
    ///         under the ceiling `periodCeiling` it used; `carry` rolls into
    ///         the next period, whose ceiling is `nextCeiling`.
    event PeriodFinalized(
        uint8 indexed periodId,
        uint256 alloc,
        uint256 totalScore,
        uint256 carry,
        uint256 periodCeiling,
        uint256 nextCeiling
    );

    // ── Errors ──────────────────────────────────────────────────────

    error ZeroAddress();
    error ZeroMaxRelease();
    error NoScheduledPeriods();
    error TooManyScheduledPeriods(uint256 amounts, uint256 periods);
    /// @notice A zero opening ceiling would allocate nothing, ever.
    error ZeroCeiling();
    /// @notice The claimant holds no live member stake (`MembersRegistry.registered`).
    error NotLiveMember(address account);
    error UnknownPeriod(uint8 periodId);
    error PeriodStillAccruing(uint8 periodId);
    error NoProcessDesigns();
    error DuplicateProcessDesign(bytes32 processDesignHash);
    /// @notice The caller is not the process design's registrant, or its stake was withdrawn.
    error NotDesignerOfRecord(bytes32 processDesignHash, address caller);
    error NothingToClaim();
    error PeriodBudgetExceeded(uint8 periodId);

    // ── Constructor ─────────────────────────────────────────────────

    /// @param _florin          FlorinToken, through the minter interface it registers.
    /// @param _counter         UsageCounter — the accrual this pays from.
    /// @param _members         MembersRegistry — the claimant's live member stake.
    /// @param _processDesigns  ProcessRegistry — the designer of record.
    /// @param _amounts         The scheduled budgets, at least one and at most
    ///                         the counter's period count.
    /// @param _openingCeiling  Period 0's ceiling, in florin-wei per raw score
    ///                         unit, not zero.
    /// @param _maxRelease      The most any one period releases, not zero.
    constructor(
        address _florin,
        address _counter,
        address _members,
        address _processDesigns,
        uint256[] memory _amounts,
        uint256 _openingCeiling,
        uint256 _maxRelease
    ) {
        if (_florin == address(0) || _counter == address(0) || _members == address(0) || _processDesigns == address(0))
        {
            revert ZeroAddress();
        }
        if (_amounts.length == 0) revert NoScheduledPeriods();
        uint256 periods = IUsageCounter(_counter).periodCount();
        if (_amounts.length > periods) revert TooManyScheduledPeriods(_amounts.length, periods);
        if (_openingCeiling == 0) revert ZeroCeiling();
        if (_maxRelease == 0) revert ZeroMaxRelease();
        florin = IFlorinMinter(_florin);
        counter = IUsageCounter(_counter);
        members = IMemberStake(_members);
        processDesigns = IProcessDesignAuthor(_processDesigns);
        periodAmount = _amounts;
        openingCeiling = _openingCeiling;
        ceiling = _openingCeiling;
        maxRelease = _maxRelease;
    }

    // ── Views ───────────────────────────────────────────────────────

    /// @notice Number of claimable periods: the counter's.
    function periodCount() public view returns (uint256) {
        return counter.periodCount();
    }

    /// @notice Number of periods with a scheduled budget.
    function scheduledPeriods() external view returns (uint256) {
        return periodAmount.length;
    }

    /// @notice Period `p`'s own scheduled budget: zero after the schedule.
    function amountOf(uint8 p) public view returns (uint256) {
        return p < periodAmount.length ? periodAmount[p] : 0;
    }

    /// @notice Period `p`'s allocation and total score: as stored once it is
    ///         finalized; otherwise what finalizing every period up to it
    ///         would write now, from the counter's present totals, walking the
    ///         same rule for the carry and the ceiling. Writes nothing.
    function allocation(uint8 p) public view returns (uint256 allocated, uint256 totalScore) {
        if (p < finalizedThrough) return (alloc[p], total[p]);
        uint256 c = carry;
        uint256 r = ceiling;
        for (uint256 q = finalizedThrough; q <= p; ++q) {
            totalScore = counter.totalScoreIn(uint8(q));
            uint256 budget = amountOf(uint8(q)) + c;
            allocated = _allocate(budget, r, totalScore);
            c = budget - allocated;
            r = _nextCeiling(r, allocated, totalScore);
        }
    }

    /// @notice What `account` could claim for `periodId` with `designs`,
    ///         without sending a transaction. A process design already claimed
    ///         in the period counts zero, and a wallet that holds no live
    ///         member stake is quoted zero.
    function claimable(uint8 periodId, address account, bytes32[] calldata designs)
        external
        view
        returns (uint256 amount)
    {
        if (periodId >= periodCount()) revert UnknownPeriod(periodId);
        if (!members.registered(account)) return 0;
        (uint256 allocated, uint256 totalScore) = allocation(periodId);
        (amount,) = _entitlement(periodId, account, designs, allocated, totalScore);
    }

    // ── Finalize and claim ──────────────────────────────────────────

    /// @notice Write the allocation of every period not yet finalized, up to
    ///         and including `upTo`, in order. Anyone may call it, and in
    ///         chunks. Each period must be closed (`PeriodStillAccruing`). A
    ///         period already finalized is left as it is.
    function finalize(uint8 upTo) external {
        _finalizeThrough(upTo);
    }

    /// @notice Mint your share of a closed period for the process designs you
    ///         name. Finalizes every period up to it first. Each process
    ///         design is paid once per period: one already claimed counts
    ///         zero, so a list may name it again and the call mints for the
    ///         rest. `NothingToClaim` when the unclaimed ones score nothing.
    ///         The claimant holds a live member stake (`NotLiveMember`), read
    ///         before any process design.
    /// @param periodId  The period being claimed.
    /// @param designs   Process designs the caller is designer of record for,
    ///                  each checked against the process registry.
    function claim(uint8 periodId, bytes32[] calldata designs) external {
        if (periodId >= periodCount()) revert UnknownPeriod(periodId);
        if (!counter.periodClosed(periodId)) revert PeriodStillAccruing(periodId);
        if (designs.length == 0) revert NoProcessDesigns();
        if (!members.registered(msg.sender)) revert NotLiveMember(msg.sender);

        _finalizeThrough(periodId);
        (uint256 amount, uint256 score) = _entitlement(periodId, msg.sender, designs, alloc[periodId], total[periodId]);
        if (amount == 0) revert NothingToClaim();

        uint256 spent = minted[periodId] + amount;
        if (spent > alloc[periodId]) revert PeriodBudgetExceeded(periodId);

        for (uint256 i = 0; i < designs.length; ++i) {
            claimed[periodId][designs[i]] = true;
        }
        minted[periodId] = spent;

        emit Claimed(periodId, msg.sender, amount, score);

        florin.mint(msg.sender, amount);
    }

    // ── Internals ───────────────────────────────────────────────────

    /// @dev Finalize periods `finalizedThrough … upTo`, each only once closed:
    ///      allocate each under the present ceiling, then step the ceiling.
    ///      A call for a period already final writes nothing (the guard at
    ///      the end): `finalizedThrough`, `carry` and `ceiling` never move back.
    function _finalizeThrough(uint8 upTo) internal {
        uint256 c = carry;
        uint256 r = ceiling;
        uint256 next = finalizedThrough;
        for (uint256 q = next; q <= upTo; ++q) {
            uint8 p = uint8(q);
            if (!counter.periodClosed(p)) revert PeriodStillAccruing(p);
            uint256 totalScore = counter.totalScoreIn(p);
            uint256 budget = amountOf(p) + c;
            uint256 allocated = _allocate(budget, r, totalScore);
            c = budget - allocated;
            uint256 nextCeiling = _nextCeiling(r, allocated, totalScore);
            alloc[p] = allocated;
            total[p] = totalScore;
            emit PeriodFinalized(p, allocated, totalScore, c, r, nextCeiling);
            r = nextCeiling;
        }
        if (uint256(upTo) + 1 > next) {
            carry = c;
            ceiling = r;
            finalizedThrough = uint256(upTo) + 1;
        }
    }

    /// @dev The ceiling after a period that allocated `allocated` of a total
    ///      score `totalScore` under the ceiling `present`:
    ///      `max(present / 2, min(present, allocated / totalScore))`, or
    ///      `present` when `totalScore` is zero, and never below one.
    ///      - The realized rate `allocated / totalScore` rounds DOWN. That is
    ///        safe: a claim of a later period is bounded by that period's own
    ///        allocation, which `_allocate` holds at most ceiling × score, so a
    ///        ceiling one wei lower can only pay less, never more than score
    ///        times the ceiling of its period.
    ///      - Never below one: a zero ceiling would allocate nothing in every
    ///        later period, and with nothing allocated the realized rate would
    ///        stay zero, so the reserve would stop for good. At one it can
    ///        still allocate one wei per raw unit, and it never rises.
    ///      Since `present` is at least one, the result is at most `present`.
    function _nextCeiling(uint256 present, uint256 allocated, uint256 totalScore) internal pure returns (uint256 next) {
        if (totalScore == 0) return present;
        return _stepCeiling(present, allocated / totalScore);
    }

    /// @dev The step itself, from the present ceiling and the realized rate:
    ///      `max(present / CEILING_STEP_DIVISOR, min(present, realized))`,
    ///      never below one. Split from `_nextCeiling` so that its bounds can
    ///      be proved for every input with no division by a symbolic value.
    function _stepCeiling(uint256 present, uint256 realized) internal pure returns (uint256 next) {
        next = realized < present ? realized : present;
        uint256 floor = present / CEILING_STEP_DIVISOR;
        if (next < floor) next = floor;
        if (next == 0) next = 1;
    }

    /// @dev `min(budget, maxRelease, perScore · totalScore)`, computed without
    ///      overflow: a product above the cap is never formed.
    function _allocate(uint256 budget, uint256 perScore, uint256 totalScore) internal view returns (uint256) {
        uint256 cap = budget < maxRelease ? budget : maxRelease;
        if (perScore == 0 || totalScore == 0) return 0;
        if (totalScore > cap / perScore) return cap;
        return perScore * totalScore;
    }

    /// @dev Sum the scores of the caller's process designs not yet claimed in
    ///      the period, and take their share of its allocation. Every entry,
    ///      claimed or not, is checked for duplicates and for the wallet that
    ///      registered it, so a list with one bad entry reverts whole. A duplicate
    ///      reverts rather than being summed: summed, it would let a designer
    ///      repeat one process design until it took the whole allocation.
    ///      Claiming in several calls floors each call's share apart, so it
    ///      can mint at most one wei less per extra call; never more.
    function _entitlement(
        uint8 periodId,
        address account,
        bytes32[] calldata designs,
        uint256 allocated,
        uint256 totalScore
    ) internal view returns (uint256 amount, uint256 score) {
        if (totalScore == 0) return (0, 0);
        for (uint256 i = 0; i < designs.length; ++i) {
            bytes32 design = designs[i];
            for (uint256 j = 0; j < i; ++j) {
                if (designs[j] == design) revert DuplicateProcessDesign(design);
            }
            if (!_isDesigner(design, account)) revert NotDesignerOfRecord(design, account);
            if (claimed[periodId][design]) continue;
            score += counter.scoreOf(design, periodId);
        }
        if (score == 0) return (0, 0);
        amount = (allocated * score) / totalScore;
    }

    /// @dev Designer of record with a live stake: the wallet the process
    ///      registry names as `registeredBy`, only while its stake is not
    ///      withdrawn. The counter reads the same stake at the count and this
    ///      function at the claim, so withdrawing it ends the process design's
    ///      earning and forfeits every closed period not yet claimed. A
    ///      designer claims before it withdraws.
    function _isDesigner(bytes32 design, address account) internal view returns (bool) {
        (address registeredBy,, bool depositWithdrawn,) = processDesigns.bindings(design);
        return registeredBy != address(0) && registeredBy == account && !depositWithdrawn;
    }
}
