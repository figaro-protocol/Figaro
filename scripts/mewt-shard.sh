#!/usr/bin/env bash
# mewt-shard.sh — cuts the mutants `mewt mutate` stored down to one job's share, for the
# mewt action (.github/actions/mewt). mewt has no shard option, and `mewt run` given no
# target runs the stored mutants that have no outcome: what is left here is what runs.
#
#   scripts/mewt-shard.sh <db> "<types>" <shard> <shards>
#
# <db> holds the mutants of one file. <types> are the mutation types of the job, separated
# by commas; empty keeps every type. Of those, in the order of their place in the file, the
# job keeps every <shards>-th from the <shard>-th, so the <shards> jobs of one file and
# group hold each mutant once. Every other mutant is deleted from <db>.
set -euo pipefail

db=${1:?usage: mewt-shard.sh <db> <types> <shard> <shards>}
types=${2-}
shard=${3:?the shard, from 1}
shards=${4:?the number of shards}
[[ "$types" =~ ^[A-Z,]*$ ]] || { echo "::error::not a list of mutation types: $types"; exit 1; }
[[ "$shard" =~ ^[1-9][0-9]*$ && "$shards" =~ ^[1-9][0-9]*$ ]] && (( shard <= shards )) \
    || { echo "::error::not a shard: $shard of $shards"; exit 1; }
[ -f "$db" ] || { echo "::error::no database at $db"; exit 1; }

of_group="'$types' = '' OR instr(',$types,', ',' || mutation_slug || ',') > 0"
total=$(sqlite3 "$db" "SELECT count(*) FROM mutants WHERE $of_group")
sqlite3 "$db" "DELETE FROM mutants WHERE id NOT IN (
    SELECT id FROM (
        SELECT id, row_number() OVER (ORDER BY byte_offset, mutation_slug, old_text, new_text) - 1 AS n
        FROM mutants WHERE $of_group)
    WHERE n % $shards = $shard - 1)"
echo "shard $shard of $shards: $(sqlite3 "$db" "SELECT count(*) FROM mutants") of the $total mutants of the group"
