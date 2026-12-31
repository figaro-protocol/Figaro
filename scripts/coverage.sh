#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "$0")/bench-stamp.sh" "$0"

cd "$(dirname "$0")"

# forge 1.5.1 runs coverage on the legacy code generator's un-optimized build whatever
# FOUNDRY_PROFILE=coverage says (it prints "optimizer settings and viaIR have been
# disabled"); --ir-minimum is not passed either, because under coverage's shadow
# counters the minimal-optimization IR build fails stack-too-deep in
# FigaroBatchVerifier._decodePV. The sources therefore keep every function within the
# legacy build's stack (the batch verifier's resolve entry sums the listed payments in a
# helper of its own for that reason).
#
# Five gas-anchor tests are excluded: their assertions are calibrated for
# non-instrumented bytecode, and coverage's shadow counters raise per-call gas.
# test_Gas_resolveExecutionMarginal (GasCeilingTest) checks the warm resolve-loop
# marginal stays below RESOLVE_GAS_PER_ORDER (23,000); instrumentation pushes it
# past that anchor. test_Gas_subOrderCommit (GasCeilingTest) holds a sub-order's
# commit in a band around the optimized build's gas. test_Gas_settleStreamCommit,
# test_Gas_settleStreamResolution and test_Gas_settleStreamWord (the batch
# verifier's operation-stream anchors: 12,000, 6,000 and 2,000) measure 14,624,
# 7,661 and 3,717 under instrumentation. All five measure gas COST, not
# correctness — the code paths they exercise are otherwise fully covered by the
# surrounding test files' non-gas assertions.
# The fork tests need an RPC and fail without one; the Foundry workflow's fork
# job runs them, and this run does not select them.
#
# The figure counts the contracts that are deployed, and nothing else: tests,
# deploy scripts, mocks and the Echidna harness run in this build and are left
# out of the count. A floor over them moved whenever test code was added or
# removed, and three Halmos files at 0% held it near 76% while every deployed
# contract stood at 100% of its lines. With the count on deployed code alone,
# the floor in coverage-floors.json only rises, as scripts/coverage-floor.mjs
# states.
exec env FOUNDRY_PROFILE=coverage forge coverage \
  --no-match-coverage "^(test|script)/|^src/(mocks|echidna)/" \
  --no-match-path test/composability/WitnessSwapAndCommitCoordinatorForkTest.t.sol \
  --no-match-test "test_Gas_resolveExecutionMarginal|test_Gas_subOrderCommit|test_Gas_settleStreamCommit|test_Gas_settleStreamResolution|test_Gas_settleStreamWord" "$@"
