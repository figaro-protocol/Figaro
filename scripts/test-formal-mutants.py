#!/usr/bin/env python3
"""test-formal-mutants.py: the mutation check of the Halmos properties, the
Echidna properties and the invariants of the Core's TLA+ model.

A property that passes proves something only if it can fail. Each mutant below
changes one contract under src/, or formal/FigaroCore.tla, in a copy of the
sources, and names the properties that must notice. The script runs each named
property on the mutated copy, alone, and records it as caught or survived. Between
them the mutants name every property of the five Halmos harnesses
(scripts/test-halmos.sh), of the two Echidna harnesses (scripts/test-echidna.sh)
and every counted invariant of formal/MC.cfg (scripts/test-tla.sh, pass 1).

The working tree is never changed. Each run builds its own copy: the harness, the
files it imports under src/ and test/ (found by reading the imports), foundry.toml,
remappings.txt, echidna.yaml and a link to lib/. A small copy keeps the via-IR
build Halmos needs to minutes. A mutant whose text does not stand exactly once in
its file stops the script before anything runs, so a change to a contract cannot
turn a mutant into a no-op.

Reading a run:
  Halmos   caught when the property prints [FAIL] or [ERROR] (an [ERROR] is a
           property every path of which reverts, which Halmos refuses to count).
  Echidna  caught when the property prints "failed".
  TLC      caught when TLC prints "Invariant <name> is violated".
Anything else is survived, or timeout when the run passed its time limit.

The Certora specs have their own mutation check, scripts/test-certora-mutants.sh;
mewt and cargo-mutants mutate every line of the contracts and of the Rust crates
(mewt-dispatch.yml, mutation-dispatch.yml). This script holds the hand-made
mutants that name the property each one must fail.

Usage:
  scripts/test-formal-mutants.py                 # every mutant, every tool
  scripts/test-formal-mutants.py --tool tla      # one tool: halmos, echidna or tla
  scripts/test-formal-mutants.py core-no-buyer-check key-second-registration
  scripts/test-formal-mutants.py --make-only     # make every mutant, show its diff, run nothing
  scripts/test-formal-mutants.py --list          # the mutants and the properties each must fail

Environment:
  FORMAL_MUTANTS_LIB      the lib/ to link (default: lib/ of this checkout; a
                          worktree without its submodules can name another checkout's)
  FORMAL_MUTANTS_WORK     where the copies and the logs go (default: a new temporary folder)
  FORMAL_MUTANTS_TIMEOUT  seconds one run may take (default 2700)
  TLA2TOOLS               tla2tools.jar (default formal/tla2tools.jar)
  TLC_WORKERS             TLC's workers (default 2)
  ECHIDNA_WORKERS         Echidna's workers (default 2)
  ECHIDNA_TIMEOUT         Echidna's wall-clock limit in seconds (default 300, the benches' own)

Exit codes: 0 when every named property caught its mutant; 1 when one survived or
timed out; 2 when a mutant could not be made; 127 when a tool is missing.
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

CORE = "src/core/kernel/FigaroCore.sol"
FLORIN = "src/rewards/FlorinToken.sol"
KEYS = "src/registries/KeyRegistry.sol"
MEMBERS = "src/registries/MembersRegistry.sol"
COUNTER = "src/rewards/UsageCounter.sol"
MINTER = "src/rewards/RpgfMinter.sol"
TLA = "formal/FigaroCore.tla"

# Each harness: the tool, the file that holds it, and the contract to run.
HARNESSES = {
    "HalmosFigaroCore": ("halmos", "test/core/kernel/HalmosFigaroCore.t.sol"),
    "HalmosKeyRegistry": ("halmos", "test/registries/HalmosKeyRegistry.t.sol"),
    "HalmosMembersRegistry": ("halmos", "test/registries/HalmosMembersRegistry.t.sol"),
    "HalmosUsageCounter": ("halmos", "test/rewards/HalmosUsageCounter.t.sol"),
    "HalmosRpgfMinter": ("halmos", "test/rewards/HalmosRpgfMinter.t.sol"),
    "EchidnaFuzzer": ("echidna", "src/echidna/EchidnaFuzzer.sol"),
    "EchidnaFlorinToken": ("echidna", "src/echidna/EchidnaFlorinToken.sol"),
    "MC": ("tla", "formal/MC.tla"),
}


def drop(text):
    return (text, "")


# id: (file, [(old, new), ...], {harness: [property, ...]})
MUTANTS = {
    # ── FigaroCore ──────────────────────────────────────────────────────
    "core-buyer-bond-3x": (CORE, [(
        "_pullExact(IERC20(c.token), c.buyer, c.payment * 2);",
        "_pullExact(IERC20(c.token), c.buyer, c.payment * 3);")], {
        "HalmosFigaroCore": ["check_tokenConservation_afterCommit", "check_contractSolvency_afterCommit",
                             "check_correctBondAmounts", "check_resolutionPayouts"],
        "EchidnaFuzzer": ["echidna_token_conservation"]}),
    "core-seller-bond-on-payment": (CORE, [(
        "_pullExact(IERC20(c.token), c.seller, c.runningTotal * 2);",
        "_pullExact(IERC20(c.token), c.seller, c.payment * 2);")], {
        "EchidnaFuzzer": ["echidna_solvency"]}),
    "core-no-active-increment": (CORE, [drop("            ps.activeOrderCount += 1;\n")], {
        "EchidnaFuzzer": ["echidna_active_count_consistent"]}),
    "core-no-running-total-write": (CORE, [drop("            ps.runningTotal = actualRunningTotal;\n")], {
        "HalmosFigaroCore": ["check_runningTotalMonotonic"],
        "EchidnaFuzzer": ["echidna_cumulative_accounting"]}),
    "core-resolve-status-zero": (CORE, [("orderStatus[orderHash] = 2;", "orderStatus[orderHash] = 0;")], {
        "HalmosFigaroCore": ["check_orderStatusTransition"],
        "EchidnaFuzzer": ["echidna_state_monotonicity"]}),
    "core-no-buyer-check": (CORE, [drop("        if (msg.sender != ps.rootBuyer) revert NotProcessBuyer();\n")], {
        "HalmosFigaroCore": ["check_buyerDominance_revert"],
        "EchidnaFuzzer": ["echidna_buyer_dominance"]}),
    "core-no-complete-list-check": (CORE, [drop(
        "        if (commitments.length != ps.activeOrderCount) {\n"
        "            revert IncompleteOrderList(ps.activeOrderCount, commitments.length);\n"
        "        }\n")], {
        "EchidnaFuzzer": ["echidna_atomic_resolution"]}),
    "core-refuses-every-payment": (CORE, [(
        "if (c.payment == 0) revert ZeroPayment();", "if (c.payment != 0) revert ZeroPayment();")], {
        "HalmosFigaroCore": ["check_reach_aCommitSucceeds"],
        "EchidnaFuzzer": ["echidna_valid_calls_land"]}),
    "core-high-s-accepted": (CORE, [(
        "if (ECDSA.recover(digest, buyerSig) != c.buyer) {",
        "if (ecrecover(digest, uint8(buyerSig[64]), bytes32(buyerSig[0:32]), bytes32(buyerSig[32:64])) != c.buyer) {")], {
        "HalmosFigaroCore": ["check_aHighSSignatureIsRefused"]}),
    "core-half-bonds": (CORE, [
        ("_pullExact(IERC20(c.token), c.buyer, c.payment * 2);", "_pullExact(IERC20(c.token), c.buyer, c.payment);"),
        ("_pullExact(IERC20(c.token), c.seller, c.runningTotal * 2);",
         "_pullExact(IERC20(c.token), c.seller, c.runningTotal);")], {
        "HalmosFigaroCore": ["check_aBondAboveTheBalanceIsRefused"]}),

    # ── FlorinToken ─────────────────────────────────────────────────────
    "florin-mint-credits-double": (FLORIN, [("        _mint(to, amount);", "        _mint(to, amount * 2);")], {
        "EchidnaFlorinToken": ["echidna_max_supply_never_exceeded"]}),
    "florin-deployer-mints-after-renounce": (FLORIN, [drop(
        "        if (msg.sender == deployer && deployerMintRenounced) {\n"
        "            revert DeployerMintRenounced();\n"
        "        }\n")], {
        "EchidnaFlorinToken": ["echidna_deployer_cannot_mint_after_renounce"]}),
    "florin-no-minter-cap": (FLORIN, [drop("        if (m.minted + amount > m.cap) revert MinterCapExceeded();\n")], {
        "EchidnaFlorinToken": ["echidna_minter_cap_enforced"]}),
    "florin-zero-minter": (FLORIN, [drop("        if (minter == address(0)) revert ZeroAddress();\n")], {
        "EchidnaFlorinToken": ["echidna_no_zero_address_minter"]}),
    "florin-mint-to-zero-skipped": (FLORIN, [(
        "        _mint(to, amount);", "        if (to != address(0)) _mint(to, amount);")], {
        "EchidnaFlorinToken": ["echidna_no_mint_to_zero_address"]}),
    "florin-mint-to-another-holder": (FLORIN, [(
        "        _mint(to, amount);", "        _mint(address(uint160(to) ^ 1), amount);")], {
        "EchidnaFlorinToken": ["echidna_total_supply_matches_balances"]}),
    "florin-transfer-burns": (FLORIN, [(
        "    function renounceDeployerMint() external {",
        "    function _update(address from, address to, uint256 value) internal override {\n"
        "        if (from != address(0) && to != address(0)) to = address(0);\n"
        "        super._update(from, to, value);\n"
        "    }\n\n"
        "    function renounceDeployerMint() external {")], {
        "EchidnaFlorinToken": ["echidna_contract_transfer_preserves_supply"]}),

    # ── KeyRegistry ─────────────────────────────────────────────────────
    "key-withdraw-pays-all": (KEYS, [(
        "msg.sender.call{value: registrationDeposit}(\"\");", "msg.sender.call{value: address(this).balance}(\"\");")], {
        "HalmosKeyRegistry": ["check_solvency_holdsWhateverTwoActorsDo"]}),
    "key-withdraw-pays-half": (KEYS, [(
        "msg.sender.call{value: registrationDeposit}(\"\");", "msg.sender.call{value: registrationDeposit / 2}(\"\");")], {
        "HalmosKeyRegistry": ["check_liveStakeIsAlwaysWithdrawableInFull",
                              "check_reach_aRegistrationAndItsWithdrawalSucceed"]}),
    "key-second-registration": (KEYS, [drop(
        "        if (bindings[kind][key].registeredAt != 0) revert AlreadyRegistered(kind, key);\n")], {
        "HalmosKeyRegistry": ["check_firstWriteWins_noSecondRegistrationEverSucceeds"]}),
    "key-second-withdrawal": (KEYS, [drop("        if (binding.depositWithdrawn) revert AlreadyWithdrawn();\n")], {
        "HalmosKeyRegistry": ["check_withdrawalIsOneShot_secondWithdrawCannotMoveEth"]}),
    "key-withdrawn-flag-unset": (KEYS, [drop("        binding.depositWithdrawn = true;\n")], {
        "HalmosKeyRegistry": ["check_withdrawalEndsEligibility_andNothingRestoresIt"]}),
    "key-touches-another-key": (KEYS, [(
        "        binding.depositWithdrawn = true;\n",
        "        binding.depositWithdrawn = true;\n        bindings[kind][~key].depositWithdrawn = true;\n")], {
        "HalmosKeyRegistry": ["check_crossKeyIsolation_keyATouchesNothingOfKeyB"]}),
    "key-touches-another-kind": (KEYS, [(
        "        binding.depositWithdrawn = true;\n",
        "        binding.depositWithdrawn = true;\n        bindings[~kind][key].depositWithdrawn = true;\n")], {
        "HalmosKeyRegistry": ["check_crossKindIsolation_oneKeyUnderTwoKindsIsTwoEntries"]}),

    # ── MembersRegistry ─────────────────────────────────────────────────
    "members-pending-doubled": (MEMBERS, [(
        "pendingDeposit[msg.sender] += amount;", "pendingDeposit[msg.sender] += amount * 2;")], {
        "HalmosMembersRegistry": ["check_solvency_holdsWhateverTwoMembersDo"]}),
    "members-withdraw-pays-half": (MEMBERS, [(
        "msg.sender.call{value: amount}(\"\");", "msg.sender.call{value: amount / 2}(\"\");")], {
        "HalmosMembersRegistry": ["check_pendingIsAlwaysClaimableInFull",
                                  "check_reach_aWithdrawalSucceedsOnceItsCooldownElapses"]}),
    "members-reregister-wipes-pending": (MEMBERS, [(
        "        liveSince[msg.sender] = uint64(block.timestamp);\n",
        "        liveSince[msg.sender] = uint64(block.timestamp);\n        delete pendingDeposit[msg.sender];\n")], {
        "HalmosMembersRegistry": ["check_reRegisteringWhilePendingCostsASecondDeposit"]}),
    "members-recycles-locked-deposit": (MEMBERS, [(
        "if (msg.value != registrationDeposit) revert WrongStake();",
        "if (msg.value + pendingDeposit[msg.sender] != registrationDeposit) revert WrongStake();")], {
        "HalmosMembersRegistry": ["check_cannotReRegisterOutOfTheLockedDeposit"]}),
    "members-request-keeps-registration": (MEMBERS, [drop("        delete liveSince[msg.sender];\n")], {
        "HalmosMembersRegistry": ["check_registrationEndsAtRequestAndDoesNotComeBack"]}),
    "members-live-since-late": (MEMBERS, [(
        "liveSince[msg.sender] = uint64(block.timestamp);", "liveSince[msg.sender] = uint64(block.timestamp + 1);")], {
        "HalmosMembersRegistry": ["check_liveSinceIsTheStakesOwnStart"]}),
    "members-cooldown-skipped": (MEMBERS, [drop("        if (block.timestamp < unlockAt) revert CooldownActive(unlockAt);\n")], {
        "HalmosMembersRegistry": ["check_theCooldownCannotBeSkipped"]}),

    # ── UsageCounter ────────────────────────────────────────────────────
    "counter-unstaked-seller-counted": (COUNTER, [drop(
        "        if (since == 0) return abi.encodeWithSelector(SellerNotStaked.selector, seller);\n")], {
        "HalmosMembersRegistry": ["check_theCounterAdmitsUsageExactlyWhileTheStakeIsLive"]}),
    "counter-no-period-total": (COUNTER, [drop("        totalTallyIn[period] += 1;\n")], {
        "HalmosUsageCounter": ["check_reach_aUseCountsOnEitherRoute", "check_thePeriodTotalIsTheSumOfTheTallies"]}),
    "counter-pair-counted-twice": (COUNTER, [drop(
        "        if (sellerCounted[processId][seller]) return abi.encodeWithSelector(AlreadyCounted.selector);\n")], {
        "HalmosUsageCounter": ["check_directAccrualMonotone"]}),
    "counter-later-period-seller": (COUNTER, [drop(
        "        if (pu.counted && pu.period != period) return abi.encodeWithSelector(AlreadyCounted.selector);\n")], {
        "HalmosUsageCounter": ["check_eachSellerOfAProcessIsOneCount"]}),
    "counter-batch-skips-refusal": (COUNTER, [drop(
        "            if (_refusal(design, period, u.processId, u.seller).length != 0) continue;\n")], {
        "HalmosUsageCounter": ["check_aUseCountsTheSameOnEitherRoute"]}),
    "counter-period-257": (COUNTER, [(
        "if (p >= PERIOD_COUNT) revert AccrualClosed();", "if (p > PERIOD_COUNT) revert AccrualClosed();")], {
        "HalmosUsageCounter": ["check_currentPeriod_isTheElapsedTimeOverThePeriodLength"]}),
    "counter-wrong-period-accepted": (COUNTER, [drop("        if (period != open) revert PeriodMismatch(open, period);\n")], {
        "HalmosUsageCounter": ["check_wrongPeriodIsRejected_andOtherPeriodUntouched"]}),
    "counter-tallies-another-design": (COUNTER, [(
        "        tallyOf[processDesignHash][period] = tally;\n",
        "        tallyOf[processDesignHash][period] = tally;\n        tallyOf[~processDesignHash][period] += 1;\n")], {
        "HalmosUsageCounter": ["check_crossProcessDesignIsolation"]}),
    "counter-attribution-overwritten": (COUNTER, [drop(
        "        if (attributedTo != bytes32(0)) return (attributedTo, false);\n")], {
        "HalmosUsageCounter": ["check_anAttributionIsWrittenOnceAndNeverChanges"]}),
    "counter-seller-seasoning-skipped": (COUNTER, [drop(
        "        if (uint256(since) + seasoning > block.timestamp) {\n"
        "            return abi.encodeWithSelector(SellerNotSeasoned.selector, seller);\n"
        "        }\n")], {
        "HalmosUsageCounter": ["check_seasoningReadAtTheCount"]}),

    # ── RpgfMinter ──────────────────────────────────────────────────────
    "minter-releases-without-use": (MINTER, [drop("        if (totalTally == 0) return 0;\n")], {
        "HalmosRpgfMinter": ["check_aReleaseNeverPassesTheReserveAndNeverReadsTheAmountOfUse"]}),
    "minter-divisor-plus-one": (MINTER, [(
        "return (reserve - releasedSoFar) / divisor;", "return (reserve - releasedSoFar) / (divisor + 1);")], {
        "HalmosRpgfMinter": ["check_reach_aPeriodWithUseReleasesTheRule"]}),

    # ── The Core's TLA+ model (formal/FigaroCore.tla, run through MC.tla) ──
    "tla-root-buyer-is-seller": (TLA, [("[ rootBuyer |-> buyer,", "[ rootBuyer |-> seller,")], {
        "MC": ["TypeOK"]}),
    "tla-seller-paid-one-more": (TLA, [(
        "sellerAmt == o.runningTotal * 2 + o.payment", "sellerAmt == o.runningTotal * 2 + o.payment + 1")], {
        "MC": ["TokenConservation"]}),
    "tla-sub-running-total-kept": (TLA, [(
        "[@ EXCEPT !.runningTotal = newCumVal, !.activeCount = @ + 1]]", "[@ EXCEPT !.activeCount = @ + 1]]")], {
        "MC": ["CumulativeIntegrity"]}),
    "tla-sub-count-kept": (TLA, [(
        "[@ EXCEPT !.runningTotal = newCumVal, !.activeCount = @ + 1]]", "[@ EXCEPT !.runningTotal = newCumVal]]")], {
        "MC": ["ActiveCountCorrect"]}),
    "tla-sub-seller-bond-on-payment": (TLA, [("sellerBond == newCumVal * 2", "sellerBond == payment * 2")], {
        "MC": ["ResolutionAlwaysPossible"]}),
    "tla-root-buyer-bond-half": (TLA, [(
        "      buyerBond == payment * 2\n      sellerBond == payment * 2\n",
        "      buyerBond == payment\n      sellerBond == payment * 2\n")], {
        "MC": ["DeterrentEscrowMagnitudes"]}),
    "tla-payout-to-buyer": (TLA, [(
        "delta[p] + ( IF p = o.seller THEN sellerAmt ELSE 0 ) +",
        "delta[p] + ( IF p = o.buyer THEN sellerAmt ELSE 0 ) +")], {
        "MC": ["SettledNetPositions"]}),
}

LIB_PREFIXES = {
    "@openzeppelin/contracts-upgradeable/": "lib/openzeppelin-contracts-upgradeable/contracts/",
    "@openzeppelin/contracts/": "lib/openzeppelin-contracts/contracts/",
    "solady/": "lib/solady/src/",
    "forge-std/": "lib/forge-std/src/",
}
IMPORT = re.compile(r'^\s*import\s+(?:[^"\']*\bfrom\s+)?["\']([^"\']+)["\']', re.M)
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def closure(entry):
    """The files under the repository's own folders that `entry` imports, itself included."""
    seen, todo = set(), [entry]
    while todo:
        rel = todo.pop()
        if rel in seen:
            continue
        seen.add(rel)
        for imp in IMPORT.findall(open(os.path.join(ROOT, rel)).read()):
            if any(imp.startswith(p) for p in LIB_PREFIXES):
                continue
            if imp.startswith("."):
                imp = os.path.normpath(os.path.join(os.path.dirname(rel), imp))
            todo.append(imp)
    return sorted(seen)


def make_tree(dest, harness, mutant):
    tool, entry = HARNESSES[harness]
    os.makedirs(dest)
    if tool == "tla":
        shutil.copytree(os.path.join(ROOT, "formal"), os.path.join(dest, "formal"),
                        ignore=shutil.ignore_patterns("tla2tools.jar", "states", "kani", "lean"))
    else:
        files = closure(entry)
        for rel in files + ["foundry.toml", "remappings.txt", "echidna.yaml"]:
            os.makedirs(os.path.dirname(os.path.join(dest, rel)) or dest, exist_ok=True)
            shutil.copy2(os.path.join(ROOT, rel), os.path.join(dest, rel))
        os.symlink(LIB, os.path.join(dest, "lib"))
    path, edits, _ = MUTANTS[mutant]
    target = os.path.join(dest, path)
    if not os.path.exists(target):
        raise SystemExit(f"mutant {mutant}: {path} is not among the files {harness} reads")
    src = open(target).read()
    for old, new in edits:
        if src.count(old) != 1:
            raise SystemExit(f"mutant {mutant}: its text stands {src.count(old)} times in {path}, not once:\n{old}")
        src = src.replace(old, new)
    open(target, "w").write(src)


def run(cmd, cwd, log, env=None):
    start = time.time()
    with open(log, "w") as out:
        try:
            p = subprocess.run(cmd, cwd=cwd, stdout=out, stderr=subprocess.STDOUT, env=env, timeout=TIMEOUT)
            code = p.returncode
        except subprocess.TimeoutExpired:
            code = None
    text = ANSI.sub("", open(log, errors="replace").read())
    return code, text, int(time.time() - start)


def run_halmos(tree, harness, prop, log):
    env = dict(os.environ, FOUNDRY_PROFILE="halmos")
    code, text, secs = run(["halmos", "--contract", harness, "--match-test", f"^{prop}\\(", "--solver", "z3",
                            "--solver-timeout-assertion", os.environ.get("HALMOS_SOLVER_TIMEOUT_MS", "600000")],
                           tree, log, env)
    if code is None:
        return "timeout", secs
    m = re.search(r"^\[(PASS|FAIL|ERROR|TIMEOUT)\] " + re.escape(prop) + r"\(", text, re.M)
    if not m:
        return f"no result (halmos exited {code})", secs
    return {"FAIL": "caught", "ERROR": "caught (every path reverts)", "PASS": "survived",
            "TIMEOUT": "timeout"}[m.group(1)], secs


def run_echidna(tree, harness, prop, log, cache):
    # One Echidna run reads every property of its harness, so the run is shared
    # by the properties one mutant names.
    if log not in cache:
        knobs = ["--workers", os.environ.get("ECHIDNA_WORKERS", "2"), "--timeout", os.environ.get("ECHIDNA_TIMEOUT", "300")]
        if harness == "EchidnaFuzzer":
            cmd = ["echidna", ".", "--contract", harness, "--config", "echidna.yaml"] + knobs
        else:
            cmd = ["echidna", "src/echidna/EchidnaFlorinToken.sol", "--contract", harness, "--test-limit", "50000",
                   "--seq-len", "30", "--format", "text"] + knobs
        cache[log] = run(cmd, tree, log)
    code, text, secs = cache[log]
    if code is None:
        return "timeout", secs
    m = re.search(r"^" + re.escape(prop) + r":\s*(\S+)", text, re.M)
    if not m:
        return f"no result (echidna exited {code})", secs
    return ("caught" if m.group(1).startswith("failed") else "survived"), secs


def run_tla(tree, prop, log):
    formal = os.path.join(tree, "formal")
    cfg = [l for l in open(os.path.join(formal, "MC.cfg")).read().splitlines() if not l.startswith("INVARIANT")]
    open(os.path.join(formal, "MCmutant.cfg"), "w").write("\n".join(cfg + [f"INVARIANT {prop}", ""]))
    jar = os.path.abspath(os.environ.get("TLA2TOOLS", os.path.join(ROOT, "formal/tla2tools.jar")))
    code, text, secs = run(["java", "-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-config", "MCmutant.cfg",
                            "-workers", os.environ.get("TLC_WORKERS", "2"), "-cleanup", "MC.tla"], formal, log)
    if code is None:
        return "timeout", secs
    if f"Invariant {prop} is violated" in text:
        return "caught", secs
    if "Model checking completed. No error has been found." in text:
        return "survived", secs
    return f"no result (TLC exited {code})", secs


def main(argv):
    global LIB, TIMEOUT
    make_only = "--make-only" in argv
    if "--list" in argv:
        for mid, (path, _, expect) in MUTANTS.items():
            for harness, props in expect.items():
                print(f"{mid:40} {path:38} {harness:22} {' '.join(props)}")
        return 0
    tools = {"halmos", "echidna", "tla"}
    positional = [a for a in argv if not a.startswith("--")]
    if "--tool" in argv:
        tool = argv[argv.index("--tool") + 1]
        if tool not in tools:
            print(f"--tool takes halmos, echidna or tla, not {tool}")
            return 2
        tools = {tool}
        positional.remove(tool)
    unknown = [a for a in positional if a not in MUTANTS]
    if unknown:
        print(f"unknown mutant(s): {' '.join(unknown)}; --list names them")
        return 2
    chosen = positional or list(MUTANTS)
    LIB = os.path.abspath(os.environ.get("FORMAL_MUTANTS_LIB", os.path.join(ROOT, "lib")))
    TIMEOUT = int(os.environ.get("FORMAL_MUTANTS_TIMEOUT", "2700"))
    work = os.environ.get("FORMAL_MUTANTS_WORK") or tempfile.mkdtemp(prefix="formal-mutants-")
    os.makedirs(work, exist_ok=True)
    subprocess.run(["bash", os.path.join(ROOT, "scripts/bench-stamp.sh"), sys.argv[0]])
    if not os.path.isdir(os.path.join(LIB, "forge-std")):
        print(f"no forge-std under {LIB}: initialise the submodules or set FORMAL_MUTANTS_LIB")
        return 127

    jobs = [(m, h, p) for m in chosen for h, ps in MUTANTS[m][2].items() if HARNESSES[h][0] in tools for p in ps]
    trees = {}
    for m, h, _ in jobs:
        if (m, h) not in trees:
            trees[(m, h)] = os.path.join(work, f"{m}--{h}")
            if os.path.exists(trees[(m, h)]):
                shutil.rmtree(trees[(m, h)])
            make_tree(trees[(m, h)], h, m)
    print(f"[formal-mutants] {len(trees)} mutated copies made under {work}")
    if make_only:
        for (m, h), tree in trees.items():
            path = MUTANTS[m][0]
            print(f"── {m} ({h})")
            subprocess.run(["diff", os.path.join(ROOT, path), os.path.join(tree, path)])
        return 0
    for tool in sorted({HARNESSES[h][0] for _, h, _ in jobs}):
        if shutil.which({"tla": "java"}.get(tool, tool)) is None:
            print(f"{tool} not found on PATH")
            return 127

    results, cache = [], {}
    for m, h, p in jobs:
        tree, tool = trees[(m, h)], HARNESSES[h][0]
        log = os.path.join(work, f"{m}--{h}" + ("" if tool == "echidna" else f"--{p}") + ".log")
        if tool == "halmos":
            verdict, secs = run_halmos(tree, h, p, log)
        elif tool == "echidna":
            verdict, secs = run_echidna(tree, h, p, log, cache)
        else:
            verdict, secs = run_tla(tree, p, log)
        results.append((m, h, p, verdict, secs))
        print(f"{verdict:30} {m:36} {h:22} {p}  ({secs}s, {os.path.basename(log)})", flush=True)

    bad = [r for r in results if not r[3].startswith("caught")]
    print("")
    print(f"[formal-mutants] {len(results) - len(bad)} of {len(results)} property runs caught their mutant")
    for m, h, p, verdict, _ in bad:
        print(f"  {verdict}: {h}.{p} under {m}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    sys.exit(main(sys.argv[1:]))
