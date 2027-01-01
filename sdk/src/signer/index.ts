/**
 * @figaro-protocol/sdk/signer — the sandboxed signer runtime's protocol-shaped half.
 *
 * The policy signer (daemon + out-of-model gate + keystore or Ledger custody) and the
 * socket-backed account the agent layer consumes. Design and requirements:
 * ecosystem-agents/README.md (the security limit);
 * ecosystem-agents/figaro-operator.md § "Security requirements" (F1–F6).
 * The host-shaped half — the sandbox wrapper with the egress allowlist —
 * lives beside the agent prompts, not in this package.
 */

export {
    validatePolicy, parseAmount, APPROVE_SELECTOR, GATED_PRIMARY_TYPES,
    type GatedPrimaryType, type SignerPolicy, type SignerCeilings, type PolicyResult,
} from "./policy.js";
export {
    OPERATED_CALLS, SIGNING_DOMAINS, operatedSelectors, selectorNames,
    policyCallsFromRecord, checkPolicyCalls,
    type OperatedRecordKey, type PolicyCalls, type PolicyCallMismatch, type PolicyCallsCheck,
} from "./operatedCalls.js";
export {
    evaluateTypedData, evaluateTransaction, evaluateSimulation,
    type GateDecision, type RiskDelta, type SpentWindow,
    type TypedDataRequest, type TypedDataToSign, type TransactionRequest, type SimulationOutcome,
} from "./gate.js";
export { decryptKeystore, type KeystoreV3 } from "./keystore.js";
export { keyCustody, type SignerCustody } from "./custody.js";
export {
    ledgerCustody, encodeBip32Path, DEFAULT_LEDGER_PATH,
    type LedgerTransport, type LedgerCustodyOptions,
} from "./ledger.js";
export { SpendJournal } from "./window.js";
export { resolveSignerPaths, assertPrivateDir, assertOneDir, SIGNER_DIRNAME, type SignerPaths } from "./paths.js";
export { appendAudit, type AuditEntry } from "./audit.js";
export {
    createSignerDaemon, reviveTypedMessage,
    type SignerDaemon, type SignerDaemonOptions,
} from "./daemon.js";
export {
    socketSignerAccount, signerHealth,
    type SocketSignerConfig,
} from "./account.js";
export { parseRequest, wireStringify, type WireRequest, type WireResponse, type SignerOp } from "./wire.js";
