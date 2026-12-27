#!/usr/bin/env bash
# Checks the compiler bugs listed for solc 0.8.39 against the deployed
# contracts.
#
# The bug list is argotorg/solidity, branch develop, docs/bugs_by_version.json,
# entry "0.8.39". It names three bugs:
#
#   SOL-2026-9  ABIDecodeStaticArrayMemoryAliasing. It affects only the legacy
#               code generator with ABI coder v1. The contracts compile through
#               the IR (foundry.toml's deploy settings with via-IR), so it
#               cannot apply.
#   SOL-2026-10 UnusedStoreEliminatorStaleOverlap. The optimizer step S
#               (UnusedStoreEliminator) may remove a write that depends on a
#               reassigned variable or a variable declared inside a loop.
#   SOL-2026-11 NestedSubassemblyOffsetTruncation. It needs
#               type(C).runtimeCode, which the contracts and their libraries do
#               not use; the script does not check it.
#
# For SOL-2026-10 the script compiles the contracts under the deploy settings
# (via-IR, optimizer on, with foundry.toml's runs and EVM version) twice: with the default optimizer
# sequence, and with the same sequence less its step S. It counts, per
# contract, the stores (sstore, tstore, mstore, mstore8, mcopy) that S removes,
# and compares each count with the one stated in EXPECTED below. A count is
# compared, not a line diff, since a diff prints renamed stores. Any difference
# exits 1, so that the removed stores are read again.
#
# The reading of each removed store, made by hand on the optimized Yul:
#   - the free-pointer write mstore(64, ...) (one in each of five contracts):
#     overwritten at the same location before any read.
#   - KeyRegistry's sstore to dataSlot_2: overwritten at the same slot before
#     any read, and not across a loop back edge.
#   - FigaroBatchVerifier: nine zeros that clear a struct before it is filled,
#     eight in the struct `_decodePV` returns and one in the first field of the
#     struct `_readCommitment` returns. Each is overwritten at the same offset
#     with the decoded word before any read, outside any loop, through a
#     pointer that is never reassigned.
#   None depends on a reassigned variable or on a loop-declared variable.
#
# Usage: scripts/check-solc-0839-bugs.sh        (from any directory)
# solc: $SOLC_0839, else foundry's svm cache, else solc 0.8.39 on PATH.
# Needs python3 and the submodules under lib/.
set -euo pipefail

EXPECTED="WitnessSwapAndCommitCoordinator:1 AttestationCoordinator:1 CommitmentTypes:1 FigaroCore:0 FigaroBatchVerifier:9 KeyRegistry:2 MembersRegistry:1"
STEPS="dfDvulfnTUtnIfxa[r]EscLMVcul [j]Trpeulxa[r]cLvifMCTUca[r]LsTFOtfDnca[r]IulcscCTUtvifMx[scCTUt] TOntnfDIulvifMjmul[jul] VcTOcul jmul"

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SOLC=${SOLC_0839:-}
if [ -z "$SOLC" ]; then
  for c in "$HOME/Library/Application Support/svm/0.8.39/solc-0.8.39" "$HOME/.svm/0.8.39/solc-0.8.39"; do
    [ -x "$c" ] && SOLC=$c && break
  done
fi
[ -z "$SOLC" ] && command -v solc >/dev/null && SOLC=$(command -v solc)
[ -n "$SOLC" ] || { echo "solc 0.8.39 not found: run 'forge build' once, or set SOLC_0839" >&2; exit 2; }
"$SOLC" --version | grep -q "Version: 0.8.39" || { echo "not solc 0.8.39: $SOLC" >&2; exit 2; }
"$SOLC" --version | tail -1
[ -d "$ROOT/lib/solady/src" ] || { echo "lib/ submodules are empty" >&2; exit 2; }

# lib/ entries that are links (a worktree) are allowed by their real path.
ALLOW=.; for d in lib/*/; do ALLOW="$ALLOW,$(cd -P "$d" && pwd -P)"; done
O=$(mktemp -d); trap 'rm -rf "$O"' EXIT
cd "$ROOT"
# The deploy settings are foundry.toml's and the remappings remappings.txt's,
# read as scripts/mythril-docker.sh reads them. via-IR is not read: the
# default profile turns it off for fast local builds, and the deployed code is
# built with it on.
# shellcheck source=foundry-settings.sh
source "$ROOT/scripts/foundry-settings.sh"
RUNS=$(foundry_setting optimizer_runs)
EVM=$(foundry_setting evm_version)
[ -n "$RUNS" ] && [ -n "$EVM" ] || { echo "foundry.toml names no optimizer_runs or evm_version" >&2; exit 2; }
echo "deploy settings: via-IR, optimizer $RUNS runs, $EVM"
foundry_remappings > "$O/remappings.txt"
python3 -I - "$ROOT" "$STEPS" "$O" "$RUNS" "$EVM" <<'PY'
import json, sys, glob, os
root, steps, out, runs, evm = sys.argv[1:6]
files = sorted(f for f in glob.glob(root + "/src/**/*.sol", recursive=True)
               if "/mocks/" not in f and "/echidna/" not in f)
d = {"language": "Solidity",
     "sources": {os.path.relpath(f, root): {"urls": [os.path.relpath(f, root)]} for f in files},
     "settings": {"viaIR": True, "optimizer": {"enabled": True, "runs": int(runs)}, "evmVersion": evm,
                  "remappings": open(out + "/remappings.txt").read().split(),
                  "outputSelection": {"*": {"*": ["irOptimized"]}}}}
json.dump(d, open(out + "/a.json", "w"))
d["settings"]["optimizer"]["details"] = {"yul": True, "yulDetails": {"optimizerSteps": steps + ":fDnTOcmuO"}}
json.dump(d, open(out + "/b.json", "w"))
PY
"$SOLC" --standard-json --base-path . --include-path lib --allow-paths "$ALLOW" < "$O/a.json" > "$O/default.json"
"$SOLC" --standard-json --base-path . --include-path lib --allow-paths "$ALLOW" < "$O/b.json" > "$O/noS.json"

python3 -I - "$O/default.json" "$O/noS.json" "$EXPECTED" <<'PY'
import json, sys, re
a = json.load(open(sys.argv[1])); b = json.load(open(sys.argv[2]))
expected = dict((p.split(":")[0], int(p.split(":")[1])) for p in sys.argv[3].split())
errs = [e["formattedMessage"][:300] for r in (a, b) for e in r.get("errors", []) if e["severity"] == "error"]
if errs:
    print("compile error:", *errs, sep="\n"); sys.exit(1)
ops = ["sstore", "tstore", "mstore", "mstore8", "mcopy"]
def count(y): return sum(len(re.findall(r"\b" + k + r"\(", y)) for k in ops)
got = {}
for f, cs in a["contracts"].items():
    if not f.startswith("src/"): continue
    for c, o in cs.items():
        if o["irOptimized"]:
            got[c] = count(b["contracts"][f][c]["irOptimized"]) - count(o["irOptimized"])
bad = 0
for c in sorted(set(got) | set(expected)):
    g, e = got.get(c), expected.get(c)
    ok = g == e
    bad += not ok
    print(f"{c}: {g} store(s) removed by S, stated {e}" + ("" if ok else "  DIFFERS"))
print("SOL-2026-9: not applicable, the contracts compile through the IR")
if bad:
    print("SOL-2026-10: the counts differ from the stated ones; read the removed stores again"); sys.exit(1)
print("SOL-2026-10: counts equal the stated ones, each removed store read as safe")
PY
