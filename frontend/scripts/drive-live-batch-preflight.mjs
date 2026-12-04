/**
 * The chain-read half of drive-live-batch.mjs's preflight, as a pure function
 * of what the script read: what stops the run, and what it only notes.
 *
 * A gap stops the run before anything is spent, and only what the trade needs
 * is a gap: the RPC answers for the chain the deployment record names, and the
 * relay holds the state behind the verifier's root. (The balances, the gas
 * floors and the env-only checks stay in the script.)
 *
 * The usage counter's gates are never a gap. A live member stake for the
 * seller, standing the seasoning time, and a live registration of the process
 * design under the process design kind, standing the seasoning time, bear on
 * the COUNT of a use alone (UsageCounter._refusal); the trade needs neither.
 * A gate that fails is a notice that the run's usage claim will count
 * nothing. The claim is still sent: a first order's claim attributes its
 * process whatever the count's gates say (the counter writes the attribution
 * before it reads them, and the relay's pre-filter keeps a claim that
 * attributes), and the counter skips the count without refusing the batch's
 * accrual, so the batch lands, ProcessAttributed is emitted, and no
 * BatchAccrualSkipped is. The walkaway sends no usage claim and reads none of
 * these gates.
 *
 * @param {object} r
 * @param {boolean} r.walkaway
 * @param {number} r.chainId          the RPC's chain id
 * @param {number} r.recordChainId    the deployment record's chain id
 * @param {string} r.relayStateRoot   the relay's state-root mirror
 * @param {string} r.stateRoot        the verifier's state root on chain
 * @param {string|undefined} r.processDesign
 * @param {readonly [string, bigint, boolean]|null} r.designBinding
 *        the list of keys' (registeredBy, registeredAt, depositWithdrawn) for
 *        the process design; null when none was read
 * @param {string} r.seller
 * @param {bigint} r.sellerLiveSince  MembersRegistry.liveSince(seller); 0 = no live stake
 * @param {bigint} r.seasoning        UsageCounter.seasoning()
 * @param {bigint} r.now              the latest block's timestamp
 * @param {string} r.zeroAddress
 * @returns {{ gaps: string[], notices: string[], countExpected: boolean }}
 *        countExpected: a usage claim is sent and every gate of its count passes
 */
export function preflightFindings(r) {
    const gaps = [];
    if (r.chainId !== r.recordChainId) {
        gaps.push(`chain id mismatch: RPC says ${r.chainId}, record says ${r.recordChainId}`);
    }
    if (r.relayStateRoot !== r.stateRoot) {
        gaps.push(`sequencer state-root mirror ${r.relayStateRoot} != on-chain ${r.stateRoot} — the relay does not hold the state behind the verifier's root (its STATE_PATH file)`);
    }

    const notices = [];
    if (r.walkaway || !r.processDesign) return { gaps, notices, countExpected: false };

    const b = r.designBinding;
    if (!b || b[0] === r.zeroAddress || b[1] === 0n || b[2] === true) {
        notices.push(`process design ${r.processDesign} is not registered with a live stake under the process design kind — the usage claim will count nothing`);
    } else if (b[1] + r.seasoning > r.now) {
        notices.push(`process design ${r.processDesign} has not stood the seasoning time — the usage claim will count nothing before ${b[1] + r.seasoning}`);
    }
    if (r.sellerLiveSince === 0n) {
        notices.push(`seller ${r.seller} holds no live member stake — the usage claim will count nothing`);
    } else if (r.sellerLiveSince + r.seasoning > r.now) {
        notices.push(`seller ${r.seller}'s member stake has not stood the seasoning time — the usage claim will count nothing before ${r.sellerLiveSince + r.seasoning}`);
    }
    return { gaps, notices, countExpected: notices.length === 0 };
}
