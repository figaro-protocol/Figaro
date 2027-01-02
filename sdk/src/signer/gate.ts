/**
 * @figaro-protocol/sdk/signer — the policy gate.
 *
 * Pure decision core: policy + request + window state in, decision out. No
 * I/O, no key, no clock reads — the daemon supplies `nowSecs` and the spent
 * window, which is what makes every refusal unit-testable.
 *
 * Risk accounting is deliberately closed-world over how value can LEAVE the
 * wallet: the denomination moves only through allowances (`validatePolicy`
 * refuses any selector but `approve` on the token), so counting every
 * `approve` at its amount bounds all token outflow; native ETH leaves as a
 * payable call's `value` and as the transaction's fee, counted together
 * against the native ceiling (absent = zero = every transaction refused: a
 * fee is ETH). The one call that sends ETH to other addresses is the order
 * fee's Multicall3 bundle, read call by call (`evaluateOrderFeeBundle`): its
 * transfers are bounded by the fee itself. A transaction
 * is read field by field, and one carrying a field the gate does not
 * evaluate is refused. A typed-data signature's risk is the wallet's bonds
 * under the 2× bond math on a Commitment — both when it is buyer and seller.
 * A batch-path ResolveProcess puts nothing new at risk, as the direct path's
 * `resolveProcess` transaction does not: it pays the sellers from bonds
 * already counted at each commit and refunds the rest, so a wallet that
 * bonded up to its window is never refused its own resolve. The gate still
 * reads it — a bytes32 process id and a quantity value — and names both in
 * its decision. The attestation structs put nothing at risk.
 */

import { type Address, type Hex } from "viem";
import { calculateBonds } from "../bonds.js";
import { isEthTransfer, orderFee, orderFeeBundleIn } from "../orderFee.js";
import { AGGREGATE3_VALUE_SELECTOR, MULTICALL3_TARGET, committingSelectors } from "./operatedCalls.js";
import { isBytes32Hex } from "../types.js";
import { ZERO_PROCESS_ID } from "../commitments.js";
import { APPROVE_SELECTOR, QUANTITY_TX_FIELDS, parseAmount, readQuantity, policyForbidsPrimaryType, type SignerPolicy } from "./policy.js";

/** What a request would add to the wallet's exposure. */
export interface RiskDelta {
    token: bigint;
    native: bigint;
}

export interface GateDecision {
    allow: boolean;
    risk: RiskDelta;
    reason: string;
}

/** The rolling-window totals already spent (from the signer's journal). */
export interface SpentWindow {
    token: bigint;
    native: bigint;
}

/** A request that puts nothing new at risk. */
const ZERO_RISK: Readonly<RiskDelta> = { token: 0n, native: 0n };

/** The decision that refuses a request, and why. */
export const refuse = (reason: string): GateDecision =>
    ({ allow: false, risk: ZERO_RISK, reason });

/** A request's hex text in lower case, or `""` when the field is no text. */
const lowerText = (value: unknown): string => (typeof value === "string" ? value.toLowerCase() : "");

/** Why a request that names `chainId` is refused, or null when it names the
 *  policy's chain. `noun` says what named it. */
function chainRefusal(policy: SignerPolicy, chainId: unknown, noun: string): GateDecision | null {
    if (readQuantity(chainId) === BigInt(policy.chainId)) return null;
    return refuse(`${noun} chainId ${String(chainId ?? "(missing)")} is not the policy chain ${policy.chainId}`);
}

function ceilings(policy: SignerPolicy) {
    return {
        perAction: parseAmount(policy.ceilings.perAction) ?? 0n,
        perPeriod: parseAmount(policy.ceilings.perPeriod) ?? 0n,
        perActionNative: parseAmount(policy.ceilings.perActionNative ?? "0") ?? 0n,
        perPeriodNative: parseAmount(policy.ceilings.perPeriodNative ?? "0") ?? 0n,
    };
}

/** Ceiling check shared by both request kinds. */
function checkCeilings(
    policy: SignerPolicy,
    risk: RiskDelta,
    spent: SpentWindow,
): GateDecision | null {
    const c = ceilings(policy);
    if (risk.token > c.perAction) {
        return refuse(`token risk ${risk.token} exceeds perAction ceiling ${c.perAction}`);
    }
    if (spent.token + risk.token > c.perPeriod) {
        return refuse(`token risk ${risk.token} + window ${spent.token} exceeds perPeriod ceiling ${c.perPeriod}`);
    }
    if (risk.native > c.perActionNative) {
        return refuse(`native risk ${risk.native} exceeds perActionNative ceiling ${c.perActionNative}`);
    }
    if (spent.native + risk.native > c.perPeriodNative) {
        return refuse(`native risk ${risk.native} + window ${spent.native} exceeds perPeriodNative ceiling ${c.perPeriodNative}`);
    }
    return null;
}

// ── Typed data ──────────────────────────────────────────────────────────────

export interface TypedDataRequest {
    domain: { chainId?: unknown; verifyingContract?: unknown };
    primaryType: string;
    message: Record<string, unknown>;
}

/** A typed-data request with the type table its message is hashed under. The
 *  gate decides without the table; the signature needs it. */
export interface TypedDataToSign extends TypedDataRequest {
    types: Record<string, { name: string; type: string }[]>;
}

/** Protocol structs whose signature moves no value by itself. */
const ZERO_RISK_PRIMARY_TYPES = new Set([
    "AttestSeller",
    "AttestBuyer",
]);


/**
 * Decide a `signTypedData` request. Domain binding first (chainId + a
 * verifyingContract on the policy's allowlist — FigaroCore or the batch
 * verifier), then risk: a Commitment binds the wallet's own bond side; a
 * ResolveProcess carries no new risk (its payments come from bonds counted
 * at commit) and its decision names the process and the cumulative value it
 * accepts; a type the policy leaves out or the gate does not read is refused.
 */
export function evaluateTypedData(
    policy: SignerPolicy,
    wallet: Address,
    req: TypedDataRequest,
    spent: SpentWindow,
): GateDecision {
    const offChain = chainRefusal(policy, req.domain.chainId, "domain");
    if (offChain !== null) return offChain;
    const vc = lowerText(req.domain.verifyingContract);
    // A verifier the deployment replaced still holds the processes committed
    // through it. The wallet signs under its domain for those alone.
    const replaced = policy.retiredBatchVerifiers?.includes(vc as Address) ?? false;
    if (!replaced && !policy.verifyingContracts.includes(vc as Address)) {
        return refuse(`verifyingContract ${vc || "(missing)"} is not on the domain allowlist`);
    }
    if (policyForbidsPrimaryType(policy, req.primaryType)) return refuse(`primaryType ${req.primaryType} is not one the policy allows (${policy.primaryTypes?.join(", ") || "none"})`);
    let risk: RiskDelta = ZERO_RISK;
    if (req.primaryType === "Commitment") {
        const buyer = lowerText(req.message.buyer);
        const seller = lowerText(req.message.seller);
        const payment = readQuantity(req.message.payment);
        const cumulative = readQuantity(req.message.runningTotal);
        const token = lowerText(req.message.token);
        if (payment === null || cumulative === null) {
            return refuse("Commitment payment/runningTotal are not quantities");
        }
        // A root is signed with processId 0 and begins a process. Anything
        // that is not a named, non-zero process id is refused with it.
        const processId = lowerText(req.message.processId);
        if (replaced && (!isBytes32Hex(processId) || processId === ZERO_PROCESS_ID)) {
            return refuse(`Commitment under ${vc} begins a process, and ${vc} is a batch verifier the deployment replaced: no process begins there`);
        }
        if (token !== policy.token) {
            return refuse(`Commitment token ${token || "(missing)"} is not the policy token`);
        }
        const me = wallet.toLowerCase();
        const bonds = calculateBonds(cumulative, payment);
        // The Core admits buyer == seller and pulls both bonds from the one
        // wallet.
        const mine = (buyer === me ? bonds.buyerBond : 0n) + (seller === me ? bonds.sellerBond : 0n);
        if (buyer !== me && seller !== me) {
            return refuse("wallet is neither buyer nor seller of the Commitment");
        }
        risk = { token: mine, native: 0n };
    } else if (req.primaryType === "ResolveProcess") {
        const processId = lowerText(req.message.processId);
        const cumulative = readQuantity(req.message.runningTotal);
        if (!isBytes32Hex(processId)) {
            return refuse("ResolveProcess processId is not a bytes32");
        }
        if (cumulative === null) {
            return refuse("ResolveProcess runningTotal is not a quantity");
        }
        return {
            allow: true,
            risk,
            reason: `ok: ResolveProcess of ${processId} accepting cumulative value ${cumulative} under ${vc}`,
        };
    } else if (!ZERO_RISK_PRIMARY_TYPES.has(req.primaryType)) {
        return refuse(`unknown primaryType ${req.primaryType} — never signed blind`);
    }

    return checkCeilings(policy, risk, spent)
        ?? { allow: true, risk, reason: `ok: ${req.primaryType} under ${vc}` };
}

// ── Transactions ────────────────────────────────────────────────────────────

/** A transaction as the wallet client hands it to the signer. Every field
 *  present is read: the ones below are evaluated, and any other refuses the
 *  request. */
export interface TransactionRequest {
    to?: unknown;
    data?: unknown;
    value?: unknown;
    gas?: unknown;
    maxFeePerGas?: unknown;
    maxPriorityFeePerGas?: unknown;
    gasPrice?: unknown;
    chainId?: unknown;
    [field: string]: unknown;
}

/** The fields `evaluateTransaction` accounts for. `maxPriorityFeePerGas` is
 *  bounded by `maxFeePerGas`; an access list spends gas inside `gas`; `nonce`
 *  and `from` move no value. Blob fees and authorization lists are outside
 *  this set, and so refused. */
const EVALUATED_TX_FIELDS = new Set([
    "to", "data", "value", "gas", "maxFeePerGas", "maxPriorityFeePerGas",
    "gasPrice", "chainId", "nonce", "type", "accessList", "from",
]);
const EVALUATED_TX_TYPES = new Set(["legacy", "eip2930", "eip1559"]);

/**
 * Hold an order fee's bundle, the calldata of Multicall3's `aggregate3Value`
 * (`docs/DESIGN_DECISIONS.md` § 62), to what the gate signs: ETH transfers,
 * then one call that commits an order. The bundle is split by the SDK's one
 * parse (`orderFeeBundleIn`), and every rule here is the gate's. Multicall3 calls for whoever asks, so every call is read and none
 * may fail. The last call is a committing call the policy allowlists on its
 * own target, with no value. Each call before it is a transfer: a value and
 * no calldata. There are at most three, the fee's shares, the transaction's
 * value is their sum, and that sum is at most the fee of an order at the
 * transaction's fee cap, which the base fee never exceeds. So a wallet whose
 * agent was steered loses at most one order's fee for each commit it lands,
 * inside the native ceilings. Returns the reason to refuse, or null.
 */
function evaluateOrderFeeBundle(policy: SignerPolicy, data: Hex, value: bigint, feeCap: bigint): string | null {
    const bundle = orderFeeBundleIn(data);
    if (bundle === null) return "Multicall3 calldata does not decode as aggregate3Value — never signed blind";
    const { transfers, committing } = bundle;
    if (committing === null) return "the Multicall3 bundle is empty";
    if ([...transfers, committing].some((c) => c.allowFailure)) return "a call of the Multicall3 bundle may fail — the fee and the commit land together or not at all";

    const target = committing.target.toLowerCase() as Address;
    const selector = committing.callData.toLowerCase().slice(0, 10) as Hex;
    if (committing.callData.length < 10 || !committingSelectors().includes(selector) || !policy.contracts[target]?.includes(selector)) {
        return `the Multicall3 bundle's last call (${selector} on ${target}) is not an allowlisted call that commits an order`;
    }
    if (committing.value !== 0n) return "the Multicall3 bundle's committing call carries value";

    if (transfers.length > 3) return `the Multicall3 bundle carries ${transfers.length} transfers — an order fee has at most three shares`;
    let sum = 0n;
    for (const t of transfers) {
        if (!isEthTransfer(t)) return `the Multicall3 bundle calls ${t.target.toLowerCase()} before the commit — only ETH transfers go there`;
        if (t.value === 0n) return "the Multicall3 bundle carries a transfer of nothing";
        sum += t.value;
    }
    if (sum !== value) return `the transaction's value ${value} is not the sum of the bundle's transfers ${sum}`;
    const rootFee = orderFee(true, feeCap);
    const laterFee = orderFee(false, feeCap);
    const most = rootFee > laterFee ? rootFee : laterFee;
    if (sum > most) return `the Multicall3 bundle transfers ${sum}, above an order's fee at the transaction's fee cap (${most})`;
    return null;
}

/**
 * Decide a `signTransaction` request: target + selector must be allowlisted;
 * an `approve` on the denomination counts its amount (and its spender
 * must itself be an allowlisted contract); the payable `value` and the
 * worst-case fee (`gas` × the fee cap) count together against the native
 * ceiling. The transaction must name the policy's chain. Contract creation
 * (`to` absent), a fee that cannot be bounded, and a field the gate does not
 * evaluate are refused.
 */
export function evaluateTransaction(
    policy: SignerPolicy,
    req: TransactionRequest,
    spent: SpentWindow,
): GateDecision {
    // Absent is `undefined` only: the serializer reads a `null` field as
    // present (a `null` authorization list makes an EIP-7702 transaction).
    for (const [field, v] of Object.entries(req)) {
        if (v === undefined) continue;
        if (!EVALUATED_TX_FIELDS.has(field)) {
            return refuse(`transaction field ${field} is not one the gate evaluates — never signed blind`);
        }
    }
    if (req.type !== undefined && (typeof req.type !== "string" || !EVALUATED_TX_TYPES.has(req.type))) {
        return refuse(`transaction type ${String(req.type)} is not one the gate evaluates — never signed blind`);
    }
    // Every quantity present is one the gate can read. The serializer reads
    // more spellings than `readQuantity` does (" 1e15", "0X…", ["…"], true): a
    // quantity the gate cannot read is one it would not count, so it refuses.
    for (const field of QUANTITY_TX_FIELDS) {
        if (req[field] !== undefined && readQuantity(req[field]) === null) {
            return refuse(`transaction ${field} is not a quantity`);
        }
    }
    const offChain = chainRefusal(policy, req.chainId, "transaction");
    if (offChain !== null) return offChain;

    const to = lowerText(req.to);
    if (!to) return refuse("transaction has no target — contract creation is refused");
    const selectors = policy.contracts[to as Address];
    if (!selectors) return refuse(`target ${to} is not an allowlisted contract`);

    const data = typeof req.data === "string" ? req.data.toLowerCase() : "0x";
    if (data.length < 10) return refuse("calldata carries no selector");
    const selector = data.slice(0, 10) as Hex;
    if (!selectors.includes(selector)) {
        return refuse(`selector ${selector} is not allowlisted on ${to}`);
    }

    const value = readQuantity(req.value ?? 0n);
    if (value === null) return refuse("transaction value is not a quantity");

    // The fee is ETH leaving the wallet, to whoever builds the block. The
    // most it can be is the gas limit at the fee cap.
    const gas = readQuantity(req.gas);
    const caps = [readQuantity(req.maxFeePerGas), readQuantity(req.gasPrice)].filter((c): c is bigint => c !== null);
    if (gas === null || caps.length === 0) {
        return refuse("transaction carries no gas limit or no fee cap — its fee cannot be bounded");
    }
    const feeCap = caps.reduce((a, b) => (a > b ? a : b));
    const fee = gas * feeCap;

    // Multicall3 calls for whoever asks: whatever a policy grants on it, the
    // gate signs the one call it reads.
    if (to === MULTICALL3_TARGET) {
        if (selector !== AGGREGATE3_VALUE_SELECTOR) return refuse(`selector ${selector} on Multicall3 is not one the gate reads — only aggregate3Value (${AGGREGATE3_VALUE_SELECTOR})`);
        const refusal = evaluateOrderFeeBundle(policy, data as Hex, value, feeCap);
        if (refusal !== null) return refuse(refusal);
    }

    let tokenRisk = 0n;
    if (to === policy.token && selector === APPROVE_SELECTOR) {
        if (data.length < 10 + 128) return refuse("approve calldata is truncated");
        const spender = (`0x${data.slice(10 + 24, 10 + 64)}`) as Address;
        const amount = BigInt(`0x${data.slice(10 + 64, 10 + 128)}`);
        // A further order of a process a replaced verifier holds bonds
        // there, so its bond is approved to that verifier.
        if (!policy.contracts[spender] && !(policy.retiredBatchVerifiers?.includes(spender.toLowerCase() as Address) ?? false)) {
            return refuse(`approve spender ${spender} is not an allowlisted contract`);
        }
        tokenRisk = amount;
    }

    const risk: RiskDelta = { token: tokenRisk, native: value + fee };
    return checkCeilings(policy, risk, spent)
        ?? { allow: true, risk, reason: `ok: ${selector} on ${to}` };
}

// ── Simulation veto ─────────────────────────────────────────────────────────

export interface SimulationOutcome {
    /** The `eth_call` outcome — a revert refuses the signature. */
    reverted: boolean;
    revertReason?: string;
    /** Signed denomination delta for the wallet when the RPC could trace
     *  it (negative = outflow); undefined when tracing is unsupported. */
    tokenDelta?: bigint;
    /** Why the asset trace failed on a node that serves it: the trace ran
     *  and yielded no delta the gate can read. It refuses the signature. */
    traceError?: string;
}

/**
 * The simulation veto: the gate disposes AFTER the chain has spoken. A
 * revert refuses outright; a traced outflow beyond the per-action ceiling
 * refuses even when the calldata accounting passed (defense in depth — the
 * ceiling holds whichever side sees the larger number). A trace that ran and
 * failed refuses too: the gate signs without a traced delta only when the
 * node does not serve the trace at all.
 */
export function evaluateSimulation(
    policy: SignerPolicy,
    sim: SimulationOutcome,
): GateDecision {
    if (sim.reverted) {
        return refuse(`simulation reverted${sim.revertReason ? `: ${sim.revertReason}` : ""}`);
    }
    if (sim.traceError !== undefined) {
        return refuse(`asset trace failed: ${sim.traceError}`);
    }
    if (sim.tokenDelta !== undefined && sim.tokenDelta < 0n) {
        const outflow = -sim.tokenDelta;
        const { perAction } = ceilings(policy);
        if (outflow > perAction) {
            return refuse(`simulated token outflow ${outflow} exceeds perAction ceiling ${perAction}`);
        }
    }
    return { allow: true, risk: ZERO_RISK, reason: "simulation clean" };
}
