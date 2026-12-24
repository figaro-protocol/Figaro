#!/usr/bin/env bash
# matrix-of-files.sh — the two steps the dispatch workflows share when they build a job
# matrix of one job per source file (mewt-rust-sdk-dispatch.yml, necessist-dispatch.yml).
# The entries are a JSON array of objects on stdin, each naming its file under <key>.
#
#   matrix-of-files.sh keep <key> "<files>" < entries
#       prints the entries whose <key> is one of <files>, a list separated by spaces
#       (the workflow's `files` input); every entry when the list is empty. A name that
#       is no entry's file is refused: exit 1, nothing printed on stdout.
#   matrix-of-files.sh write < entries
#       checks the entries make 1 to 256 jobs, the size GitHub takes, and writes them
#       as the output `matrix` ({"include": entries}) to $GITHUB_OUTPUT.
set -euo pipefail

case "${1:-}" in
    keep)
        key=${2:?usage: matrix-of-files.sh keep <key> <files>}
        files=${3-}
        all=$(cat)
        if [ -z "${files// /}" ]; then printf '%s\n' "$all"; exit 0; fi
        want=$(tr -s ' ' '\n' <<< "$files" | sed '/^$/d' | jq -R . | jq -cs .)
        missing=$(jq -cn --argjson all "$all" --argjson want "$want" --arg key "$key" '$want - [$all[][$key]]')
        [ "$missing" = "[]" ] || { echo "::error::not a file of the suite: $missing" >&2; exit 1; }
        jq -cn --argjson all "$all" --argjson want "$want" --arg key "$key" '[$all[] | select(.[$key] as $f | $want | index($f))]'
        ;;
    write)
        all=$(cat)
        n=$(jq length <<< "$all")
        (( n >= 1 && n <= 256 )) || { echo "::error::$n jobs: a matrix takes 1 to 256"; exit 1; }
        echo "matrix={\"include\":$all}" >> "$GITHUB_OUTPUT"
        echo "jobs: $n"
        ;;
    *) echo "usage: matrix-of-files.sh keep <key> <files> | write   (entries on stdin)" >&2; exit 1 ;;
esac
