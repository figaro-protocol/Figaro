#!/usr/bin/env bash
# fetch-tlc.sh — download the TLC jar at the release tool-versions states into
# formal/tla2tools.jar (or the path given), and refuse a file whose sha256 is
# not the one stated there. The one download of it: the Foundry workflow's
# TLC job runs this, and scripts/test-tla.sh names it when the jar is absent.
#
#   scripts/fetch-tlc.sh [<path of the jar>]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JAR="${1:-$SCRIPT_DIR/../formal/tla2tools.jar}"
RELEASE=$(bash "$SCRIPT_DIR/tool-version.sh" tlc)
WANT=$(bash "$SCRIPT_DIR/tool-version.sh" tlc sha256)

curl -sSfL -o "$JAR" "https://github.com/tlaplus/tlaplus/releases/download/${RELEASE}/tla2tools.jar"
if command -v sha256sum >/dev/null 2>&1; then GOT=$(sha256sum "$JAR"); else GOT=$(shasum -a 256 "$JAR"); fi
GOT=${GOT%% *}
if [ "$GOT" != "$WANT" ]; then
    rm -f "$JAR"
    echo "❌ the TLC jar of $RELEASE has sha256 $GOT, and tool-versions states $WANT: the file was removed" >&2
    exit 1
fi
echo "TLC $RELEASE at $JAR (sha256 $GOT)"
