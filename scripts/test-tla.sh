#!/bin/bash
# test-tla.sh — Reproducible TLA+ model checking for FigaroCore invariants.
#
# Runs TLC (TLA+ model checker) against five models, the fifth in five
# configurations:
#
#   1. FigaroCore — via formal/MC.tla + formal/MC.cfg
#      (2 buyers, 2 sellers, InitialBalance 30, Payments 1-3, MaxProcesses 2,
#       MaxSubOrders 2). Verifies 7 safety invariants exhaustively:
#        TypeOK                     ActiveCountCorrect
#        TokenConservation          ResolutionAlwaysPossible
#        CumulativeIntegrity        DeterrentEscrowMagnitudes
#                                   SettledNetPositions
#      and evaluates 2 type corollaries, not counted (each follows from
#      TypeOK alone): ContractSolvency, WalletNonNegative.
#
#   2. FlorinToken — via formal/FlorinToken.tla + formal/FlorinToken.cfg
#      (MAX_SUPPLY=5, 3 minters, 6 recipients). Verifies 8 safety invariants:
#        Inv_MaxSupply                    Inv_BalancesSumToSupply
#        Inv_DeployerCannotMintAfterRenounce  Inv_SupplyEqualsSumMinted
#        Inv_MinterCap                    Inv_RegisteredCapsWithinMaxSupply
#        Inv_NonNegative                  Inv_NoMintToZero
#      and evaluates 1 corollary, not counted: Inv_CapBelowMaxSupply follows
#      from Inv_RegisteredCapsWithinMaxSupply with Inv_NonNegative.
#
#   3. WitnessSwapAndCommitCoordinator — via
#      formal/WitnessSwapAndCommitCoordinator.tla + .cfg
#      (2 parties, 2 tokens, payments 1-2, 3 sequential calls; EVM-step
#       granularity with explicit revert frames, so "swap landed, commit
#       didn't" states are reachable and shown never quiescent). Verifies
#      10 safety invariants of the swap-funded on-ramp:
#        Inv_TypeOK              Inv_Atomicity
#        Inv_Conservation        Inv_BondFormula
#        Inv_NonNegative         Inv_CoreEscrowExact
#        Inv_ZeroRetention       Inv_WitnessRouteBinding
#        Inv_AllowanceHygiene    Inv_CoordinatorNotCounterparty
#
#   4. Composed resolution universes — via formal/ResolutionUniverses.tla
#      + formal/ResolutionUniverses.cfg (1 buyer, 2 sellers, 2 processes,
#       1 sub-order, payments 1-2, 2 process designs, 2 periods).
#      The CROSS-CONTRACT model: FigaroCore + FigaroBatchVerifier +
#      UsageCounter + the off-chain guest mirror, under arbitrary
#      interleavings — the only harness that can see the two-resolution-
#      universes crease (Foundry/Halmos/Certora are all per-contract).
#      Verifies 19 safety invariants (TypeOK counted) and 3 action
#      properties exhaustively, and evaluates 3 type corollaries, not
#      counted (CoreSolvency, VerifierSolvency, WalletNonNegative):
#      no double payout across the universes; token conservation + exact
#      per-pool escrow; the one usage tally both routes feed, a process
#      attributed once by its first order to one process design
#      (OneProcessDesignPerProcess), only seasoned sellers and process
#      designs counted; FigaroCore blindness (settleBatch writes no
#      FigaroCore orderStatus). Two NAMED assumptions are constants in the
#      .cfg — AssumeDomainSeparation (contract-enforced: EIP-712
#      verifyingContract disjointness) and AssumeAccrualGatesAligned
#      (NOT contract-enforced: a dropped batch's accrual is forgone at
#      process granularity, under-pay only). Flipping either to FALSE is
#      the experiment the model exists for and is EXPECTED to fail — do
#      not "fix" the violations those flips produce.
#
#   5. The relay's state lifecycle — via formal/RelayState.tla +
#      formal/RelayState.cfg (2 relays, 3 batches). The off-chain relay
#      (prover/sequencer) under crashes at any step, kept-file write
#      failures, refused batches, permissionless resends of a public proof,
#      a start on the state rebuilt from the chain, and a foreign submitter
#      (no relay of the model) that lands a batch and publishes nothing.
#      Verifies 8 invariants and 2 action properties; the load-bearing one is
#      Recoverable: whenever the verifier's root is past genesis, some relay
#      has the state behind it on disk, or the chain carries every batch
#      that landed so a stranger rebuilds it. OpsOnChain in the .cfg is the
#      batch design (every batch carries its signed operations in its own
#      transaction); FALSE is a verifier without the stream check and MUST
#      fail Recoverable through the foreign submitter. Four relay switches
#      each restore one defect when FALSE: three (HoldBeforeSend,
#      HoldThroughRevert, KeepRetainsBuiltOnRoot) MUST fail Recoverable with
#      OpsOnChain and ForeignSubmitters FALSE, the fourth (RebatchDropsRevoker)
#      SendsExcludeKnownRevoked.
#      The same module's second spec, DeferSpec (formal/RelayStateDeferral.cfg),
#      models the deferral of an operation dropped at batch formation: 10
#      invariants, nine switches, each FALSE failing the invariant it names.
#      Its third spec, ResolveSpec (formal/RelayStateResolve.cfg), models the
#      buyer's resolve authorization on the batch path: 3 invariants, the
#      load-bearing ones ResolvePaysSignedPrefix (every applied resolve pays
#      exactly the prefix of the process's commits whose cumulative value
#      the buyer signed) and OnlyBuyerWalletResolves (every applied resolve
#      was authorized by the buyer's key or by the code its wallet installed
#      while it held the key, the second form checked by the verifier
#      against the buyer's code at resolution); its switch
#      ResolveBoundToState FALSE (a signature over the process id alone)
#      MUST fail the first, and VerifierChecksWalletCode FALSE (the
#      wallet-code form taken on the guest's word) MUST fail the second.
#      Its fourth spec, AttestSpec (formal/RelayStateAttest.cfg), models an
#      attestation on the batch path: OnlyPartyAttests (every attestation the
#      batch path emits was authorized by the party's key or by the code its
#      wallet installed while it held the key, the wallet-code form asked by
#      the verifier, which reverts the batch otherwise); its switch
#      VerifierChecksAttestationCode FALSE MUST fail it.
#      Its fifth spec, IsolateSpec (formal/RelayStateIsolate.cfg), models a
#      batch the chain refuses naming nobody: its operations are split into
#      halves, each tried alone, until the one that reverts alone is
#      dead-lettered alone, under a split budget of log2 of the batch plus a
#      constant. 3 invariants, the load-bearing one
#      HonestNeverDroppedForAnother; its switch WholeBatchOnUnnamedRevert,
#      the one whose TRUE restores the defect (the old whole-batch
#      dead-letter), MUST fail it when TRUE.
#
# The measured run time of each pass is in the table of formal/README.md.
#
# Success: TLC ends each pass with "No error" and a states-generated count
# above zero. Any other end is a failure to investigate, never a variant.
#
# Prerequisites (one-time):
#   Java 11+ (most systems already have this: `java -version`)
#   tla2tools.jar — download once into formal/:
#
#       curl -L -o formal/tla2tools.jar \
#           https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar
#
# Override the jar location via TLA2TOOLS env var if you keep it elsewhere.
#
# Usage:
#   ./scripts/test-tla.sh
#   TLA2TOOLS=/path/to/tla2tools.jar ./scripts/test-tla.sh
#
# Exit codes:
#   0  — all 70 invariants, each configuration's type invariant counted (the
#        6 corollaries the configurations also evaluate are not counted; and
#        five action properties: RelayState's two, ResolutionUniverses'
#        three), hold across the
#        explored state space (five models, nine configurations)
#   >0 — an invariant violation was found OR the environment is misconfigured

set -e
bash "$(dirname "$0")/bench-stamp.sh" "$0"

TLA2TOOLS="${TLA2TOOLS:-formal/tla2tools.jar}"

if ! command -v java >/dev/null 2>&1; then
    echo "❌ java not found on PATH. Install a JDK (11+ recommended)."
    exit 127
fi

if [ ! -f "$TLA2TOOLS" ]; then
    echo "❌ tla2tools.jar not found at '$TLA2TOOLS'"
    echo ""
    echo "   Download once with:"
    echo "     curl -L -o formal/tla2tools.jar \\"
    echo "         https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar"
    echo ""
    echo "   Or set TLA2TOOLS=/path/to/tla2tools.jar to use a different location."
    exit 127
fi

echo "🔎 Using:"
echo "   $(command -v java) — $(java -version 2>&1 | head -1)"
echo "   $TLA2TOOLS"
echo ""

# TLC is the model checker entry point inside tla2tools.jar. We cd into
# `formal/` so each model's EXTENDS clauses resolve against sibling modules
# without fragile absolute paths.
cd formal

echo "▶ Pass 1/9 — FigaroCore (7 invariants + 2 type corollaries)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config MC.cfg \
    -workers auto \
    -cleanup \
    MC.tla \
    "$@"

echo ""
echo "▶ Pass 2/9 — FlorinToken (8 invariants + 1 corollary)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config FlorinToken.cfg \
    -workers auto \
    -cleanup \
    FlorinToken.tla \
    "$@"

echo ""
echo "▶ Pass 3/9 — WitnessSwapAndCommitCoordinator (10 invariants)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config WitnessSwapAndCommitCoordinator.cfg \
    -workers auto \
    -cleanup \
    WitnessSwapAndCommitCoordinator.tla \
    "$@"

echo ""
echo "▶ Pass 4/9 — Composed resolution universes (19 invariants + 3 type corollaries + 3 action properties)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config ResolutionUniverses.cfg \
    -workers auto \
    -cleanup \
    ResolutionUniverses.tla \
    "$@"

echo ""
echo "▶ Pass 5/9 — The relay's state lifecycle (8 invariants + 2 action properties)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config RelayState.cfg \
    -workers auto \
    -cleanup \
    RelayState.tla \
    "$@"

echo ""
echo "▶ Pass 6/9 — The relay's deferral at batch formation (10 invariants)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config RelayStateDeferral.cfg \
    -workers auto \
    -cleanup \
    RelayState.tla \
    "$@"

echo ""
echo "▶ Pass 7/9 — The batch path's resolve authorization (3 invariants)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config RelayStateResolve.cfg \
    -workers auto \
    -cleanup \
    RelayState.tla \
    "$@"

echo ""
echo "▶ Pass 8/9 — The batch path's attestation authorization (2 invariants: RTypeOK, OnlyPartyAttests)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config RelayStateAttest.cfg \
    -workers auto \
    -cleanup \
    RelayState.tla \
    "$@"

echo ""
echo "▶ Pass 9/9 — The relay's isolation of a batch refused naming nobody (3 invariants: ITypeOK, HonestNeverDroppedForAnother, IsolationBounded)"
echo ""
java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config RelayStateIsolate.cfg \
    -workers auto \
    -cleanup \
    RelayState.tla \
    "$@"

echo ""
echo "▶ Witness — the isolation's split budget can run out (IsolationCapWitness MUST be violated)"
echo ""
if cap_out=$(java -cp "../$TLA2TOOLS" tlc2.TLC \
    -config RelayStateIsolateCap.cfg \
    -workers auto \
    -cleanup \
    RelayState.tla \
    "$@" 2>&1); then
    echo "$cap_out"
    echo "❌ IsolationCapWitness held: the model no longer reaches the budget's dead-letter of an honest operation"
    exit 1
fi
if ! echo "$cap_out" | grep -q "Invariant IsolationCapWitness is violated"; then
    echo "$cap_out"
    echo "❌ TLC failed for a reason other than the witness"
    exit 1
fi
echo "✓ IsolationCapWitness reached: past the budget an honest operation is dead-lettered (limitation 3)"

echo ""
echo "✅ TLA+ model-checking run finished. Review output above for invariant results."
