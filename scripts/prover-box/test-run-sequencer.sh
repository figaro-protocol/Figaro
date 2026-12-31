#!/usr/bin/env bash
# The behavior of run-sequencer.sh before it starts anything, against a
# throwaway checkout on disk with stand-ins for cast, pkill, curl and the
# relay's binary (no chain, no box):
#   1. a record that lacks an address the relay needs refuses, names the
#      value, and stops no running relay;
#   2. the same value given in the environment starts the relay;
#   3. a complete record stops the running relay and starts the new one with
#      the record's addresses;
#   4. a DAO address that holds no code, or whose code the node does not
#      answer for, refuses and stops no running relay.
#
#   bash scripts/prover-box/test-run-sequencer.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUT="$HERE/run-sequencer.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILED=0
pass() { echo "  ✓ $1"; }
fail() { echo "  ✗ $1"; FAILED=1; }

CHAIN=424242
BIN="$WORK/bin"
mkdir -p "$BIN" "$WORK/figaro/deployments" "$WORK/figaro/prover"
# Each stand-in writes a line to $WORK/calls, so a test reads what ran.
# cast answers the chain id, and for `cast code` no code at $CODELESS, a failure
# at $UNREAD and some code anywhere else.
cat > "$BIN/cast" <<CAST
#!/usr/bin/env bash
[ "\$1" = code ] || { echo $CHAIN; exit 0; }
case "\${!#}" in
  "\${CODELESS:-}") echo 0x ;;
  "\${UNREAD:-}") exit 1 ;;
  *) echo 0x60 ;;
esac
CAST
printf '#!/usr/bin/env bash\necho "pkill $*" >> "%s/calls"\n' "$WORK" > "$BIN/pkill"
printf '#!/usr/bin/env bash\necho "{}"\n' > "$BIN/curl"
printf '#!/usr/bin/env bash\necho "relay dao=$DAO_ADDRESS keys=$KEY_REGISTRY_ADDRESS founder=$FOUNDER_ADDRESS verifier=$BATCH_VERIFIER_ADDRESS from=$REBUILD_FROM_BLOCK" >> "%s/calls"\n' "$WORK" > "$BIN/sequencer"
chmod +x "$BIN"/*

record() { printf '%s\n' "$1" > "$WORK/figaro/deployments/$CHAIN.json"; }
printf '{"wallets":{"founder":"0xf0"}}\n' > "$WORK/figaro/deployments/$CHAIN.expected.json"
COMPLETE='{"chainId":424242,"batchVerifier":"0xb1","daoTreasury":"0xda","keyRegistry":"0xc1","deploymentBlock":7}'
NO_KEYS='{"chainId":424242,"batchVerifier":"0xb1","daoTreasury":"0xda","deploymentBlock":7}'

run() {
  : > "$WORK/calls"
  env PATH="$BIN:$PATH" SEQUENCER_PRIVATE_KEY=0x01 FIGARO_DIR="$WORK/figaro" HOME="$WORK" \
    SEQUENCER_BIN="$BIN/sequencer" READY_WAIT_SECS=5 "$@" bash "$SUT" 2>&1
}

# The relay is started in the background: wait for its stand-in's line.
started() { for _ in $(seq 1 50); do grep -q "^relay .*$1" "$WORK/calls" && return 0; sleep 0.1; done; return 1; }

echo "run-sequencer.sh"

record "$NO_KEYS"
if OUT=$(run); then fail "a record with no keyRegistry started"; else pass "a record with no keyRegistry refuses"; fi
printf '%s\n' "$OUT" | grep -q "KEY_REGISTRY_ADDRESS" && pass "it names the missing value" || fail "refusal: $OUT"
[ -s "$WORK/calls" ] && fail "it ran: $(cat "$WORK/calls")" || pass "it stops no running relay and starts none"

if OUT=$(run KEY_REGISTRY_ADDRESS=0xe1); then pass "the value given in the environment starts the relay"; else fail "environment value refused: $OUT"; fi
started "keys=0xe1" && pass "the relay gets the environment's value" || fail "calls: $(cat "$WORK/calls")"

record "$COMPLETE"
if OUT=$(run); then pass "a complete record starts"; else fail "complete record refused: $OUT"; fi
[ "$(sed -n 1p "$WORK/calls")" = "pkill -x sequencer" ] && pass "it stops the running relay first" || fail "calls: $(cat "$WORK/calls")"
started "dao=0xda keys=0xc1 founder=0xf0 verifier=0xb1 from=7" && pass "the relay gets the record's addresses" || fail "calls: $(cat "$WORK/calls")"

for answer in CODELESS UNREAD; do
  if OUT=$(run "$answer=0xda"); then fail "$answer: a DAO address not shown to hold code started"; else pass "$answer: a DAO address not shown to hold code refuses"; fi
  printf '%s\n' "$OUT" | grep -q "DAO_ADDRESS=0xda holds no code" && pass "$answer: it names the address" || fail "refusal: $OUT"
  [ -s "$WORK/calls" ] && fail "$answer: it ran: $(cat "$WORK/calls")" || pass "$answer: it stops no running relay and starts none"
done

[ "$FAILED" = 0 ] || exit 1
echo "PASS"
