#!/usr/bin/env bash
# tool-version.sh — print the release tool-versions (at the repository root)
# states for a tool, or with `sha256` the checksum it states for the download.
#
#   scripts/tool-version.sh foundry          → v1.5.1
#   scripts/tool-version.sh tlc sha256       → the jar's sha256
#   TOOL_VERSIONS=<file> scripts/tool-version.sh <tool>     another checkout's file
#
# It fails, printing nothing on stdout, for a tool the file does not name, a
# tool named twice, or a field the line does not carry.
set -euo pipefail

FILE="${TOOL_VERSIONS:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/tool-versions}"
TOOL="${1:?usage: tool-version.sh <tool> [sha256]}"
case "${2:-release}" in
    release) FIELD=2 ;;
    sha256) FIELD=3 ;;
    *) echo "tool-version.sh: the second argument is sha256 or nothing" >&2; exit 1 ;;
esac
[ -f "$FILE" ] || { echo "tool-version.sh: no $FILE" >&2; exit 1; }
VALUE=$(awk -v tool="$TOOL" -v field="$FIELD" '
    $1 == tool { n++; value = $field }
    END { if (n == 1 && value != "") print value; else exit 1 }' "$FILE") \
    || { echo "tool-version.sh: $FILE states no ${2:-release} for $TOOL, or names it twice" >&2; exit 1; }
printf '%s\n' "$VALUE"
