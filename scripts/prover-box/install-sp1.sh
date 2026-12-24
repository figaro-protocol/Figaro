#!/usr/bin/env bash
# Install the SP1 toolchain (cargo-prove and the succinct rustc) of one release
# into ~/.sp1/bin. The CI action (.github/actions/sp1) installs with it, and it
# reads nothing of a runner, so any machine that builds the guest can.
#
#   install-sp1.sh <tag>      the release as sp1-version.sh prints it, v<version>
#
# sp1up is fetched from the repository at the release's own tag, never from
# `main` and never by piping https://sp1up.succinct.xyz into bash: a caller
# may hold a signing identity or a relay's key, and only code the lock names
# runs beside it. That installer also exits when it cannot edit a shell
# profile; this script edits none, so the caller puts ~/.sp1/bin on its path.
# sp1up asks the GitHub API for the release and reads GITHUB_TOKEN when set.
set -euo pipefail

TAG="${1:?usage: install-sp1.sh <SP1 release tag>}"
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+ ]] || { echo "not an SP1 release tag: $TAG" >&2; exit 1; }
mkdir -p "$HOME/.sp1/bin"
curl -sSfL "https://raw.githubusercontent.com/succinctlabs/sp1/${TAG}/sp1up/sp1up" \
    -o "$HOME/.sp1/bin/sp1up"
chmod +x "$HOME/.sp1/bin/sp1up"
"$HOME/.sp1/bin/sp1up" --version "$TAG"
