/**
 * The chain-read half of drive-live-batch.mjs's preflight, as a pure function
 * of what the script read: what stops the run before anything is spent.
 *
 * Only what the trade needs is a gap: the RPC answers for the chain the
 * deployment record names, and the relay holds the state behind the
 * verifier's root. (The balances, the gas floors and the env-only checks stay
 * in the script.)
 *
 * @param {object} r
 * @param {number} r.chainId          the RPC's chain id
 * @param {number} r.recordChainId    the deployment record's chain id
 * @param {string} r.relayStateRoot   the relay's state-root mirror
 * @param {string} r.stateRoot        the verifier's state root on chain
 * @returns {{ gaps: string[] }}
 */
export function preflightFindings(r) {
    const gaps = [];
    if (r.chainId !== r.recordChainId) {
        gaps.push(`chain id mismatch: RPC says ${r.chainId}, record says ${r.recordChainId}`);
    }
    if (r.relayStateRoot !== r.stateRoot) {
        gaps.push(`sequencer state-root mirror ${r.relayStateRoot} != on-chain ${r.stateRoot} — the relay does not hold the state behind the verifier's root (its STATE_PATH file)`);
    }
    return { gaps };
}
