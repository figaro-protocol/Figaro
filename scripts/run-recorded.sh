#!/usr/bin/env bash
# run-recorded.sh — the run step of a dispatch workflow: runs a command whose
# verdict a later step reads, and never fails on the command's exit code.
#
#   run-recorded.sh <log> <lines> <command>...
#
# The command's output, both streams, goes to <log>, and the last <lines> lines
# of it are printed. The exit code is written to $GITHUB_OUTPUT as `code`, and
# this script then exits 0, so the steps that write and upload the results run;
# the job's last step fails on the code (.github/actions/fail-on-code, or the
# job's own verdict). Called by the kani, kontrol, mutation and necessist
# dispatch workflows and by the mewt action.
set -uo pipefail
log=$1 lines=$2
shift 2
"$@" > "$log" 2>&1
code=$?
tail -n "$lines" "$log"
echo "code=$code" >> "$GITHUB_OUTPUT"
exit 0
