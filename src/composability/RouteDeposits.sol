// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {ExactPull} from "src/core/kernel/ExactPull.sol";
import {Fingerprint} from "./Fingerprint.sol";

/// The parts of FigaroCore this contract reads or calls.
interface IFigaroCore {
    function commit(CommitmentTypes.Commitment calldata c, bytes calldata buyerSig, bytes calldata sellerSig)
        external
        returns (bytes32 processId, bytes32 orderHash);
    function orderStatus(bytes32 orderHash) external view returns (uint8);
    function processes(bytes32 processId)
        external
        view
        returns (address rootBuyer, address token, uint256 runningTotal, uint256 activeOrderCount);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @title RouteDeposits
/// @notice Holds the deposits of a freight route until its orders are signed and committed in FigaroCore.
///
/// A route has legs. Until the close, shippers pledge units and hauliers deposit trucks, each with a deposit. Anyone
/// then states how many trucks run on each leg and which truck takes the last load; the outcome that works and carries
/// the most units stands. Pledges are cut where a truck ends; each piece is one process, with one order a leg. The
/// contract computes every field of every order, takes both sides' signatures and bond tokens, and has each process
/// committed in FigaroCore in one transaction. After signing ends, whoever was ready is made whole from the deposit
/// of whoever was not.
///
/// Where it stands beside the Core (`docs/OPEN_WORLD.md` section 2). It supplies terms: every field of an order,
/// fixed before either party signs it (placement 1). It supplies funding at the Core's pull: it sends each party its
/// bond tokens and relays the commitment both parties signed (placement 2). To learn whether an order was committed
/// it reads the Core's `orderStatus`, whoever sent the commit. The five conditions: it signs for nobody and writes
/// no Core state of its own, since `commit` recovers both signatures itself; it never resolves; it holds no Core bond;
/// it accepts no content under a clause; and what it pays depends on whether an order was committed, never on how
/// a process resolves. So after the commit the Core's two Nash equilibria stand as they do without it.
///
/// No owner, no upgrade, no fee. Not deployed: no deployment record names it.
///
/// Times: pledges and trucks before `closeAt`; outcomes before `outcomeEnd`; orders placed from `outcomeEnd`;
/// signatures before `signEnd`; commits up to and including `commitEnd`, which is the orders' commitDeadline.
///
/// A process is numbered 16 times its pledge's number, plus its piece's.
///
/// Numbers by leg are packed: leg `l` is bits 32*l to 32*l+31 of one word, so a route has at most 8 legs.
///
/// Size: within EIP-170 in the via-IR build CI makes and a deployment would use. The legacy build, which the tests
/// may run on, is larger; a test's chain does not apply the limit.
contract RouteDeposits is ReentrancyGuard, ExactPull {
    using SafeERC20 for IERC20;
    using CommitmentTypes for CommitmentTypes.Commitment;

    // ── What a route fixes ────────────────────────────────────────

    struct Leg {
        uint32 k; // units in a truck
        uint112 start; // price of a unit on an almost empty leg, in the token's smallest unit
        uint112 rise; // what a full leg adds to it
        string itemId; // the line item's id
        string name; // the line item's name: the leg and its unit
        bytes32[] fixedLeaves; // the route's own clauses and the provenance leaf
        bytes32[] keys; // the clauses the shipper fills, the law and the forum among them
    }

    struct Route {
        address token;
        uint64 closeAt;
        uint64 outcomeEnd;
        uint64 signEnd;
        uint64 commitEnd;
        bytes32 commerceKey; // figaro-commerce's clause key
        uint256 nonce; // tells apart two routes that are otherwise the same
        Leg[] legs;
    }

    // ── Entries ───────────────────────────────────────────────────

    /// A pledge as it is passed again: `data` is the hash of the shipper's data hashes, leg by leg.
    struct Pledge {
        address shipper;
        uint32 q;
        uint8 mask; // bit l: the pledge uses leg l
        bytes32 data;
    }

    /// One slot, so kept whole: a running hash would take the same slot. Deleted at its claim once nothing reads it.
    struct Truck {
        address haulier;
        uint32 least;
        bool claimed; // claimed while `place` still reads the haulier
    }

    struct LegState {
        uint32 k;
        uint112 start;
        uint112 rise;
    }

    struct State {
        address token;
        uint8 legs; // 0: no such route
        uint64 keyCounts; // 8 bits a leg
        uint64 closeAt;
        uint64 outcomeEnd;
        uint64 signEnd;
        uint64 commitEnd;
        uint256 trucks; // trucks deposited, by leg
        uint256 n; // the standing outcome, by leg
        uint256 takers; // the truck that takes the last load, by leg
        uint256 loads; // its units, by leg
        uint256 placedLoads; // units of the pledges gone through by `place`, by leg
        uint64 carried; // its units, summed
        uint32 pledges; // pledges made
        uint32 placed; // pledges gone through by `place`
        uint128 tops; // the sum of all legs' highest prices: what a truck deposits for each of its units
    }

    /// An outcome being checked over several transactions; gone once the outcome stands.
    struct Walk {
        uint256 loads;
        uint32 next;
    }

    IFigaroCore public immutable core;

    mapping(bytes32 id => State) internal routes;
    mapping(bytes32 id => mapping(uint256 leg => LegState)) public legs;
    mapping(bytes32 id => mapping(uint256 leg => mapping(uint256 j => Truck))) public trucks;
    /// The running hash after each pledge: hash(i) = keccak(hash(i-1), pledge i), and the route's id before the first.
    mapping(bytes32 id => mapping(uint256 i => bytes32)) public pledgeHash;
    mapping(bytes32 id => mapping(uint256 n => Walk)) public walks;
    /// The hash of the EIP-712 struct hashes of process `p`'s orders, in their order.
    mapping(bytes32 id => mapping(uint256 p => bytes32)) public orders;
    /// Process `p`, packed as below.
    mapping(bytes32 id => mapping(uint256 p => uint256)) public flags;
    /// Bit `i % 256` of word `i / 256`: the deposit of pledge `i`, which had no place, is paid back.
    mapping(bytes32 id => mapping(uint256 word => uint256)) internal pledgeClaimed;

    // bits 0-7: number of orders; 8-55: the leg of each, 3 bits; then one bit, or one for each order (at most 8)
    uint256 internal constant SHIPPER_IN = 1 << 56;
    uint256 internal constant SHIPPER_FAULT = 1 << 57;
    uint256 internal constant HAULIER_IN = 1 << 64;
    uint256 internal constant HAULIER_FAULT = 1 << 80;
    uint256 internal constant FUNDED = 1 << 96;
    uint256 internal constant SHIPPER_CLAIMED = 1 << 112;
    uint256 internal constant HAULIER_CLAIMED = 1 << 128;

    event RouteCreated(bytes32 indexed id, Route route);
    event Pledged(bytes32 indexed id, uint256 indexed i, Pledge pledge, bytes32[] dataHashes);
    event TruckDeposited(bytes32 indexed id, uint256 indexed leg, uint256 j, address haulier, uint32 least);
    event OutcomeStands(bytes32 indexed id, uint256 n, uint256 takers, uint256 loads, uint256 carried);
    event OrderMade(bytes32 indexed id, uint256 indexed p, uint256 o, CommitmentTypes.Commitment c);
    event HandedIn(bytes32 indexed id, uint256 indexed p, uint256 o, address party, bytes signature);
    event NotReady(bytes32 indexed id, uint256 indexed p, uint256 o, bool haulier);
    event ProcessCommitted(bytes32 indexed id, uint256 indexed p);
    event Paid(bytes32 indexed id, address indexed party, uint256 amount);

    error BadRoute();
    error BadEntry();
    error WrongTime();
    error WrongEntries();
    error NotPossible();
    error DoesNotWork(uint256 leg);
    error NotBetter();
    error WrongOrder();
    error WrongSignature();
    error NoApproval();
    error AlreadyDone();
    error NotAllReady();
    error NothingToClaim();
    /// Raised inside a commit attempt: a side of order `o` cannot be bonded, by its own doing.
    error Unready(uint256 o, bool haulier);

    constructor(address core_) {
        core = IFigaroCore(core_);
    }

    /// A route's state. `legs` is 0 when there is no such route.
    function route(bytes32 id) external view returns (State memory) {
        return routes[id];
    }

    // ── 0. The route ──────────────────────────────────────────────

    function createRoute(Route calldata r) external returns (bytes32 id) {
        id = keccak256(abi.encode(r));
        State storage s = routes[id];
        uint256 count = r.legs.length;
        if (
            s.legs != 0 || count == 0 || count > 8 || r.closeAt <= block.timestamp || r.outcomeEnd <= r.closeAt
                || r.signEnd <= r.outcomeEnd || r.commitEnd <= r.signEnd
        ) revert BadRoute();
        uint64 keyCounts = 0;
        uint256 tops = 0;
        for (uint256 l; l < count; ++l) {
            Leg calldata g = r.legs[l];
            if (g.k == 0 || g.start == 0 || g.rise > g.start) revert BadRoute();
            // Bounded, so that no route can make `place` too heavy for one pledge and lock its deposits.
            if (g.fixedLeaves.length + g.keys.length > 32) revert BadRoute();
            _plain(g.itemId);
            _plain(g.name);
            legs[id][l] = LegState(g.k, g.start, g.rise);
            tops += uint256(g.start) + g.rise;
            keyCounts |= uint64(g.keys.length << (8 * l));
        }
        (s.token, s.legs, s.keyCounts) = (r.token, uint8(count), keyCounts);
        (s.closeAt, s.outcomeEnd, s.signEnd, s.commitEnd) = (r.closeAt, r.outcomeEnd, r.signEnd, r.commitEnd);
        s.tops = uint128(tops); // at most 8 legs of two 112-bit prices each
        emit RouteCreated(id, r);
    }

    /// The names go into JSON as they are, so only characters JSON does not escape.
    function _plain(string calldata t) private pure {
        bytes calldata b = bytes(t);
        if (b.length == 0 || b.length > 64) revert BadRoute();
        for (uint256 i; i < b.length; ++i) {
            if (uint8(b[i]) < 0x20 || uint8(b[i]) > 0x7e || b[i] == '"' || b[i] == "\\") revert BadRoute();
        }
    }

    // ── 1. Until the close ────────────────────────────────────────

    /// `dataHashes`: one for each clause the shipper fills, leg by leg in order.
    /// `q` fits one truck of each leg, so a pledge is cut at most once a leg.
    function pledge(bytes32 id, uint32 q, uint8 mask, bytes32[] calldata dataHashes)
        external
        nonReentrant
        returns (uint256 i)
    {
        State storage s = routes[id];
        if (s.legs == 0 || block.timestamp >= s.closeAt) revert WrongTime();
        if (q == 0 || mask == 0 || uint256(mask) >> s.legs != 0) revert BadEntry();
        uint256 keyCount = 0;
        uint256 deposit = 0;
        for (uint256 l; l < 8; ++l) {
            if (mask >> l & 1 == 0) continue;
            LegState memory g = legs[id][l];
            if (q > g.k) revert BadEntry();
            deposit += uint256(q) * _top(g);
            keyCount += uint8(s.keyCounts >> (8 * l));
        }
        if (dataHashes.length != keyCount) revert BadEntry();

        Pledge memory p = Pledge(msg.sender, q, mask, keccak256(abi.encodePacked(dataHashes)));
        i = s.pledges++;
        pledgeHash[id][i] = keccak256(abi.encode(i == 0 ? id : pledgeHash[id][i - 1], p));
        emit Pledged(id, i, p, dataHashes);
        _pullExact(IERC20(s.token), msg.sender, deposit);
    }

    /// The deposit covers every leg's top, because a haulier that is missing pays the others of its processes too.
    function depositTruck(bytes32 id, uint256 l, uint32 least) external nonReentrant returns (uint256 j) {
        State storage s = routes[id];
        if (block.timestamp >= s.closeAt) revert WrongTime();
        LegState memory g = legs[id][l];
        if (l >= s.legs || least == 0 || least > g.k) revert BadEntry();
        j = _lane(s.trucks, l);
        if (j == type(uint32).max) revert BadEntry();
        s.trucks += 1 << (32 * l);
        trucks[id][l][j] = Truck(msg.sender, least, false);
        emit TruckDeposited(id, l, j, msg.sender, least);
        _pullExact(IERC20(s.token), msg.sender, uint256(g.k) * s.tops);
    }

    // ── 2. The outcome ────────────────────────────────────────────

    /// State the outcome `n` with its `takers`, passing the pledges again from number `from`. All of them in one call, or in
    /// several: the work done on an `n` is kept, whoever did it, and pledges already gone through are skipped.
    /// The standing `n` can be stated again without pledges, to name earlier takers.
    function stateOutcome(bytes32 id, uint256 n, uint256 takers, uint256 from, Pledge[] calldata ps) external {
        State storage s = routes[id];
        if (block.timestamp < s.closeAt || block.timestamp >= s.outcomeEnd) revert WrongTime();
        uint256 count = s.legs;
        uint256 carried = s.carried;
        uint256 loads;
        if (carried != 0 && n == s.n) {
            loads = s.loads;
            uint256 old = s.takers;
            if (takers == old) revert NotBetter();
            for (uint256 l; l < count; ++l) {
                if (_lane(takers, l) > _lane(old, l)) revert NotBetter();
            }
        } else {
            uint256 caps = _caps(id, s, n, count);
            Walk storage w = walks[id][n];
            uint256 next = w.next;
            loads = w.loads;
            _check(id, s, from, next, ps);
            uint256 end = from + ps.length;
            for (; next < end; ++next) {
                loads = _fill(caps, loads, ps[next - from]);
            }
            if (next < s.pledges) {
                (w.loads, w.next) = (loads, uint32(next));
                return;
            }
            // The walk is over. If the outcome does not stand the call fails and the walk is kept; if it stands,
            // nothing reads the walk again: stated once more, this `n` is walked from the start.
            delete walks[id][n];
            uint256 sum = 0;
            for (uint256 l; l < count; ++l) {
                sum += _lane(loads, l);
            }
            if (sum <= carried) revert NotBetter();
            carried = sum;
        }
        _checkTakers(id, s, n, takers, loads, count);
        (s.n, s.takers, s.loads, s.carried) = (n, takers, loads, uint64(carried));
        emit OutcomeStands(id, n, takers, loads, carried);
    }

    /// On each leg that runs, the first trucks are full, something is left for the last one, and the truck named takes
    /// it. The trucks are not walked: whoever knows of an earlier taker names it.
    function _checkTakers(bytes32 id, State storage s, uint256 n, uint256 takers, uint256 loads, uint256 count)
        private
        view
    {
        if (count < 8 && takers >> (32 * count) != 0) revert NotPossible();
        for (uint256 l; l < count; ++l) {
            uint256 nl = _lane(n, l);
            uint256 t = _lane(takers, l);
            if (nl == 0) {
                if (t != 0) revert NotPossible();
                continue;
            }
            if (t < nl - 1 || t >= _lane(s.trucks, l)) revert NotPossible();
            uint256 full = (nl - 1) * legs[id][l].k;
            uint256 load = _lane(loads, l);
            // No truck accepts less than one unit, so an empty last truck never works.
            if (load < full + trucks[id][l][t].least) revert DoesNotWork(l);
        }
    }

    /// The units each leg can carry with `n`, by leg.
    function _caps(bytes32 id, State storage s, uint256 n, uint256 count) private view returns (uint256 caps) {
        if (count < 8 && n >> (32 * count) != 0) revert NotPossible();
        uint256 there = s.trucks;
        for (uint256 l; l < count; ++l) {
            uint256 nl = _lane(n, l);
            if (nl == 0) continue;
            uint256 cap = nl * legs[id][l].k;
            if (nl > _lane(there, l) || cap > type(uint32).max) revert NotPossible();
            caps |= cap << (32 * l);
        }
    }

    /// The pledges passed are the ones made, from number `from`, and leave no gap after `next`.
    function _check(bytes32 id, State storage s, uint256 from, uint256 next, Pledge[] calldata ps) private view {
        uint256 end = from + ps.length;
        if (from > next || end < next || end > s.pledges) revert WrongEntries();
        if (ps.length == 0) return;
        bytes32 h = from == 0 ? id : pledgeHash[id][from - 1];
        for (uint256 x; x < ps.length; ++x) {
            h = keccak256(abi.encode(h, ps[x]));
        }
        if (h != pledgeHash[id][end - 1]) revert WrongEntries();
    }

    /// `RouteBest.fill`, one step: the pledge is placed if every leg it uses has room, and nowhere otherwise.
    function _fill(uint256 caps, uint256 loads, Pledge calldata p) private pure returns (uint256) {
        (uint256 q, uint256 mask) = (p.q, p.mask);
        uint256 grown = loads;
        for (uint256 l; mask != 0; (++l, mask >>= 1)) {
            if (mask & 1 == 0) continue;
            if (_lane(loads, l) + q > _lane(caps, l)) return loads;
            grown += q << (32 * l);
        }
        return grown;
    }

    // ── 3. The orders ─────────────────────────────────────────────

    /// Go through the pledges with the final outcome and make the orders of each placed pledge. In one call or several, by
    /// anyone. `data[x]`: the data hashes of pledge `from + x`, read only when it is placed.
    function place(bytes32 id, Route calldata r, uint256 from, Pledge[] calldata ps, bytes32[][] calldata data)
        external
    {
        State storage s = routes[id];
        if (keccak256(abi.encode(r)) != id || data.length != ps.length) revert WrongEntries();
        if (s.legs == 0 || block.timestamp < s.outcomeEnd || s.carried == 0) revert WrongTime();
        uint256 next = s.placed;
        _check(id, s, from, next, ps);
        Placing memory q = Placing(id, core.DOMAIN_SEPARATOR(), _caps(id, s, s.n, s.legs), s.placedLoads, from, next);
        _placeEach(q, r, ps, data);
        (s.placedLoads, s.placed) = (q.loads, uint32(q.next));
    }

    function _placeEach(Placing memory q, Route calldata r, Pledge[] calldata ps, bytes32[][] calldata data) private {
        uint256 end = q.from + ps.length;
        uint256 mem;
        assembly ("memory-safe") {
            mem := mload(0x40)
        }
        for (; q.next < end; ++q.next) {
            uint256 x = q.next - q.from;
            uint256 grown = _fill(q.caps, q.loads, ps[x]);
            if (grown == q.loads) continue;
            _makeOrders(q, r, q.next, ps[x], data[x]);
            q.loads = grown;
            assembly ("memory-safe") {
                mstore(0x40, mem)
            } // each pledge's work is done with its memory
        }
    }

    /// What `place` carries from one pledge to the next.
    struct Placing {
        bytes32 id;
        bytes32 domain;
        uint256 caps; // the units each leg can carry, by leg
        uint256 loads; // the units of the pledges placed before, by leg
        uint256 from; // the number of the first pledge passed
        uint256 next; // the pledge to go through next
    }

    struct Making {
        bytes32 id;
        bytes32 domain;
        bytes32 commerceKey;
        uint256 loads; // the units before this pledge, by leg
        uint256 takers;
        uint256 n;
        uint256 mask;
        uint256 done; // units of the pledge in the pieces before
        uint256 units; // of this piece, on each of its legs
        uint256 p; // the process
        CommitmentTypes.Commitment c;
        bytes32[][] leaves; // by leg: the leaves every piece has, with two places left
    }

    function _makeOrders(Placing memory q, Route calldata r, uint256 i, Pledge calldata p, bytes32[] calldata data)
        private
    {
        if (keccak256(abi.encodePacked(data)) != p.data) revert WrongEntries();
        Making memory m = _making(q, r, p);
        m.leaves = _pledgeLeaves(r, p.mask, data);
        m.p = 16 * i;
        while (m.done < p.q) {
            // The piece ends where the first of its trucks does.
            m.units = p.q - m.done;
            for (uint256 l; l < r.legs.length; ++l) {
                if (m.mask >> l & 1 == 0) continue;
                uint256 k = r.legs[l].k;
                uint256 room = k - (_lane(m.loads, l) + m.done) % k;
                if (room < m.units) m.units = room;
            }
            _makeProcess(m, r);
            m.done += m.units;
            ++m.p;
        }
    }

    /// What every order of one pledge has in common.
    function _making(Placing memory q, Route calldata r, Pledge calldata p) private view returns (Making memory m) {
        (m.id, m.domain, m.commerceKey, m.loads, m.mask) = (q.id, q.domain, r.commerceKey, q.loads, p.mask);
        (m.takers, m.n) = (routes[q.id].takers, routes[q.id].n);
        (m.c.buyer, m.c.token, m.c.commitDeadline) = (p.shipper, r.token, r.commitEnd);
    }

    function _pledgeLeaves(Route calldata r, uint256 mask, bytes32[] calldata data)
        private
        pure
        returns (bytes32[][] memory leaves)
    {
        leaves = new bytes32[][](r.legs.length);
        uint256 d = 0;
        for (uint256 l; l < r.legs.length; ++l) {
            if (mask >> l & 1 == 0) continue;
            Leg calldata g = r.legs[l];
            uint256 f = g.fixedLeaves.length;
            bytes32[] memory a = new bytes32[](f + g.keys.length + 2);
            for (uint256 x; x < f; ++x) {
                a[x] = g.fixedLeaves[x];
            }
            for (uint256 x; x < g.keys.length; ++x) {
                a[f + x] = Fingerprint.clauseLeaf(g.keys[x], data[d++]);
            }
            leaves[l] = a;
        }
    }

    /// One order a leg, each after the order of the leg before. Of the orders the contract keeps one hash.
    function _makeProcess(Making memory m, Route calldata r) private {
        (m.c.processId, m.c.runningTotal) = (bytes32(0), 0);
        bytes32[] memory follows = new bytes32[](0);
        bytes32[] memory hashes = new bytes32[](r.legs.length);
        uint256 f = 0;
        uint256 o = 0;
        for (uint256 l; l < r.legs.length; ++l) {
            if (m.mask >> l & 1 == 0) continue;
            bytes32 h;
            (hashes[o], h) = _makeOrder(m, r.legs[l], l, o, follows);
            follows = new bytes32[](1);
            follows[0] = h;
            f |= l << (8 + 3 * o++);
        }
        assembly ("memory-safe") {
            mstore(hashes, o) // the orders made: one for each leg the pledge uses
        }
        orders[m.id][m.p] = keccak256(abi.encodePacked(hashes));
        flags[m.id][m.p] = f | o;
    }

    function _makeOrder(Making memory m, Leg calldata g, uint256 l, uint256 o, bytes32[] memory follows)
        private
        returns (bytes32 structHash, bytes32 orderHash)
    {
        uint256 truck = (_lane(m.loads, l) + m.done) / g.k;
        if (truck + 1 == _lane(m.n, l)) truck = _lane(m.takers, l);
        uint256 price = priceOf(m.id, l);

        uint256 many = m.leaves[l].length;
        bytes32[] memory leaves = new bytes32[](many);
        for (uint256 y; y < many - 2; ++y) {
            leaves[y] = m.leaves[l][y];
        }
        leaves[many - 2] =
            Fingerprint.clauseLeaf(m.commerceKey, Fingerprint.commerceData(g.itemId, g.name, m.units, price));
        leaves[many - 1] = Fingerprint.topologyLeaf(follows);

        CommitmentTypes.Commitment memory c = m.c;
        c.seller = trucks[m.id][l][truck].haulier;
        c.payment = m.units * price;
        c.runningTotal += c.payment;
        c.checkoutHash = Fingerprint.root(leaves);
        c.salt = uint256(keccak256(abi.encode(m.id, m.p, o)));
        structHash = c.hashStruct();
        emit OrderMade(m.id, m.p, o, c);
        if (o == 0) c.processId = CommitmentTypes.rootProcessId(m.domain, structHash);
        orderHash = CommitmentTypes.orderHashOf(c.processId, structHash);
    }

    /// The one price of a unit on leg `l` with the standing outcome; 0 on a leg that does not run.
    function priceOf(bytes32 id, uint256 l) public view returns (uint256) {
        State storage s = routes[id];
        LegState memory g = legs[id][l];
        uint256 load = _lane(s.loads, l);
        return load == 0 ? 0 : g.start + uint256(g.rise) * (load - 1) / (_lane(s.n, l) * g.k);
    }

    // ── 4. Signing ────────────────────────────────────────────────

    /// The shipper's side of process `p`: every order of it at once. The tokens come from the caller: twice
    /// each payment, less the deposit that stands behind the order.
    function handInShipper(bytes32 id, uint256 p, CommitmentTypes.Commitment[] calldata cs, bytes[] calldata sigs)
        external
        nonReentrant
    {
        State storage s = routes[id];
        if (block.timestamp >= s.signEnd) revert WrongTime();
        uint256 f = flags[id][p];
        if (f & SHIPPER_IN != 0 && f & SHIPPER_FAULT == 0) revert AlreadyDone();
        if (uint8(f) == 0 || cs.length != uint8(f) || sigs.length != uint8(f)) revert WrongOrder();
        bytes32[] memory hashes = _checkOrders(id, p, cs);
        bytes32 domain = core.DOMAIN_SEPARATOR();
        uint256 bond = 0;
        uint256 have = 0;
        for (uint256 o; o < cs.length; ++o) {
            _checkSignature(id, p, o, hashes[o], cs[o].buyer, sigs[o], domain);
            // An order that went to the Core from the wallets, its deposit already paid back: nothing more stands
            // behind it, and no claim could give back what was pulled for it.
            if (f & (SHIPPER_CLAIMED << o) != 0) continue;
            bond += 2 * cs[o].payment;
            have += _units(id, f, o, cs[o]) * _top(legs[id][_legOf(f, o)]);
        }
        if (IERC20(s.token).allowance(cs[0].buyer, address(core)) < bond) revert NoApproval();
        flags[id][p] = (f | SHIPPER_IN) & ~SHIPPER_FAULT;
        if (f & SHIPPER_IN == 0) _pullExact(IERC20(s.token), msg.sender, bond - have);
    }

    struct Signed {
        uint256 p;
        uint256 o;
        CommitmentTypes.Commitment c;
        bytes signature;
        bytes32[] hashes; // the EIP-712 struct hashes of all the orders of process `p`, in their order
    }

    /// A haulier's side of any number of orders. The tokens come from the caller: twice each running total, less the
    /// deposit that stands behind the order.
    function handInHaulier(bytes32 id, Signed[] calldata xs) external nonReentrant {
        State storage s = routes[id];
        if (block.timestamp >= s.signEnd) revert WrongTime();
        bytes32 domain = core.DOMAIN_SEPARATOR();
        uint256 due = 0;
        for (uint256 x; x < xs.length; ++x) {
            Signed calldata g = xs[x];
            uint256 f = flags[id][g.p];
            if (g.o >= uint8(f)) revert WrongOrder();
            bool was = f & (HAULIER_IN << g.o) != 0;
            // Passed over, not refused: signatures can be read before they arrive, and a stranger that hands in one of a list
            // first must not make the rest of it fail.
            if (was && f & (HAULIER_FAULT << g.o) == 0) continue;
            bytes32 structHash = g.c.hashStruct();
            if (
                g.hashes.length != uint8(f) || g.hashes[g.o] != structHash
                    || keccak256(abi.encodePacked(g.hashes)) != orders[id][g.p]
            ) revert WrongOrder();
            _checkSignature(id, g.p, g.o, structHash, g.c.seller, g.signature, domain);
            uint256 bond = 2 * g.c.runningTotal;
            if (IERC20(s.token).allowance(g.c.seller, address(core)) < bond) revert NoApproval();
            if (!was) due += _haulierHolds(id, f, g.o, g.c) - _units(id, f, g.o, g.c) * s.tops;
            flags[id][g.p] = (f | HAULIER_IN << g.o) & ~(HAULIER_FAULT << g.o);
        }
        _pullExact(IERC20(s.token), msg.sender, due);
    }

    function _checkSignature(
        bytes32 id,
        uint256 p,
        uint256 o,
        bytes32 structHash,
        address party,
        bytes calldata signature,
        bytes32 domain
    ) private {
        // The Core's own library and its own digest, so a signature taken here is one the Core takes.
        if (ECDSA.recover(CommitmentTypes.rootProcessId(domain, structHash), signature) != party) {
            revert WrongSignature();
        }
        emit HandedIn(id, p, o, party, signature);
    }

    /// `cs` are the orders made for process `p`, all of them in their order. Returns their struct hashes.
    function _checkOrders(bytes32 id, uint256 p, CommitmentTypes.Commitment[] calldata cs)
        private
        view
        returns (bytes32[] memory hashes)
    {
        hashes = new bytes32[](cs.length);
        for (uint256 o; o < cs.length; ++o) {
            hashes[o] = cs[o].hashStruct();
        }
        if (keccak256(abi.encodePacked(hashes)) != orders[id][p]) revert WrongOrder();
    }

    function _legOf(uint256 f, uint256 o) private pure returns (uint256) {
        return f >> (8 + 3 * o) & 7;
    }

    function _units(bytes32 id, uint256 f, uint256 o, CommitmentTypes.Commitment calldata c)
        private
        view
        returns (uint256)
    {
        return c.payment / priceOf(id, _legOf(f, o));
    }

    /// What the contract holds for a haulier's order once it is handed in: the bond, or the deposit behind the order when
    /// that is more. The shipper's bond is never less than its deposit.
    function _haulierHolds(bytes32 id, uint256 f, uint256 o, CommitmentTypes.Commitment calldata c)
        private
        view
        returns (uint256)
    {
        uint256 deposit = _units(id, f, o, c) * routes[id].tops;
        return deposit > 2 * c.runningTotal ? deposit : 2 * c.runningTotal;
    }

    /// Have process `p` committed. Anyone may, once every side is in. If a side cannot be bonded by its own
    /// doing, nothing is committed and that side is marked not ready, for good once `signEnd` has passed.
    function commitProcess(
        bytes32 id,
        uint256 p,
        CommitmentTypes.Commitment[] calldata cs,
        bytes[] calldata shipperSigs,
        bytes[] calldata haulierSigs
    ) external nonReentrant returns (bool) {
        uint256 f = _allIn(id, p, cs);
        // A call to itself, so that a failure undoes the orders before it and still leaves its mark.
        try this.commitAll(id, p, cs, shipperSigs, haulierSigs) {
            emit ProcessCommitted(id, p);
            return true;
        } catch (bytes memory why) {
            _markUnready(id, p, f, cs, why);
            return false;
        }
    }

    /// Process `p` can be sent to the Core: its orders are `cs`, every side is in, and it was not sent before.
    function _allIn(bytes32 id, uint256 p, CommitmentTypes.Commitment[] calldata cs) private view returns (uint256 f) {
        f = flags[id][p];
        uint256 count = uint8(f);
        if (count == 0 || cs.length != count) revert WrongOrder();
        if (!_shipperReady(f)) revert NotAllReady();
        _checkOrders(id, p, cs);
        for (uint256 o; o < count; ++o) {
            // An order that is in the Core already needs nothing more from its haulier.
            if (!_haulierReady(f, o) && !_committed(cs[o])) revert NotAllReady();
        }
        if (f / FUNDED & ((1 << count) - 1) != 0) revert AlreadyDone();
        if (block.timestamp > routes[id].commitEnd) revert WrongTime();
    }

    /// The commit failed. A side is marked only by what the chain says of it. The failure's own bytes name nobody:
    /// the call passed through the token, and a token that calls its holder lets a party write them. So they are read
    /// only as a sign that a side may be short, and when the chain shows none short the failure is passed on.
    function _markUnready(bytes32 id, uint256 p, uint256 f, CommitmentTypes.Commitment[] calldata cs, bytes memory why)
        private
    {
        uint256 marked = why.length == 68 && bytes4(why) == Unready.selector ? _short(id, p, f, cs) : f;
        if (marked == f) {
            assembly ("memory-safe") {
                revert(add(why, 32), mload(why))
            }
        }
        flags[id][p] = marked;
    }

    /// The sides the chain shows short for the orders still to send, taken in their order as `commitAll` takes them:
    /// the shipper when the process in the Core no longer takes the next order, and each side whose approval to the
    /// Core is less than what these orders pull from it up to and including this one.
    function _short(bytes32 id, uint256 p, uint256 f, CommitmentTypes.Commitment[] calldata cs)
        private
        returns (uint256)
    {
        IERC20 token = IERC20(routes[id].token);
        address buyer = cs[0].buyer;
        uint256 sent = 0; // bit o: order o is still to send
        uint256 pulled = 0; // from the shipper, by the orders before
        uint256 total = 0; // the process in the Core as the orders before leave it
        uint256 open = 0;
        for (uint256 o; o < cs.length; ++o) {
            CommitmentTypes.Commitment calldata c = cs[o];
            if (_committed(c)) continue;
            if (o > 0) {
                if (sent == 0) (,, total, open) = core.processes(c.processId);
                if (open == 0 || total != c.runningTotal - c.payment) f = _mark(id, p, f, o, false);
            }
            (total, open) = (c.runningTotal, 1);
            pulled += 2 * c.payment;
            if (c.seller == buyer) pulled += 2 * c.runningTotal;
            else if (_haulierShort(token, cs, sent, o)) f = _mark(id, p, f, o, true);
            if (token.allowance(buyer, address(core)) < pulled) f = _mark(id, p, f, o, false);
            sent |= 1 << o;
        }
        return f;
    }

    /// The haulier of order `o` has approved the Core for less than the orders still to send (`sent`) pull from it up
    /// to and including this one.
    function _haulierShort(IERC20 token, CommitmentTypes.Commitment[] calldata cs, uint256 sent, uint256 o)
        private
        view
        returns (bool)
    {
        address haulier = cs[o].seller;
        uint256 needs = 2 * cs[o].runningTotal;
        for (uint256 x; x < o; ++x) {
            if (sent >> x & 1 == 1 && cs[x].seller == haulier) needs += 2 * cs[x].runningTotal;
        }
        return token.allowance(haulier, address(core)) < needs;
    }

    function _mark(bytes32 id, uint256 p, uint256 f, uint256 o, bool haulier) private returns (uint256) {
        uint256 bit = haulier ? HAULIER_FAULT << o : SHIPPER_FAULT;
        if (f & bit == 0) emit NotReady(id, p, o, haulier);
        return f | bit;
    }

    /// Only this contract calls it, from `commitProcess`.
    function commitAll(
        bytes32 id,
        uint256 p,
        CommitmentTypes.Commitment[] calldata cs,
        bytes[] calldata shipperSigs,
        bytes[] calldata haulierSigs
    ) external {
        if (msg.sender != address(this)) revert NotPossible();
        uint256 funded = 0;
        for (uint256 o; o < cs.length; ++o) {
            // Someone may have committed it in the Core directly, bonded from the parties' own wallets.
            if (_committed(cs[o])) continue;
            funded |= FUNDED << o;
        }
        // Marked before the Core is called: a commit that fails undoes the mark with everything else.
        flags[id][p] |= funded;
        for (uint256 o = 0; o < cs.length; ++o) {
            if (funded & (FUNDED << o) == 0) continue;
            _bond(id, p, o, cs[o]);
            core.commit(cs[o], shipperSigs[o], haulierSigs[o]);
        }
    }

    /// Send both sides of order `o` what the Core is about to pull from them.
    function _bond(bytes32 id, uint256 p, uint256 o, CommitmentTypes.Commitment calldata c) private {
        IERC20 token = IERC20(routes[id].token);
        if (o > 0) {
            // Only the shipper, by its signature or its call, can have moved the process: resolved it early, or
            // added an order that is not the route's. The next order then no longer fits, and that is its doing.
            (,, uint256 total, uint256 open) = core.processes(c.processId);
            if (open == 0 || total != c.runningTotal - c.payment) revert Unready(o, false);
        }
        (uint256 b, uint256 h) = (2 * c.payment, 2 * c.runningTotal); // the Core's two bonds
        if (token.allowance(c.buyer, address(core)) < (c.buyer == c.seller ? b + h : b)) revert Unready(o, false);
        if (token.allowance(c.seller, address(core)) < h) revert Unready(o, true);
        token.safeTransfer(c.buyer, b);
        token.safeTransfer(c.seller, _haulierHolds(id, flags[id][p], o, c)); // the bond, and what is left of the deposit
    }

    // ── 5. What goes back ─────────────────────────────────────────

    /// One side's deposit and tokens for order `o` of process `p`, whose orders are `cs`. Paid to that side, whoever
    /// calls. At once when the order is in the Core and the side was ready; otherwise after the last moment it could be.
    ///
    /// In a process with orders outside the Core, for those orders:
    /// - the shipper was not ready: it pays each ready haulier its order's payment;
    /// - the shipper was ready and hauliers were not: each of these pays the shipper its own order's payment, and in equal
    ///   shares they pay each ready haulier its order's payment.
    function claimOrder(bytes32 id, uint256 p, uint256 o, CommitmentTypes.Commitment[] calldata cs, bool haulier)
        external
        nonReentrant
    {
        uint256 f = _markClaimed(id, p, o, cs, haulier);
        CommitmentTypes.Commitment calldata c = cs[o];
        uint256 amount = _held(id, f, o, c, haulier);
        bool inCore = _committed(c);
        if (!inCore || (haulier && !_haulierReady(f, o))) {
            if (block.timestamp <= routes[id].commitEnd) revert WrongTime();
            amount = haulier ? _haulierSettled(f, o, cs, amount, inCore) : _shipperSettled(f, o, c, amount, inCore);
        }
        _pay(id, routes[id], haulier ? c.seller : c.buyer, amount);
    }

    /// Order `o` of process `p`, whose orders are `cs`, has something to claim for that side; it is marked claimed.
    function _markClaimed(bytes32 id, uint256 p, uint256 o, CommitmentTypes.Commitment[] calldata cs, bool haulier)
        private
        returns (uint256 f)
    {
        f = flags[id][p];
        uint256 count = uint8(f);
        uint256 claimed = (haulier ? HAULIER_CLAIMED : SHIPPER_CLAIMED) << o;
        if (o >= count || cs.length != count) revert WrongOrder();
        if (f & (FUNDED << o) != 0 || f & claimed != 0) revert NothingToClaim();
        _checkOrders(id, p, cs);
        flags[id][p] = f | claimed;
    }

    /// What the contract holds for one side of order `o`: its deposit, or what it handed in.
    function _held(bytes32 id, uint256 f, uint256 o, CommitmentTypes.Commitment calldata c, bool haulier)
        private
        view
        returns (uint256 amount)
    {
        amount = _units(id, f, o, c) * (haulier ? routes[id].tops : _top(legs[id][_legOf(f, o)]));
        if (haulier && f & (HAULIER_IN << o) != 0) amount = _haulierHolds(id, f, o, c);
        if (!haulier && f & SHIPPER_IN != 0) amount = 2 * c.payment;
    }

    /// The shipper's side of an order that is not in the Core: one side ready and the other not, and the one that was
    /// not pays the order's payment.
    function _shipperSettled(uint256 f, uint256 o, CommitmentTypes.Commitment calldata c, uint256 amount, bool inCore)
        private
        pure
        returns (uint256)
    {
        bool shipperReady = _shipperReady(f);
        if (inCore || shipperReady == _haulierReady(f, o)) return amount;
        return shipperReady ? amount + c.payment : amount - c.payment;
    }

    /// A haulier's side of an order that is not in the Core, or of one whose haulier was not ready.
    function _haulierSettled(
        uint256 f,
        uint256 o,
        CommitmentTypes.Commitment[] calldata cs,
        uint256 amount,
        bool inCore
    ) private view returns (uint256) {
        (uint256 missing, bool first, uint256 owed) = _broken(f, o, cs);
        if (_haulierReady(f, o)) {
            if (!_shipperReady(f) || missing != 0) amount += cs[o].payment;
        } else if (_shipperReady(f)) {
            // Never more than the deposit: the process has the same units on each leg, at most its top each.
            amount -= owed / missing + (first ? owed % missing : 0);
            if (!inCore) amount -= cs[o].payment;
        }
        return amount;
    }

    /// How many hauliers were not ready, whether `o` is the first of them, and the payments of the ready ones' orders that
    /// are not in the Core. A haulier that was not ready owes its share even if its own order reached the Core:
    /// otherwise it could put it there in the last second and leave the others with nothing.
    function _broken(uint256 f, uint256 o, CommitmentTypes.Commitment[] calldata cs)
        private
        view
        returns (uint256 missing, bool first, uint256 owed)
    {
        for (uint256 x; x < cs.length; ++x) {
            if (!_haulierReady(f, x)) {
                if (missing++ == 0) first = x == o;
            } else if (!_committed(cs[x])) {
                owed += cs[x].payment;
            }
        }
    }

    function _shipperReady(uint256 f) private pure returns (bool) {
        return f & SHIPPER_IN != 0 && f & SHIPPER_FAULT == 0;
    }

    function _haulierReady(uint256 f, uint256 o) private pure returns (bool) {
        return f & (HAULIER_IN << o) != 0 && f & (HAULIER_FAULT << o) == 0;
    }

    /// The deposit of a pledge that has no place, once that is known.
    function claimPledge(bytes32 id, uint256 i, Pledge calldata p) external nonReentrant {
        State storage s = routes[id];
        if (block.timestamp < s.outcomeEnd) revert WrongTime();
        if (i >= s.pledges || keccak256(abi.encode(i == 0 ? id : pledgeHash[id][i - 1], p)) != pledgeHash[id][i]) {
            revert WrongEntries();
        }
        if (s.carried != 0 && i >= s.placed) revert WrongTime();
        uint256 word = pledgeClaimed[id][i >> 8];
        uint256 bit = 1 << (i & 255);
        if (flags[id][16 * i] != 0 || word & bit != 0) revert NothingToClaim();
        pledgeClaimed[id][i >> 8] = word | bit;
        uint256 amount = 0;
        for (uint256 l; l < s.legs; ++l) {
            if (p.mask >> l & 1 == 1) amount += uint256(p.q) * _top(legs[id][l]);
        }
        _pay(id, s, p.shipper, amount);
    }

    /// The part of a truck's deposit that stands behind no order: all of it when the truck does not run.
    function claimTruck(bytes32 id, uint256 l, uint256 j) external nonReentrant {
        State storage s = routes[id];
        Truck storage t = trucks[id][l][j];
        if (block.timestamp < s.outcomeEnd) revert WrongTime();
        if (t.haulier == address(0) || t.claimed) revert NothingToClaim();
        address haulier = t.haulier;
        LegState memory g = legs[id][l];
        uint256 n = _lane(s.n, l);
        uint256 used = j + 1 < n ? g.k : 0;
        if (n != 0 && j == _lane(s.takers, l)) used = _lane(s.loads, l) - (n - 1) * g.k;
        // `place` reads the haulier of a truck that runs, for the orders it makes. So the record goes when the
        // truck does not run or every pledge has been gone through, and until then it stays, marked.
        if (used == 0 || s.placed == s.pledges) {
            delete trucks[id][l][j];
        } else {
            t.claimed = true;
        }
        _pay(id, s, haulier, (g.k - used) * s.tops);
    }

    function _pay(bytes32 id, State storage s, address to, uint256 amount) private {
        emit Paid(id, to, amount);
        IERC20(s.token).safeTransfer(to, amount);
    }

    // ── Small parts ───────────────────────────────────────────────

    /// The Core says whether an order is committed, whoever submitted it.
    function _committed(CommitmentTypes.Commitment calldata c) private view returns (bool) {
        bytes32 structHash = c.hashStruct();
        bytes32 processId = c.processId == bytes32(0)
            ? CommitmentTypes.rootProcessId(core.DOMAIN_SEPARATOR(), structHash)
            : c.processId;
        return core.orderStatus(CommitmentTypes.orderHashOf(processId, structHash)) != 0;
    }

    function _top(LegState memory g) private pure returns (uint256) {
        return uint256(g.start) + g.rise;
    }

    function _lane(uint256 word, uint256 l) private pure returns (uint256) {
        return word >> (32 * l) & type(uint32).max;
    }
}
