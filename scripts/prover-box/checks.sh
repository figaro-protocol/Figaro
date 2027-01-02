# shellcheck shell=bash
#
# checks.sh — what the shell tests of this folder share: a throwaway work
# directory removed at exit, and the pass and fail lines. Sourced, never run. A
# test ends non-zero when FAILED is 1.

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILED=0
pass() { echo "  ✓ $1"; }
fail() { echo "  ✗ $1"; FAILED=1; }
