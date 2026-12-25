# shellcheck shell=bash
#
# devstack-common.sh — what the scripts and the CI action that run a local
# chain share: scripts/devup.sh, scripts/devdown.sh, scripts/deploy-local.sh,
# scripts/anvil-fork.sh, scripts/prover-box/run-fork.sh and
# .github/actions/devnet-chain. Sourced, never run. Sourcing defines functions
# and two constants and runs nothing.

DEVSTACK_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Where the local chain answers. The scripts that run on node read the same
# address from scripts/devnet-rpc.mjs.
DEVNET_RPC_URL="http://127.0.0.1:8545"

# note <text>: prints a step's heading, in bold, after a blank line.
note() { printf '\n\033[1m▸ %s\033[0m\n' "$1"; }

# anvil_accounts [<from> [<to>]]: Anvil's accounts from index <from> up to, and
# not including, <to>, one address a line; with no argument, all of them. Read
# from the one copy, test/fixtures/anvilAccounts.ts, which the tests and the
# browser specs read too: the local chain is started with exactly as many
# accounts as that file holds, so a wallet a spec uses is unlocked and funded.
anvil_accounts() {
    node --no-warnings --experimental-strip-types --input-type=module -e '
        const { ANVIL_ACCOUNTS } = await import(process.argv[1]);
        console.log(ANVIL_ACCOUNTS.slice(...process.argv.slice(2).map(Number)).join("\n"));
    ' "$DEVSTACK_ROOT/test/fixtures/anvilAccounts.ts" "$@"
}

# wait_for_rpc <url>: waits up to a minute for a node at <url> to answer its
# chain id. Returns 1 when none does.
wait_for_rpc() {
    for _ in $(seq 1 120); do
        if cast chain-id --rpc-url "$1" > /dev/null 2>&1; then return 0; fi
        sleep 0.5
    done
    return 1
}

# start_devnet_anvil <log file>: starts the local chain detached at DEVNET_RPC_URL,
# with every account of anvil_accounts unlocked and funded, its output in <log
# file>, and waits for it to answer. Returns 1, after printing the log, when
# it does not.
start_devnet_anvil() {
    local count
    count=$(anvil_accounts | grep -c .) || { echo "could not read Anvil's accounts from test/fixtures/anvilAccounts.ts"; return 1; }
    nohup anvil --port "${DEVNET_RPC_URL##*:}" --accounts "$count" > "$1" 2>&1 &
    if ! wait_for_rpc "$DEVNET_RPC_URL"; then
        echo "anvil did not come up; its log, $1:"
        cat "$1"
        return 1
    fi
}
