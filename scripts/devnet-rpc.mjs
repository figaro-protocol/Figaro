// The local chain: its id, where it answers, and the one setting that names
// another node, for the scripts that run on node. The shell scripts read the
// same address from scripts/devstack-common.sh. No `import.meta` here, so a
// Playwright helper can load it as well as Node.

/** Anvil's default chain id, the devnet's. */
export const DEVNET_CHAIN_ID = 31337;

export const DEVNET_RPC_URL = "http://127.0.0.1:8545";

/** The node a script reads: `RPC_URL`, else the local chain. Set and empty is
 *  unset, as in the shell scripts. */
export const rpcUrlFromEnv = () => process.env.RPC_URL || DEVNET_RPC_URL;
