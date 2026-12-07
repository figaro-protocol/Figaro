#!/usr/bin/env bash
#
# lint-solidity-import-direction.sh — src/ imports point DOWN the layers and
# never from one registry to the other. The layers (docs/OPEN_WORLD.md § 1):
#
#   src/core   — the Core. Imports only src/core.
#   src/registries    — the two registries, the list of keys (KeyRegistry) and
#                       the members registry (MembersRegistry). They import
#                       nothing under src/: they stand side by side and neither
#                       reads the other (docs/OPEN_WORLD.md § 1).
#   src/rewards       — designer rewards: the usage counter, the minter, the
#                       florin. May import src/core and src/rewards; binds a
#                       registry through a locally declared interface, never
#                       by importing it.
#   src/composability — contracts that compose the Core with outside contracts.
#                       May import anything below; nothing imports it.
#
# Libraries outside src/ (OpenZeppelin, forge-std, Permit2, Uniswap, SP1) are
# not layers and are not checked; src/mocks and src/echidna are test doubles,
# not layers, and are skipped. Staged mode takes the staged .sol files;
# `--all` sweeps src/; `--self-test` runs the fixtures. Exit 1 on a violation.

set -euo pipefail

layer_of() {
    case "$1" in
        src/core/*) echo core ;;
        src/registries/*) echo registries ;;
        src/rewards/*) echo rewards ;;
        src/composability/*) echo composability ;;
        src/mocks/*|src/echidna/*) echo skip ;;
        *) echo other ;;
    esac
}

# The imported path, repo-relative: "src/x/Y.sol" as written, or a relative
# path resolved against the importing file's directory.
resolve_import() {
    local file="$1" spec="$2" dir
    case "$spec" in
        src/*) echo "$spec" ;;
        ./*|../*) dir=$(cd "$(dirname "$file")/$(dirname "$spec")" 2>/dev/null && pwd -P) || { echo "$spec"; return; }
                  echo "${dir#"$(pwd -P)"/}/$(basename "$spec")" ;;
        *) echo "$spec" ;;
    esac
}

check_file() {
    local file="$1" from to spec target bad=0
    from=$(layer_of "$file")
    [[ "$from" == skip || "$from" == other ]] && return 0
    while IFS= read -r spec; do
        target=$(resolve_import "$file" "$spec")
        case "$target" in src/*) ;; *) continue ;; esac
        to=$(layer_of "$target")
        [[ "$to" == skip ]] && continue
        case "$from:$to" in
            core:core) ;;
            core:*) echo "[solidity-import-direction] $file imports $target — the Core imports only src/core"; bad=1 ;;
            registries:*) echo "[solidity-import-direction] $file imports $target — a registry imports nothing under src/ (the two registries stand side by side, neither reads the other)"; bad=1 ;;
            rewards:registries) echo "[solidity-import-direction] $file imports $target — rewards bind a registry through a local interface, never an import"; bad=1 ;;
            *:composability) echo "[solidity-import-direction] $file imports $target — nothing imports src/composability"; bad=1 ;;
            *) ;;
        esac
    done < <(grep -oE '^import[^;]*"[^"]+"' "$file" | sed -E 's/.*"([^"]+)"$/\1/')
    return $bad
}

if [[ "${1:-}" == "--self-test" ]]; then
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
    mkdir -p "$tmp/src/core" "$tmp/src/registries" "$tmp/src/rewards" "$tmp/src/composability"
    printf 'import "src/registries/R.sol";\n' > "$tmp/src/core/A.sol"
    printf 'import "./S.sol";\n' > "$tmp/src/registries/R.sol"
    printf 'contract S {}\n' > "$tmp/src/registries/S.sol"
    printf 'import "src/core/K.sol";\n' > "$tmp/src/rewards/U.sol"
    printf 'import {K} from "src/core/K.sol";\n' > "$tmp/src/composability/W.sol"
    out=$(cd "$tmp" && bash "$OLDPWD/$0" --all) || true
    got=$(printf '%s\n' "$out" | grep -c 'imports' || true)
    if [[ "$got" -eq 2 ]] && printf '%s\n' "$out" | grep -q 'src/core/A.sol' && printf '%s\n' "$out" | grep -q 'src/registries/R.sol'; then
        echo "[solidity-import-direction] self-test: a Core file importing a registry and a registry importing its sibling fire; rewards importing the Core and app importing the Core pass — ok"; exit 0
    fi
    echo "[solidity-import-direction] self-test: expected exactly the core→registry and registry→registry hits, got:"; printf '%s\n' "$out" | sed 's/^/    /'; exit 1
fi

if [[ "${1:-}" == "--all" ]]; then
    files=(); while IFS= read -r f; do files+=("$f"); done < <(find src -name '*.sol' | sort)
else
    # lint-staged may pass absolute paths; layer_of reads repository-relative ones.
    REPO_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)
    set -- "${@#"$REPO_ROOT"/}"; set -- "${@#"${REPO_ROOT#/private}"/}"
    files=("$@")
fi
violations=0
for file in ${files[@]+"${files[@]}"}; do
    [[ -f "$file" ]] || continue
    case "$file" in src/*.sol|*/src/*.sol) ;; *) continue ;; esac
    check_file "$file" || violations=$((violations + 1))
done
if (( violations > 0 )); then echo ""; echo "[solidity-import-direction] $violations file(s) import across a layer or between the registries."; exit 1; fi
echo "[solidity-import-direction] clean — every src/ import points down a layer and never from one registry to the other"
