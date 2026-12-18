# shellcheck shell=bash
#
# devstack-common.sh — what scripts/devup.sh and scripts/devdown.sh share.
# Sourced, never run. Sourcing defines functions and runs nothing.

# note <text>: prints a step's heading, in bold, after a blank line.
note() { printf '\n\033[1m▸ %s\033[0m\n' "$1"; }
