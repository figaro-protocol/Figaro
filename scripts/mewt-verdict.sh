#!/usr/bin/env bash
# mewt-verdict.sh — the verdict of one finished mewt run. The one owner of it for the jobs
# of .github/workflows/mewt-dispatch.yml and mewt-rust-sdk-dispatch.yml.
#
#   CODE=<mewt's exit code> scripts/mewt-verdict.sh [--empty-is-clean] <out> [<target> <read list>]
#
# <out> is the folder the job's run step wrote: console.log (mewt's output), status.txt
# (`mewt status`) and uncaught.txt (`mewt results` of the target).
#
# The verdict is the last line of mewt's own count, in status.txt:
# "Outcomes: N caught, N uncaught, N timeout, N skipped". The `ids` format of `mewt results`
# lists every mutant, caught or not, so it gives no verdict.
#
# --empty-is-clean: a target mewt finds no mutant in ends with another line, and passes. So
# does a shard that holds none of its file's mutants.
#
# <target> and <read list>: an uncaught mutant passes when the read list names it, one a
# line, as `<target> | '<original text>' -> '<mutation>'` (never by line, so the list
# survives an edit above the line). Without a read list every uncaught mutant fails.
#
# Exit 0: every mutant caught, or each uncaught one read. 2: an uncaught mutant. 3: a mutant
# timed out. 4: the run failed, did not end, left mutants untested, or its count and its list
# of results disagree.
set -e

empty_is_clean=0
if [ "${1:-}" = "--empty-is-clean" ]; then empty_is_clean=1; shift; fi
out=${1:?the folder of the run}
target=${2:-}
read_list=${3:-}

[ "${CODE:-1}" = "0" ] || { echo "::error::mewt exited ${CODE:-none}: the unmutated suite failed or the campaign did not end"; exit 4; }
# mewt counts a timed-out mutant as not tested, so a run of only such mutants says
# "No mutants were tested" too: it is read as ended, for its count of timeouts below.
timed_out=0
if grep -qE '[1-9][0-9]* timeout' "$out/status.txt" && grep -q "Mutation campaign completed" "$out/console.log"; then timed_out=1; fi
if [ "$empty_is_clean" = "1" ] && grep -q "No mutants were tested" "$out/console.log" && grep -q "Mutation campaign completed" "$out/console.log" && [ "$timed_out" = "0" ]; then echo "no mutant in this file"; exit 0; fi
if [ "$empty_is_clean" = "1" ] && grep -q "No mutants to test found in database" "$out/console.log"; then echo "no mutant in this shard"; exit 0; fi
[ "$timed_out" = "1" ] || grep -q "Mutation testing campaign completed successfully" "$out/console.log" || { echo "::error::the campaign did not report its end"; exit 4; }
line=$(grep 'Outcomes:' "$out/status.txt" | tail -1)
[[ "$line" =~ ([0-9]+)\ caught,\ ([0-9]+)\ uncaught,\ ([0-9]+)\ timeout,\ ([0-9]+)\ skipped ]] || { echo "::error::no count of outcomes in mewt's status"; exit 4; }
uncaught=${BASH_REMATCH[2]} timeout=${BASH_REMATCH[3]} skipped=${BASH_REMATCH[4]}
echo "$line"
if [ "$skipped" != "0" ]; then echo "::error::$skipped mutant(s) left untested"; exit 4; fi
if [ "$timeout" != "0" ]; then echo "::error::$timeout mutant(s) timed out"; exit 3; fi
if [ "$uncaught" = "0" ]; then echo "every mutant caught"; exit 0; fi
if [ -z "$read_list" ]; then echo "::error::$uncaught uncaught mutant(s)"; exit 2; fi

grep 'Uncaught  |' "$out/uncaught.txt" \
    | sed -E "s#^ *Uncaught  \| \[[A-Z]+ [0-9]+\] Lines? [0-9-]+: #$target | #" > "$out/survivors.txt"
bash "$(dirname "$0")/unread-survivors.sh" "$read_list" "$out/survivors.txt" > "$out/unread.txt"
[ "$(grep -c . "$out/survivors.txt")" = "$uncaught" ] || { echo "::error::mewt counts $uncaught uncaught, the list of results $(grep -c . "$out/survivors.txt")"; exit 4; }
if [ -s "$out/unread.txt" ]; then echo "::error::uncaught mutant(s) that § 14 has not read:"; cat "$out/unread.txt"; exit 2; fi
echo "$uncaught uncaught, each read in docs/VERIFICATION_MAP.md § 14:"; cat "$out/survivors.txt"
