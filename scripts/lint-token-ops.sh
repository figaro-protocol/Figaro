#!/bin/bash
# lint-token-ops.sh — Gate: every ERC20 token-moving call site in production
# `src/` must be tracked in `certora/token-ops.inventory`.
#
# Rationale: FigaroCore's economic security depends on every token movement
# being accounted for by a formal-verification rule. A new `transfer` /
# `transferFrom` / `safeTransfer` / `safeTransferFrom` call, or a Permit2 pull
# (`permitTransferFrom` / `permitWitnessTransferFrom`), merged without a
# matching spec entry is a silent surface expansion. This script compares the
# actual call-site set against the inventory and refuses on any mismatch.
#
# A call site is keyed to the function that makes it and to the call's own
# text, never to its line:
#
#     <path> :: <Contract>.<function> :: <call>[ #<n>]
#
# `<call>` is the call with comments removed and whitespace collapsed
# (`token.safeTransferFrom(from, address(this), amount)`); `#<n>` numbers the
# second and later identical calls in one function, in source order. So an edit
# that moves lines leaves the gate green, while a call added, deleted, rewritten
# or moved to another function fails it, naming the function.
#
# Usage: lint-token-ops.sh [--root <dir>] [ignored file args...]
#   --root <dir>  scan <dir>/src against <dir>/certora/token-ops.inventory
#                 (default: the repository root). Other arguments — the staged
#                 paths lint-staged appends — are ignored: the scan is whole-tree.
#
# Exit codes:
#   0 — inventory matches source exactly
#   1 — mismatch (new untracked call, or stale inventory entry)
#   2 — tooling error (missing inventory, python3 unavailable)

#
#   bash scripts/lint-token-ops.sh              — the tree
#   bash scripts/lint-token-ops.sh --self-test  — prove it fires and stays quiet

set -u

if [ "${1:-}" = "--self-test" ]; then
    self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; fail=0
    mkdir -p "$tmp/src" "$tmp/certora"
    printf 'contract A {\n    function pay(address to, uint256 n) external {\n        token.safeTransfer(to, n);\n    }\n}\n' > "$tmp/src/A.sol"
    printf 'src/A.sol :: A.pay :: token.safeTransfer(to, n) | payout | ruleA\n' > "$tmp/certora/token-ops.inventory"
    if bash "$self" --root "$tmp" >/dev/null 2>&1; then echo "[token-ops] self-test: quiet when the inventory lists the one call — ok"; else echo "[token-ops] self-test: fired on a matching inventory — FAIL"; fail=1; fi
    printf 'contract B {\n    function pull(address from, uint256 n) external {\n        token.transferFrom(from, address(this), n);\n    }\n}\n' > "$tmp/src/B.sol"
    if ! bash "$self" --root "$tmp" >/dev/null 2>&1; then echo "[token-ops] self-test: fires on a call the inventory does not list — ok"; else echo "[token-ops] self-test: quiet on an unlisted call — FAIL"; fail=1; fi
    rm "$tmp/src/B.sol" "$tmp/src/A.sol"; printf 'contract A {}\n' > "$tmp/src/A.sol"
    if ! bash "$self" --root "$tmp" >/dev/null 2>&1; then echo "[token-ops] self-test: fires on an inventory line whose call is gone — ok"; else echo "[token-ops] self-test: quiet on a stale inventory line — FAIL"; fail=1; fi
    exit $fail
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
while [ "$#" -gt 0 ]; do
    case "$1" in
        --root)
            [ "$#" -ge 2 ] || { echo "❌ --root needs a directory" >&2; exit 2; }
            ROOT="$(cd "$2" && pwd)" || exit 2
            shift 2 ;;
        *) shift ;;
    esac
done

INVENTORY="$ROOT/certora/token-ops.inventory"
SRC_ROOT="$ROOT/src"

if [ ! -f "$INVENTORY" ]; then
    echo "❌ inventory not found: $INVENTORY" >&2
    exit 2
fi
command -v python3 >/dev/null 2>&1 || { echo "❌ python3 not found" >&2; exit 2; }

read -r -d '' SCAN_PY <<'PY'
import os, re, sys

root, src_root, inventory = sys.argv[1], sys.argv[2], sys.argv[3]
EXCLUDE = ("src/mocks/", "src/echidna/")
CALL = re.compile(r"\.(safeTransferFrom|safeTransfer|transferFrom|transfer|permitWitnessTransferFrom|permitTransferFrom)\s*\(")
DECL = re.compile(r"\b(contract|library|interface)\s+([A-Za-z_]\w*)[^{;]*\{")
FUNC = re.compile(r"\b(?:function\s+([A-Za-z_]\w*)|modifier\s+([A-Za-z_]\w*)|(constructor|receive|fallback))\s*\(")

def strip(text):
    """Blank comments and string literals, keeping every offset and newline."""
    out, i, n = list(text), 0, len(text)
    while i < n:
        if text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            for k in range(i, j): out[k] = " "
            i = j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            for k in range(i, j):
                if out[k] != "\n": out[k] = " "
            i = j
        elif text[i] in "\"'":
            q, j = text[i], i + 1
            while j < n and text[j] != q:
                j += 2 if text[j] == "\\" else 1
            for k in range(i + 1, min(j, n)): out[k] = " "
            i = j + 1
        else:
            i += 1
    return "".join(out)

def normalize(s):
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"\(\s+", "(", s); s = re.sub(r"\s+\)", ")", s)
    s = re.sub(r"\[\s+", "[", s); s = re.sub(r"\s+\]", "]", s)
    s = re.sub(r"\s*,\s*", ", ", s); s = re.sub(r"\s*\.\s*", ".", s)
    return s

def receiver_start(t, dot):
    """Walk back from the '.' over identifiers, member access, calls and indexing."""
    i = dot
    while i > 0:
        c = t[i - 1]
        if c.isalnum() or c in "_.":
            i -= 1
        elif c in ")]":
            close, open_ = c, "(" if c == ")" else "["
            depth, j = 0, i - 1
            while j >= 0:
                if t[j] == close: depth += 1
                elif t[j] == open_:
                    depth -= 1
                    if depth == 0: break
                j -= 1
            i = j
        else:
            break
    return i

def call_end(t, open_paren):
    depth, j = 0, open_paren
    while j < len(t):
        if t[j] == "(": depth += 1
        elif t[j] == ")":
            depth -= 1
            if depth == 0: return j + 1
        j += 1
    return len(t)

def scopes(t):
    """[(start, end, name)] for every contract and function body, by brace depth."""
    found = []
    for pattern, kind in ((DECL, "c"), (FUNC, "f")):
        for m in pattern.finditer(t):
            if kind == "c":
                name, brace = m.group(2), m.end() - 1
            else:
                name = m.group(1) or m.group(2) or m.group(3)
                k = call_end(t, m.end() - 1)
                while k < len(t) and t[k] not in "{;": k += 1
                if k >= len(t) or t[k] == ";": continue  # declaration without a body
                brace = k
            depth, j = 0, brace
            while j < len(t):
                if t[j] == "{": depth += 1
                elif t[j] == "}":
                    depth -= 1
                    if depth == 0: break
                j += 1
            found.append((brace, j, name, kind))
    return found

def enclosing(found, pos, kind):
    best = None
    for s, e, name, k in found:
        if k == kind and s < pos < e and (best is None or s > best[0]):
            best = (s, name)
    return best[1] if best else None

actual = {}
for dirpath, _, files in os.walk(src_root):
    for f in sorted(files):
        if not f.endswith(".sol"): continue
        full = os.path.join(dirpath, f)
        rel = os.path.relpath(full, root).replace(os.sep, "/")
        if rel.startswith(EXCLUDE): continue
        with open(full, encoding="utf-8") as fh:
            t = strip(fh.read())
        found = scopes(t)
        counts = {}
        for m in CALL.finditer(t):
            start = receiver_start(t, m.start())
            end = call_end(t, m.end() - 1)
            call = normalize(t[start:end])
            contract = enclosing(found, m.start(), "c") or "<file>"
            func = enclosing(found, m.start(), "f") or "<top>"
            base = f"{rel} :: {contract}.{func} :: {call}"
            counts[base] = counts.get(base, 0) + 1
            key = base if counts[base] == 1 else f"{base} #{counts[base]}"
            actual[key] = t.count("\n", 0, m.start()) + 1

declared = set()
with open(inventory, encoding="utf-8") as fh:
    for raw in fh:
        line = raw.strip()
        if not line or line.startswith("#"): continue
        key = re.split(r"\s\|\s", line, maxsplit=1)[0].strip()
        parts = [p.strip() for p in key.split(" :: ")]
        if len(parts) != 3:
            print(f"MALFORMED\t{line}")
            continue
        parts[2] = normalize(parts[2]) if not re.search(r" #\d+$", parts[2]) else \
            normalize(re.sub(r" #\d+$", "", parts[2])) + " " + re.search(r"#\d+$", parts[2]).group(0)
        declared.add(" :: ".join(parts))

for key in sorted(set(actual) - declared):
    print(f"UNTRACKED\t{key}\t{actual[key]}")
for key in sorted(declared - set(actual)):
    print(f"STALE\t{key}")
print(f"COUNT\t{len(actual)}")
PY

report=$(python3 -c "$SCAN_PY" "$ROOT" "$SRC_ROOT" "$INVENTORY") || {
    echo "❌ token-ops scan failed" >&2
    exit 2
}

untracked=$(printf '%s\n' "$report" | awk -F'\t' '$1=="UNTRACKED"{print "   + " $2 "   (line " $3 ")"}')
stale=$(printf '%s\n' "$report" | awk -F'\t' '$1=="STALE"{print "   - " $2}')
malformed=$(printf '%s\n' "$report" | awk -F'\t' '$1=="MALFORMED"{print "   ! " $2}')
count=$(printf '%s\n' "$report" | awk -F'\t' '$1=="COUNT"{print $2}')

status=0

if [ -n "$malformed" ]; then
    status=1
    echo "❌ Malformed inventory entry(ies) — expected \`<path> :: <Contract>.<function> :: <call> | <role> | <spec coverage>\`:"
    echo "$malformed"
    echo ""
fi

if [ -n "$untracked" ]; then
    status=1
    echo "❌ Untracked token-moving call site(s) — add to certora/token-ops.inventory:"
    echo "$untracked"
    echo ""
fi

if [ -n "$stale" ]; then
    status=1
    echo "❌ Stale inventory entry(ies) — call deleted, rewritten or moved to another function without an update:"
    echo "$stale"
    echo ""
fi

if [ $status -eq 0 ]; then
    echo "✅ token-ops inventory in sync ($count call site(s) tracked)"
fi

exit $status
