#!/usr/bin/env bash
# Print the SP1 release a checkout is locked to, as its tag (v<version>): the
# sp1-sdk version of the prover workspace's Cargo.lock. The one read of it: the
# CI action (.github/actions/sp1), provision.sh and build-guest.sh call this,
# so the toolchain, the build image and the library are one release. It stands
# beside the build recipe, under the paths scripts/check-release-revision.mjs
# compares, because a different read builds another key.
#
#   sp1-version.sh [<Cargo.lock>]     default: this checkout's prover/Cargo.lock
set -euo pipefail

LOCK="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/prover/Cargo.lock}"
[ -f "$LOCK" ] || { echo "no Cargo.lock at $LOCK" >&2; exit 1; }
VERSION=$(awk '/^name = "sp1-sdk"$/{getline; gsub(/version = |"/, ""); print; exit}' "$LOCK")
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || { echo "could not read the sp1-sdk version from $LOCK" >&2; exit 1; }
echo "v$VERSION"
