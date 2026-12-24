#!/usr/bin/env bash
# emit-abi-bundle.sh — the tracked ABI bundle for non-TS integrators.
#
# Emits abi/<Contract>.json (the bare ABI array, pretty-printed) for every
# contract source behind the deployments/<chainId>.json record shape — the six
# public-surface sources an integrator without the TS SDK needs to speak to a
# deployment. The record's keyRegistry is the list of keys every kind is
# registered in (KeyRegistry). Source of truth is the forge build artifact; this script only
# extracts, never edits. Run after `forge build`; the Foundry workflow's
# "Check the tracked ABI bundle against the build" step fails when the tracked
# bundle differs from the artifacts, and `sdk/tests/abiParity.test.ts` fails
# when the tracked bundle and the SDK's hand-written ABIs differ.
#
#   ./scripts/emit-abi-bundle.sh            # writes abi/*.json
#   ./scripts/emit-abi-bundle.sh <outdir>   # writes elsewhere (the drift guard)

set -euo pipefail
cd "$(dirname "$0")/.."
OUT_DIR="${1:-abi}"

# The deployments-record surface (deployments/README.md), one artifact each:
# the contracts of scripts/release-code-lib.mjs, the one list of them, which
# the deployment checks read too.
CONTRACTS=()
while IFS= read -r c; do CONTRACTS+=("$c"); done < <(
    node --input-type=module -e 'import { CONTRACTS } from "./scripts/release-code-lib.mjs"; console.log(Object.values(CONTRACTS).join("\n"));'
)
[ "${#CONTRACTS[@]}" -gt 0 ] || { echo "❌ emit-abi-bundle: could not read the contracts from scripts/release-code-lib.mjs (needs Node.js)" >&2; exit 1; }

mkdir -p "$OUT_DIR"
for c in "${CONTRACTS[@]}"; do
    artifact="out/${c}.sol/${c}.json"
    if [ ! -f "$artifact" ]; then
        echo "❌ emit-abi-bundle: $artifact missing — run forge build first" >&2
        exit 1
    fi
    python3 - "$artifact" "$OUT_DIR/${c}.json" <<'PY'
import json, sys
artifact, dest = sys.argv[1], sys.argv[2]
with open(artifact) as f:
    abi = json.load(f)["abi"]
with open(dest, "w") as f:
    json.dump(abi, f, indent=2, sort_keys=False)
    f.write("\n")
PY
done
echo "[abi-bundle] emitted ${#CONTRACTS[@]} ABIs → $OUT_DIR/"
