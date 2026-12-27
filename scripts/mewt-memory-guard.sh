#!/usr/bin/env bash
# mewt-memory-guard.sh — runs one test command of mewt and ends it when the machine runs
# out of memory, so a mutant that loops and allocates is counted as timed out and the
# runner lives. A runner that runs out of memory is shut down, and its job's results are
# lost with it.
#
#   scripts/mewt-memory-guard.sh <command> [<argument> ...]
#
# It exits with the command's code while at least FLOOR_KB (3 GiB) of memory stay
# available. Below that it kills the command and everything the command started, then
# sleeps: mewt's own per-mutant timeout ends the sleep and records Timeout. mewt starts
# each test command in a session of its own, so the process group of this script holds
# the test's processes and not mewt.
set -uo pipefail

floor=${FLOOR_KB:-3145728}
meminfo=${MEMINFO:-/proc/meminfo}

"$@" &
child=$!
group=$(ps -o pgid= -p $$ | tr -d ' ')
while kill -0 "$child" 2>/dev/null; do
    available=$(awk '/^MemAvailable:/ { print $2 }' "$meminfo")
    if (( ${available:-$floor} < floor )); then
        echo "memory guard: $available KiB available, under $floor: the test command is killed" >&2
        # Everything of the group but this script and the shell that leads the group.
        ps -A -o pid=,pgid= | awk -v g="$group" -v me="$$" '$2 == g && $1 != g && $1 != me { print $1 }' \
            | xargs kill -KILL 2>/dev/null
        exec sleep 86400
    fi
    sleep 0.5
done
wait "$child"
