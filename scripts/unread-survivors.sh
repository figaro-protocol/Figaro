#!/usr/bin/env bash
# unread-survivors.sh — the survivors of a mutation run that no one has read.
#
#   unread-survivors.sh <read list> <survivors>
#
# Prints each line of <survivors> that <read list> does not hold, whole line
# against whole line. The read list is written indented inside a workflow, so
# its leading spaces are dropped. Exits 0 whether or not a line is left. The
# one owner of this for mewt-verdict.sh and mutation-dispatch.yml.
set -euo pipefail
sed 's/^ *//' "$1" | grep -vxF -f - "$2" || [ $? = 1 ]
