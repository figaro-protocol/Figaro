/**
 * What the signer's tests start from: the wallet the signer holds, the
 * contracts and the token its policy names, the policy itself, and a refused
 * verdict. The chain is Sepolia, apart from the local chain the other tests
 * name, so a signature for one is seen not to pass on the other. The
 * addresses are ordered: the Core below the verifier below the token.
 */
import { privateKeyToAccount } from "viem/accounts";
import { APPROVE_SELECTOR, validatePolicy, type SignerPolicy } from "../src/signer/index.js";
import { buildCommitment, buildDomain } from "../src/commitments.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";

type Address = `0x${string}`;
type Hex = `0x${string}`;

/** The key the signer holds, and its wallet. */
export const KEY: Hex = ANVIL_KEYS[1];
export const WALLET = privateKeyToAccount(KEY).address;

export const SIGNER_CHAIN_ID = 11155111;
export const CORE: Address = "0x1111111111111111111111111111111111111111";
export const VERIFIER: Address = "0x2222222222222222222222222222222222222222";
export const TOKEN: Address = "0x3333333333333333333333333333333333333333";
/** The wallet a gate is asked about, where no test needs its key. */
export const ME: Address = "0x7777777777777777777777777777777777777777";
/** An account that is not the signer's wallet. */
export const OTHER_KEY: Hex = ANVIL_KEYS[2];
export const OTHER = privateKeyToAccount(OTHER_KEY).address;
/** A selector that stands for the Core's commit. */
export const COMMIT_SELECTOR: Hex = "0xaaaaaaaa";

/** A policy document as an operator writes it: token ceilings and no ETH. */
export const RAW_POLICY = {
    chainId: SIGNER_CHAIN_ID,
    verifyingContracts: [CORE, VERIFIER],
    contracts: {
        [CORE]: [COMMIT_SELECTOR],
        [TOKEN]: [APPROVE_SELECTOR],
    },
    token: TOKEN,
    ceilings: { perAction: "2000000", perPeriod: "5000000", periodSecs: 86400 },
    egress: ["https://rpc.example"],
    rpcUrl: "https://rpc.example",
};

/** The ceilings of a policy that grants ETH as well: every transaction spends some on its fee. */
export const NATIVE_CEILINGS = { ...RAW_POLICY.ceilings, perActionNative: "2000000", perPeriodNative: "5000000" };

/** `RAW_POLICY` with `overrides`, as `validatePolicy` reads it. Throws, with
 *  the reader's errors, when the document is refused. */
export function policy(overrides: Record<string, unknown> = {}): SignerPolicy {
    const r = validatePolicy({ ...RAW_POLICY, ...overrides });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.policy;
}

/** The typed data of a root order the wallet signs as buyer, under the Core's
 *  domain: its bond is 2 × 500,000, within the policy's ceiling for one act. */
export const commitmentTypedData = (salt = 7n) => buildCommitment({
    processId: `0x${"00".repeat(32)}`,
    buyer: WALLET, seller: OTHER, token: TOKEN,
    payment: 500_000n, runningTotal: 500_000n,
    checkoutHash: `0x${"11".repeat(32)}`,
    salt, commitDeadline: 9_999_999_999n,
}, buildDomain(SIGNER_CHAIN_ID, CORE)).typedData;

/** A period in which nothing was spent yet. */
export const NOTHING_SPENT = { token: 0n, native: 0n };

/** The gate's verdict for a request refused with `reason`: nothing at risk. */
export const refusal = (reason: string) => ({ allow: false, risk: { token: 0n, native: 0n }, reason });
