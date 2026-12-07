#!/usr/bin/env bash
# lint-equilibrium-owner.sh — the mechanism's equilibrium has ONE owner for its
# figures: sdk/src/equilibrium.json. The Lean proof's payoff definitions, the
# outcome table THEORY.md binds to the Core's transfers, the paper's formal blocks, the
# behavioral paper's retyped outcome table, and
# the mechanism page's rendered numbers must all agree with it. A number retyped on
# a second surface is the drift this guard exists for (five tellings of one
# theorem drifted apart before it).
set -euo pipefail
cd "$(dirname "$0")/.."
# --self-test: a copy of the behavioral paper's table with one figure drifted must fail the
# guard, and the untouched page must pass it.
if [ "${1:-}" = "--self-test" ]; then
    tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
    src="frontend/app/(marketing)/papers/behavioral-game-theory/page.tsx"
    cp "$src" "$tmp/ok.tsx"
    sed '/leq -G/s/(-2P/(-3P/' "$src" > "$tmp/drift.tsx"
    cmp -s "$tmp/ok.tsx" "$tmp/drift.tsx" && { echo "❌ self-test: the fixture did not drift"; exit 1; }
    FIGARO_EQ_BEHAVIORAL="$tmp/ok.tsx" bash "$0" >/dev/null 2>&1 || { echo "❌ self-test: the untouched table was refused"; exit 1; }
    if FIGARO_EQ_BEHAVIORAL="$tmp/drift.tsx" bash "$0" >/dev/null 2>&1; then echo "❌ self-test: a drifted table passed"; exit 1; fi
    echo "[equilibrium-owner] self-test ok — the behavioral paper's table is checked"
    exit 0
fi
MODULE="sdk/src/equilibrium.json"
LEAN="formal/lean/FigaroEquilibrium.lean"
THEORY="docs/THEORY.md"
PAPER="frontend/app/(marketing)/papers/asymmetric-bonding/page.tsx"
KERNEL_PAGE="frontend/app/(marketing)/(research)/kernel/page.tsx"
FAQ_PAGE="frontend/app/(marketing)/(build)/terms/faq/page.tsx"
BEHAVIORAL="${FIGARO_EQ_BEHAVIORAL:-frontend/app/(marketing)/papers/behavioral-game-theory/page.tsx}"
for f in "$MODULE" "$LEAN" "$THEORY" "$PAPER" "$KERNEL_PAGE" "$FAQ_PAGE" "$BEHAVIORAL"; do
    [ -f "$f" ] || { echo "❌ lint-equilibrium-owner: $f missing"; exit 1; }
done
fail=0
field() { node -e "const m=require('./$MODULE'); const v=$1; process.stdout.write(typeof v==='string'?v:JSON.stringify(v))"; }
require() { # file, fixed string, label
    if ! grep -qF -- "$2" "$1"; then
        echo "❌ equilibrium drift: $3 — $1 has no match for: $2"
        fail=1
    fi
}
# The Lean definitions are the module's payoffs, verbatim.
require "$LEAN" "def performPayoff (o : Order) : Int := o.payment" "seller_perform (Lean)"
require "$LEAN" "def holdoutPayoff (o : Order) (r : Int) : Int := -(2 * o.cumulative) + r" "seller_holdout (Lean)"
require "$LEAN" "def resolvePayoff (o : Order) : Int := -o.payment" "buyer_resolve_token (Lean)"
require "$LEAN" "def withholdPayoff (o : Order) : Int := -(2 * o.payment)" "buyer_withhold_token (Lean)"
require "$LEAN" "(hpos : 0 < r)" "dead_process_strictness hypothesis r > 0 (Lean)"
# THEORY.md binds the module's outcome table to the kernel: every cell, verbatim.
for cell in "(0, +P)" "(−P, −2G)" "(−P, ≤ P + G)" "(−2P, ≤ −G)"; do
    require "$THEORY" "$cell" "outcome cell (THEORY.md)"
done
require "$THEORY" "sellerPayout = c.runningTotal * 2 + c.payment" "seller_payout binding (THEORY.md)"
# The paper renders the module's formulas in its formal blocks. Its source is
# TSX: KaTeX backslashes are doubled inside the string literals, and the
# outcome table separates a pair with the thin space `\;`.
tsx() { printf '%s' "$1" | sed 's/\\/\\\\/g'; }
cell_tsx() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/, /,\\\\; /'; }
require "$PAPER" "$(tsx "$(field "m.bonds.buyer.latex")")" "buyer bond (paper)"
require "$PAPER" "$(tsx "$(field "m.bonds.seller.latex")")" "seller bond (paper)"
require "$PAPER" "$(tsx "$(field "m.bonds.seller.chain")")" "seller bond at position i (paper)"
require "$PAPER" "$(tsx "$(field "m.payoffs.buyer_resolve_net.latex")")" "buyer net resolve payoff (paper)"
require "$PAPER" "$(tsx "$(field "m.gap.latex")")" "deterrent gap (paper)"
for cell in "$(field "m.outcomes.latex[0][0]")" "$(field "m.outcomes.latex[0][1]")" "$(field "m.outcomes.latex[1][0]")" "$(field "m.outcomes.latex[1][1]")"; do
    require "$PAPER" "$(cell_tsx "$cell")" "outcome cell (paper): $cell"
done
# The behavioral paper retypes the same four cells (and the u_b, u_s header) in its own table.
for cell in "$(field "m.outcomes.latex[0][0]")" "$(field "m.outcomes.latex[0][1]")" "$(field "m.outcomes.latex[1][0]")" "$(field "m.outcomes.latex[1][1]")"; do
    require "$BEHAVIORAL" "$(cell_tsx "$cell")" "outcome cell (behavioral paper): $cell"
done
require "$PAPER" "once performance has occurred and not before" "theorem (b)'s conditioning: the buyer's plan (paper)"
# The mechanism page renders its numbers from the module, never retypes them.
require "$KERNEL_PAGE" "KERNEL_EQUILIBRIUM" "the mechanism page imports the module"
if grep -qE "The buyer locks twenty|Forty is held|locks twenty too" "$KERNEL_PAGE"; then
    echo "❌ equilibrium drift: the mechanism page retypes the example's numbers instead of rendering them from $MODULE"
    fail=1
fi
# The chain example (the two-party example shared by three sellers) is the
# module's too: its derived arrays are recomputed from the legs here, and the
# mechanism page's figure and the FAQ's cumulative-bond answer render from it.
if ! node -e '
const c=require("./'"$MODULE"'").example.chain; let t=0; const cum=c.legs.map(l=>t+=l.payment);
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const ok = c.trade===t && eq(c.cumulative,cum) && eq(c.seller_bonds,cum.map(g=>2*g))
  && c.seller_bonds_total===cum.reduce((s,g)=>s+2*g,0) && eq(c.buyer_bonds,c.legs.map(l=>2*l.payment))
  && c.buyer_total===c.legs.reduce((s,l)=>s+2*l.payment,0)
  && c.if_every_seller_bonded_the_whole_trade.each===2*t
  && c.if_every_seller_bonded_the_whole_trade.total===2*t*c.legs.length;
process.exit(ok?0:1)'; then
    echo "❌ equilibrium drift: example.chain's derived arrays do not follow from its legs in $MODULE"
    fail=1
fi
require "$KERNEL_PAGE" "example.chain" "the mechanism page's figure legs come from the module"
require "$FAQ_PAGE" "KERNEL_EQUILIBRIUM" "the builders' FAQ imports the module"
require "$FAQ_PAGE" "example.chain" "the FAQ's cumulative-bond answer renders the chain example from the module"
for f in "$KERNEL_PAGE" "$FAQ_PAGE"; do
    if grep -qE "payment: 6 \}|6\.00 to the first|12\.00, 18\.00|twenty in all|ten-token" "$f"; then
        echo "❌ equilibrium drift: $f retypes the chain example's numbers instead of rendering them from $MODULE"
        fail=1
    fi
done
if [ "$fail" -ne 0 ]; then exit 1; fi
echo "[equilibrium-owner] clean — Lean, THEORY.md, the paper, the behavioral paper's table, the mechanism page, and the FAQ agree with $MODULE"
