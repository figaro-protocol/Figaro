use crate::api::without_urls;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use alloy::network::EthereumWallet;
/// On-chain submitter — sends `settleBatch` transactions to the
/// FigaroBatchVerifier contract via alloy.
use alloy::primitives::{Address, Bytes, B256};
use alloy::providers::{Provider, ProviderBuilder};
use alloy::signers::local::PrivateKeySigner;
use alloy::sol;
use tracing::info;

use alloy::primitives::U256;
use figaro_kernel::types::{BatchEvents, Commitment, KernelOp, NetPosition, UsageClaim};

use crate::mempool::PendingOp;
use crate::prover::ProveResult;

/// A resolve failure, classified. DETERMINISTIC means the chain evaluated the
/// transaction and rejected it — a revert reproduces on every retry, so
/// re-proving the identical batch burns minutes per attempt for the same
/// refusal (the ProofInvalid loop: three ~7-minute proofs before
/// DeadlineExpired poison-dropped the ops). Deterministic failures are
/// dead-lettered by the caller; transient transport trouble is re-queued.
#[derive(Debug)]
pub struct SettleError {
    pub message: String,
    pub deterministic: bool,
}

impl std::fmt::Display for SettleError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

/// Whether a send-path error message is the chain speaking (a revert from
/// eth_estimateGas / eth_call) rather than transport trouble. String-keyed by
/// necessity — the JSON-RPC error arrives flattened through alloy's error
/// chain — on the one phrase every major client emits for an evaluated
/// rejection.
pub fn is_deterministic_send_error(message: &str) -> bool {
    message.contains("execution reverted")
}

/// How long one address's revocation refusals are counted together. One
/// revocation is indistinguishable from a wallet managing its approvals;
/// repetition within the window is the adversarial signal.
pub const REVOCATION_SIGNAL_WINDOW: Duration = Duration::from_secs(3600);

/// Counts, per address, the batch refusals its revoked approval caused.
/// Operational memory for the log signal only — exclusion itself needs no
/// state, because funding is re-read from the chain at every batch
/// formation, so a revoker is out of the next batch whether or not this
/// log survives a restart.
pub struct RevocationLog {
    window: Duration,
    hits: Mutex<HashMap<Address, Vec<Instant>>>,
}

impl RevocationLog {
    pub fn new(window: Duration) -> Self {
        Self {
            window,
            hits: Mutex::new(HashMap::new()),
        }
    }

    /// Record one refusal caused by `who`; returns how many refusals its
    /// address has caused within the window, this one included.
    pub fn record(&self, who: Address) -> usize {
        self.record_at(who, Instant::now())
    }

    pub fn record_at(&self, who: Address, at: Instant) -> usize {
        let mut hits = self.hits.lock().expect("revocation log poisoned");
        let v = hits.entry(who).or_default();
        v.retain(|t| at.saturating_duration_since(*t) < self.window);
        v.push(at);
        v.len()
    }
}

/// The EIP-712 verifying contract this relay admits and proves under. The
/// batch path's domain is the batch verifier's: the verifier recovers every
/// signature against its own address, so a relay that admitted under another
/// contract (`FigaroCore`, say) would admit signatures the verifier refuses
/// and refuse the ones it accepts. With a verifier configured,
/// `FIGARO_CORE_ADDRESS` must name it; the prove-only dry run (no verifier)
/// proves under whatever is set.
pub fn verifying_contract_for(
    verifier: Address,
    verifying_contract: Address,
) -> Result<Address, String> {
    if verifier == Address::ZERO || verifying_contract == verifier {
        return Ok(verifying_contract);
    }
    Err(format!(
        "FIGARO_CORE_ADDRESS ({verifying_contract:#x}) is not BATCH_VERIFIER_ADDRESS ({verifier:#x}): the batch path's EIP-712 verifying contract is the batch verifier"
    ))
}

/// The resolution transaction signer's key, from the environment and never
/// defaulted: a relay that fell back to anvil's well-known default key would sign
/// `settleBatch` from an account anyone can drain, on any chain it was
/// pointed at. Unset and blank are the same refusal, so the process exits
/// at startup with the variable's name instead of running on a key it did
/// not choose.
pub fn signing_key_from_env(value: Option<String>) -> Result<String, String> {
    match value {
        Some(key) if !key.trim().is_empty() => Ok(key.trim().to_string()),
        _ => Err(
            "SEQUENCER_PRIVATE_KEY is unset: the relay signs settleBatch \
             transactions with it and has no default key"
                .to_string(),
        ),
    }
}

// ── Funding: a commit's bonds must pull, or the batch reverts ─────
//
// `settleBatch` pulls every position's deposit in one transaction; one
// buyer or seller whose balance or allowance no longer covers its bond
// reverts the whole batch — at a cost to them of nothing, repeatable. The
// relay therefore reads the two bonds' funding (balance and allowance to
// the verifier) when a commit arrives and again at batch formation, right
// before proving, against the latest block. The residual window is the
// proving time itself; a revert inside it is deterministic and dead-letters
// the batch once (see `is_deterministic_send_error`).

sol! {
    #[sol(rpc)]
    interface IERC20Funding {
        function balanceOf(address who) external view returns (uint256);
        function allowance(address owner, address spender) external view returns (uint256);
    }
}

/// Where the funding reads go: the chain, and the spender the bonds are
/// approved to (the batch verifier).
#[derive(Clone, Debug)]
pub struct FundingGate {
    pub rpc_url: String,
    pub verifier: Address,
    /// The chain id the RPC answered at startup (`read_chain_id`), the one the verifier's domain is built on.
    pub chain_id: u64,
}

/// The relay's RPC URL, parsed: the one parse of `RPC_URL` and its one
/// error text.
pub fn rpc_endpoint(rpc_url: &str) -> Result<alloy::transports::http::reqwest::Url, String> {
    rpc_url.parse().map_err(|e| format!("invalid RPC_URL: {e}"))
}

/// A read-only provider of the relay's RPC (`rpc_endpoint`).
pub fn read_provider(rpc_url: &str) -> Result<impl Provider + Clone, String> {
    Ok(ProviderBuilder::new().connect_http(rpc_endpoint(rpc_url)?))
}

/// The latest block's header: the batch's clock and the block's gas limit
/// are read from it.
async fn latest_header(rpc_url: &str) -> Result<alloy::rpc::types::Header, String> {
    let block = read_provider(rpc_url)?
        .get_block_by_number(alloy::eips::BlockNumberOrTag::Latest)
        .await
        .map_err(|e| format!("latest block read failed: {}", without_urls(&e.to_string())))?
        .ok_or_else(|| "the node returned no latest block".to_string())?;
    Ok(block.header)
}

/// The chain id, read from the RPC: the one source the relay takes it from, read once at startup.
pub async fn read_chain_id(rpc_url: &str) -> Result<u64, String> {
    read_provider(rpc_url)?
        .get_chain_id()
        .await
        .map_err(|e| format!("chain id read failed: {}", without_urls(&e.to_string())))
}

/// A bond is funded when the wallet holds it AND has approved it to the
/// verifier — both, or the pull reverts.
pub fn commit_funded(balance: U256, allowance: U256, need: U256) -> bool {
    balance >= need && allowance >= need
}

/// Whether a funding drop is the conservative no-read kind rather than a
/// verified shortfall. Bound to the "funding unverifiable" reason
/// [`allocate_funding`] writes — the revert arm must not log a wallet whose
/// balance merely could not be read as a revoker.
pub fn is_unverifiable_drop(reason: &str) -> bool {
    reason.starts_with("funding unverifiable")
}

/// The two bonds a commit pulls: the buyer's 2 × payment, the seller's
/// 2 × the running total at its order — the proof program's own arithmetic
/// (`figaro_kernel::kernel::commit_bonds`). `None` when a bond passes U256:
/// the proof program refuses that commit (`Overflow`), so no balance covers it and the
/// relay's funding check reads it as not fundable.
pub fn bonds_of(c: &Commitment) -> Option<(U256, U256)> {
    figaro_kernel::kernel::commit_bonds(c).ok()
}

/// Why a commit whose bond passes U256 is not fundable.
const BOND_OVERFLOW: &str =
    "unfundable commitment: a bond passes 2^256, and the Core refuses the commit (Overflow)";

/// Read both parties' funding for one commit. The outer `Err` is a read
/// failure (the chain could not be asked); the inner `Err` is a verdict:
/// the named party does not fund its bond.
pub async fn check_commit_funding(
    gate: &FundingGate,
    c: &Commitment,
) -> Result<Result<(), String>, String> {
    let provider = read_provider(&gate.rpc_url)?;
    let token = IERC20Funding::new(c.token, &provider);
    let Some((buyer_need, seller_need)) = bonds_of(c) else {
        return Ok(Err(BOND_OVERFLOW.to_string()));
    };
    for (label, who, need) in [
        ("buyer", c.buyer, buyer_need),
        ("seller", c.seller, seller_need),
    ] {
        let balance = token.balanceOf(who).call().await.map_err(|e| {
            format!(
                "balanceOf({who}) read failed: {}",
                without_urls(&e.to_string())
            )
        })?;
        let allowance = token
            .allowance(who, gate.verifier)
            .call()
            .await
            .map_err(|e| {
                format!(
                    "allowance({who}) read failed: {}",
                    without_urls(&e.to_string())
                )
            })?;
        if !commit_funded(balance, allowance, need) {
            return Ok(Err(format!(
                "{label} {who} holds {balance} and allows {allowance} to the verifier; the bond needs {need}"
            )));
        }
    }
    Ok(Ok(()))
}

/// What one wallet holds and allows the verifier, in one token.
pub type Funds = (U256, U256);

/// Allocate each wallet's funds across the batch's commits, in order. A
/// batch pulls each party's bonds from ONE balance and ONE allowance, so a
/// commit funds only if the wallet still covers it after every commit kept
/// before it; one that does not is dropped with the reason and the party
/// that fails it, and the commits after it are judged on what is left. A
/// wallet missing from `funds` (its read failed) drops its commits
/// conservatively. Every other op passes.
pub fn allocate_funding(
    pending: Vec<PendingOp>,
    funds: &HashMap<(Address, Address), Funds>,
) -> (Vec<PendingOp>, Vec<(PendingOp, String, Address)>) {
    let mut committed: HashMap<(Address, Address), U256> = HashMap::new();
    let mut valid = Vec::with_capacity(pending.len());
    let mut dropped = Vec::new();
    for op in pending {
        let KernelOp::Commit { commitment: c, .. } = &op.op else {
            valid.push(op);
            continue;
        };
        let Some((buyer_need, seller_need)) = bonds_of(c) else {
            // The party whose own bond overflows: the buyer's is 2 × payment.
            let party = if c.payment.checked_mul(U256::from(2u64)).is_none() {
                c.buyer
            } else {
                c.seller
            };
            dropped.push((op, BOND_OVERFLOW.to_string(), party));
            continue;
        };
        // The two bonds of one commit draw on the same wallet when the buyer
        // is the seller. Every sum here is checked: U256 addition wraps, and
        // a wrapped sum would read as funded a draw no wallet can cover —
        // figaro-kernel then refuses the batch on its own checked sum.
        let mut need: Vec<(&'static str, Address, U256)> = vec![("buyer", c.buyer, buyer_need)];
        let mut verdict = Ok(());
        let mut totals: Vec<(Address, U256)> = Vec::with_capacity(2);
        if c.seller == c.buyer {
            match buyer_need.checked_add(seller_need) {
                Some(both) => need[0].2 = both,
                None => {
                    verdict = Err((format!(
                        "unfunded commitment: buyer and seller {} are one wallet, and its two bonds together pass 2^256", c.buyer
                    ), c.buyer));
                }
            }
        } else {
            need.push(("seller", c.seller, seller_need));
        }
        if verdict.is_ok() {
            for (label, who, bond) in &need {
                let Some(&(balance, allowance)) = funds.get(&(c.token, *who)) else {
                    verdict = Err((format!("funding unverifiable, dropped conservatively: {label} {who}'s balance and allowance could not be read"), *who));
                    break;
                };
                let before = committed.get(&(c.token, *who)).copied().unwrap_or_default();
                let Some(after) = before.checked_add(*bond) else {
                    verdict = Err((format!(
                        "unfunded commitment: {label} {who}'s bonds in this batch pass 2^256: this batch already draws {before} and the bond needs {bond}"
                    ), *who));
                    break;
                };
                if !commit_funded(balance, allowance, after) {
                    verdict = Err((format!(
                        "unfunded commitment: {label} {who} holds {balance} and allows {allowance} to the verifier; this batch already draws {before} and the bond needs {bond}"
                    ), *who));
                    break;
                }
                totals.push((*who, after));
            }
        }
        match verdict {
            Ok(()) => {
                for (who, after) in totals {
                    committed.insert((c.token, who), after);
                }
                valid.push(op);
            }
            Err((reason, who)) => dropped.push((op, reason, who)),
        }
    }
    (valid, dropped)
}

/// Batch-formation funding filter over the ops that passed the mirror's
/// trial-apply: each wallet's balance and allowance are read once, at the
/// latest block, and allocated across the batch's commits
/// ([`allocate_funding`]). A dropped commit is re-submittable once funded; a
/// read failure is returned as unverifiable ([`is_unverifiable_drop`]),
/// which formation defers — never proved against unverified funding. `None` (no verifier configured — a prove-only dry run) passes
/// everything through untouched.
pub async fn filter_funded_commits(
    gate: Option<&FundingGate>,
    pending: Vec<PendingOp>,
) -> (Vec<PendingOp>, Vec<(PendingOp, String, Address)>) {
    let Some(gate) = gate else {
        return (pending, Vec::new());
    };
    let mut wallets: Vec<(Address, Address)> = Vec::new();
    for op in &pending {
        if let KernelOp::Commit { commitment: c, .. } = &op.op {
            for who in [c.buyer, c.seller] {
                if !wallets.contains(&(c.token, who)) {
                    wallets.push((c.token, who));
                }
            }
        }
    }
    let mut funds = HashMap::new();
    if let Ok(provider) = read_provider(&gate.rpc_url) {
        for (bond_token, who) in wallets {
            let token = IERC20Funding::new(bond_token, &provider);
            let read = async {
                let balance = token.balanceOf(who).call().await.ok()?;
                let allowance = token.allowance(who, gate.verifier).call().await.ok()?;
                Some((balance, allowance))
            };
            if let Some(f) = read.await {
                funds.insert((bond_token, who), f);
            }
        }
    }
    allocate_funding(pending, &funds)
}

// ── Wallet-code operations: the party's code must validate ─────────
//
// A resolve or an attestation in the wallet-code form carries bytes the
// party's own account code validates (ERC-1271). The guest cannot run that
// code; the verifier asks it at resolution, and reverts the WHOLE batch on
// any answer but the magic value, for a resolve and for an attestation
// alike. The relay asks the same
// code the same question against the latest block — at the door and again at
// batch formation — as it reads a commit's funding: a liveness aid, never the
// gate, so a resolve or an attestation the code refuses never reverts a
// batch. The question is the
// verifier's: `isValidSignature(digest, bytes)` from the verifier's address,
// under the verifier's domain; for a resolve the digest `ResolveProcess` over
// the process and the listed payments, the buyer the listed orders'; for an
// attestation the `AttestSeller` / `AttestBuyer` digest over the target's ids
// derived from its commitment, the party the role names. The call runs under
// `gas::WALLET_CODE_EXECUTION_GAS`, the gas this relay plans for the wallet's
// own code. The residual window is the proving time: code whose answer
// changes inside it reverts the batch, a resolve's or an attestation's, as
// does code that burns the gas the verifier forwards; the deterministic-revert arm
// names and dead-letters those operations alone (`filter_wallet_code_ops`).

sol! {
    #[sol(rpc)]
    interface IERC1271WalletCode {
        function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4);
    }
}

/// ERC-1271's magic value.
const ERC1271_MAGIC_VALUE: [u8; 4] = [0x16, 0x26, 0xba, 0x7e];

/// What the verifier asks a wallet-code operation's party: the party, the
/// digest under the verifier's domain, and the bytes. For a resolve, the
/// buyer (the listed orders') and `ResolveProcess` over the process and the
/// listed payments; for an attestation, the role's party of the target and
/// `AttestSeller` / `AttestBuyer` over the target's ids, derived from its
/// commitment (`derive_commitment_ids`) as the verifier derives them. `None`
/// for every other op, and for a resolve listing no order (the guest refuses
/// it).
pub fn wallet_code_question(
    chain_id: u64,
    verifier: Address,
    op: &KernelOp,
) -> Option<(Address, B256, Bytes)> {
    use figaro_kernel::eip712::{domain_separator, resolve_struct_hash, typed_data_hash};
    let domain = domain_separator(chain_id, verifier);
    match op {
        KernelOp::ResolveByWalletCode {
            process_id,
            commitments,
            authorization,
            ..
        } => {
            let buyer = commitments.first()?.buyer;
            // The value the verifier derives: the listed payments' sum.
            let value = figaro_kernel::operation_stream::resolved_running_total(commitments)?;
            let digest = typed_data_hash(&domain, &resolve_struct_hash(process_id, &value));
            Some((buyer, digest, authorization.clone()))
        }
        KernelOp::AttestByWalletCode {
            role,
            target,
            clause_id,
            stage,
            content_ref,
            authorization,
            ..
        } => {
            let (order_hash, process_id) =
                figaro_kernel::kernel::derive_commitment_ids(&domain, target);
            let digest = figaro_kernel::kernel::attest_digest(
                &domain,
                *role,
                &process_id,
                &order_hash,
                clause_id,
                *stage,
                content_ref,
            );
            Some((role.party(target), digest, authorization.clone()))
        }
        _ => None,
    }
}

/// How a report names a wallet-code operation's party, and the two errors
/// the verifier reverts the batch with when the party's account has no code
/// and when its code refuses the operation.
fn wallet_code_terms(op: &KernelOp) -> (&'static str, &'static str, &'static str) {
    match op {
        KernelOp::AttestByWalletCode {
            role: figaro_kernel::types::AttesterRole::Seller,
            ..
        } => (
            "seller",
            "AttesterHasNoCode",
            "WalletCodeAttestationRefused",
        ),
        KernelOp::AttestByWalletCode { .. } => {
            ("buyer", "AttesterHasNoCode", "WalletCodeAttestationRefused")
        }
        _ => ("buyer", "BuyerHasNoCode", "WalletCodeAuthorizationRefused"),
    }
}

/// Ask a wallet-code operation's party code, as the verifier will: the
/// buyer's for a resolve, the role's party's for an attestation. The outer
/// `Err` is a read failure (the chain could not be asked); the inner `Err`
/// is a verdict: the account has no code, or its code does not answer with
/// the magic value under the gas this relay plans. Any other op passes.
pub async fn check_wallet_code(
    gate: &FundingGate,
    op: &KernelOp,
) -> Result<Result<(), String>, String> {
    if !matches!(
        op,
        KernelOp::ResolveByWalletCode { .. } | KernelOp::AttestByWalletCode { .. }
    ) {
        return Ok(Ok(()));
    }
    let (party, no_code, refused) = wallet_code_terms(op);
    let provider = read_provider(&gate.rpc_url)?;
    let Some((buyer, digest, authorization)) =
        wallet_code_question(gate.chain_id, gate.verifier, op)
    else {
        return Ok(Err(
            "a wallet-code resolve listing no order, or whose payments overflow".to_string(),
        ));
    };
    let code = provider.get_code_at(buyer).await.map_err(|e| {
        format!(
            "code read of {buyer} failed: {}",
            without_urls(&e.to_string())
        )
    })?;
    if code.is_empty() {
        return Ok(Err(format!(
            "{party} {buyer} has no account code to validate a wallet-code operation — the verifier would revert the batch ({no_code})"
        )));
    }
    let answer = IERC1271WalletCode::new(buyer, &provider)
        .isValidSignature(digest, authorization)
        .from(gate.verifier)
        .gas(crate::gas::WALLET_CODE_EXECUTION_GAS)
        .call()
        .await;
    match answer {
        Ok(magic) if magic.0 == ERC1271_MAGIC_VALUE => Ok(Ok(())),
        Ok(other) => Ok(Err(format!(
            "{party} {buyer}'s code answered {other} for digest {digest}, not the ERC-1271 magic value — the verifier would revert the batch ({refused})"
        ))),
        Err(e) if is_deterministic_send_error(&e.to_string()) => Ok(Err(format!(
            "{party} {buyer}'s code reverted for digest {digest} under {} gas — the verifier would revert the batch ({refused})",
            crate::gas::WALLET_CODE_EXECUTION_GAS
        ))),
        Err(e) => Err(format!("isValidSignature read of {buyer} failed: {}", without_urls(&e.to_string()))),
    }
}

/// Drop every wallet-code operation whose party's code does not validate it,
/// against the latest block, before proving: such a resolve or attestation
/// reverts the whole batch on chain. A read failure drops conservatively
/// (`WALLET_CODE_UNREAD`); a dropped operation is re-submittable. `None` (no
/// verifier configured — a prove-only dry run) passes everything through.
pub async fn filter_wallet_code_ops(
    gate: Option<&FundingGate>,
    pending: Vec<PendingOp>,
) -> (Vec<PendingOp>, Vec<(PendingOp, String)>) {
    let Some(gate) = gate else {
        return (pending, Vec::new());
    };
    let mut valid = Vec::with_capacity(pending.len());
    let mut dropped = Vec::new();
    for op in pending {
        match check_wallet_code(gate, &op.op).await {
            Ok(Ok(())) => valid.push(op),
            Ok(Err(refused)) => dropped.push((op, refused)),
            Err(read) => dropped.push((
                op,
                format!("{WALLET_CODE_UNREAD}, dropped conservatively: {read}"),
            )),
        }
    }
    (valid, dropped)
}

/// The prefix of a drop whose party's code could not be asked: a read
/// failure, never a verdict.
pub const WALLET_CODE_UNREAD: &str = "the party's code could not be asked";

/// The party a wallet-code operation names: a resolve's listed orders'
/// buyer, an attestation's role's party. `None` for every other op.
pub fn wallet_code_party(op: &KernelOp) -> Option<Address> {
    match op {
        KernelOp::ResolveByWalletCode { commitments, .. } => commitments.first().map(|c| c.buyer),
        KernelOp::AttestByWalletCode { role, target, .. } => Some(role.party(target)),
        _ => None,
    }
}

/// What the deterministic-revert arm does with a batch the chain refused, from
/// what its re-reads named: the operations it dead-letters, each with its
/// reason and, for an address the adversarial signal counts, that address;
/// the operations it re-queues; and, when no one was named and no operation
/// is a wallet-code one, the operations it isolates by splitting
/// (`Mempool::isolate`), within the split budget none dead-lettered for a
/// revert it may not have caused. What it re-queues or isolates keeps the
/// batch's order.
#[derive(Debug, Default)]
pub struct RevertVerdict {
    pub dead: Vec<(PendingOp, String, Option<Address>)>,
    pub requeue: Vec<PendingOp>,
    pub isolate: Vec<PendingOp>,
}

impl RevertVerdict {
    /// Whether the re-reads or the re-ask named anyone: a revoker, a party
    /// whose code refused, or a wallet-code operation's party. Nobody named
    /// leaves the batch's operations, if any, to the isolation.
    pub fn named(&self) -> bool {
        !self.dead.is_empty() || !self.requeue.is_empty()
    }

    /// Why the refused batch's usage claims are dropped: the chain's refusal
    /// when nobody was named, a batch of claims alone included; else the
    /// named cause.
    pub fn claims_reason(&self, named_revoker: bool, refusal: &str) -> String {
        if !self.named() {
            return refusal.to_string();
        }
        if named_revoker {
            "the batch was refused for a revoked approval".to_string()
        } else {
            "the batch was refused by a party's wallet code".to_string()
        }
    }
}

/// Decide the refused batch's fate. `order` is the batch's keys in its
/// execution order, `still` what the re-reads did not name, `revoked` the operations of a verified revoker, `unverifiable` those
/// whose funding could not be read, `code_refused` the wallet-code
/// operations whose party's code refused at the re-ask.
///
/// A named party's operations are dead-lettered and the rest re-queued. When
/// nobody is named and the batch carries a wallet-code operation, those
/// operations are dead-lettered alone: a wallet's code can answer yes to every
/// eth_call and no in the transaction (branching on `tx.origin`, `gasleft()`,
/// a block field or its own balance) at no cost and with no state change,
/// which reverts a batch through a wallet-code resolve or a wallet-code
/// attestation alike. The re-ask names nobody, and
/// dead-lettering the whole batch would let the wallet sink every co-batched
/// party's operations again with fresh bytes. Its party is counted by the
/// adversarial signal. A batch with no wallet-code operation goes to the
/// isolation whole, the unread wallets' operations with it: nothing named
/// any of them.
pub fn classify_deterministic_revert(
    order: &[B256],
    still: Vec<PendingOp>,
    revoked: Vec<(PendingOp, String, Address)>,
    unverifiable: Vec<PendingOp>,
    code_refused: Vec<(PendingOp, String)>,
) -> RevertVerdict {
    let mut verdict = classify_unordered(still, revoked, unverifiable, code_refused);
    // An unread wallet's operations were split off the rest; put everything
    // back in the batch's order, so a half never holds an operation ahead of
    // one it was built on.
    let at = |p: &PendingOp| order.iter().position(|k| *k == p.key).unwrap_or(usize::MAX);
    verdict.requeue.sort_by_key(at);
    verdict.isolate.sort_by_key(at);
    verdict
}

fn classify_unordered(
    still: Vec<PendingOp>,
    revoked: Vec<(PendingOp, String, Address)>,
    unverifiable: Vec<PendingOp>,
    code_refused: Vec<(PendingOp, String)>,
) -> RevertVerdict {
    let mut verdict = RevertVerdict::default();
    if revoked.is_empty() && code_refused.is_empty() {
        if still.iter().any(|p| wallet_code_party(&p.op).is_some()) {
            let (by_code, rest): (Vec<_>, Vec<_>) = still
                .into_iter()
                .partition(|p| wallet_code_party(&p.op).is_some());
            for op in by_code {
                let party = wallet_code_party(&op.op);
                verdict.dead.push((
                    op,
                    "the batch was refused on chain and nobody was named; a wallet-code operation's party code may answer the relay's check otherwise than the transaction, or burn the gas the verifier forwards it — dead-lettered, re-submittable".to_string(),
                    party,
                ));
            }
            verdict.requeue = rest.into_iter().chain(unverifiable).collect();
            return verdict;
        }
        verdict.isolate = still.into_iter().chain(unverifiable).collect();
        return verdict;
    }
    for (op, why, who) in revoked {
        verdict.dead.push((
            op,
            format!("revoked after the funding check: {why}"),
            Some(who),
        ));
    }
    for (op, why) in code_refused {
        let party = wallet_code_party(&op.op);
        verdict.dead.push((
            op,
            format!("refused by the party's code after the check: {why}"),
            party,
        ));
    }
    verdict.requeue = still.into_iter().chain(unverifiable).collect();
    verdict
}

/// The latest block's timestamp — the batch's clock. The guest checks every
/// commitment deadline against it and the verifier refuses a timestamp
/// ahead of its own block, so it is the chain's, never the host's.
pub async fn read_chain_timestamp(rpc_url: &str) -> Result<u64, String> {
    Ok(latest_header(rpc_url).await?.timestamp)
}

// Generate Rust bindings for the FigaroBatchVerifier contract.
sol! {
    #[sol(rpc)]
    interface IFigaroBatchVerifier {
        struct NetPositionCall {
            address token;
            address user;
            uint256 deposit;
            uint256 payout;
        }

        struct AttestationDataCall {
            bytes32 orderHash;
            bytes32 processId;
            address attester;
            bytes32 clauseId;
            uint8 stage;
            bytes32 contentRef;
        }

        struct BatchEventDataCall {
            AttestationDataCall[] attestations;
        }

        struct BatchUseCall {
            bytes32 processDesignHash;
            bytes32 processId;
            address seller;
        }

        struct BatchUsageDataCall {
            uint8 period;
            bytes32 provenanceLeaf;
            BatchUseCall[] uses;
        }

        function settleBatch(
            bytes calldata proof,
            bytes calldata publicValues,
            NetPositionCall[] calldata positions,
            BatchEventDataCall calldata events,
            BatchUsageDataCall calldata usage,
            bytes calldata operations
        ) external;

        event BatchSettled(
            uint64 indexed batchId, bytes32 indexed prevStateRoot, bytes32 indexed newStateRoot, uint256 positionCount
        );

        event BatchOperations(
            uint64 indexed batchId, uint64 blockTimestamp, uint8 usagePeriod, bytes32 provenanceLeaf, bytes operations
        );

        function stateRoot() external view returns (bytes32);
        function programVKey() external view returns (bytes32);
    }
}

// The UsageCounter facts a batch's uses must agree with: the open period,
// the seasoning time, the kind it reads process designs under in the list of
// keys, each process's attribution and period, and whether a seller of a
// process is already counted. All are re-checked by the counter
// at resolution, so reading them here is an optimization (don't prove what
// the counter would not count), never a source of authority.
sol! {
    #[sol(rpc)]
    interface IUsageCounter {
        function currentPeriod() external view returns (uint8);
        function seasoning() external view returns (uint64);
        function processDesignKind() external view returns (bytes32);
        function processUse(bytes32 processId) external view returns (bytes32 processDesignHash, bool counted, uint8 period);
        function sellerCounted(bytes32 processId, address seller) external view returns (bool);
    }
}

// The process-design-side and seller-side gates the counter applies to each
// use at resolution, skipping a use that fails either: a live, seasoned
// registration of the process design in the list of keys, under the kind the
// counter reads, and a live, seasoned member stake of the seller. Reading them
// HERE is a pre-filter, never a source of authority. The registration is read
// through `standing`, the counter's own read, which carries no content address.
sol! {
    #[sol(rpc)]
    interface IKeyRegistry {
        function standing(bytes32 kind, bytes32 key)
            external
            view
            returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn);
    }
}

sol! {
    #[sol(rpc)]
    interface IMembersRegistry {
        function liveSince(address member) external view returns (uint64);
    }
}

/// Configuration for the on-chain submitter.
#[derive(Clone, Debug)]
pub struct SubmitterConfig {
    pub rpc_url: String,
    /// The chain id the RPC answered at startup (`read_chain_id`).
    pub chain_id: u64,
    pub verifier_address: Address,
    /// The RPGF counter. `Address::ZERO` disables usage accrual — the
    /// sequencer then resolves trade without crediting it, which is exactly
    /// what a deployment with no counter should do.
    pub usage_counter_address: Address,
    /// The two registries the usage-claim pre-filter reads, the ones the
    /// counter reads: the list of keys (a process design's registration and
    /// its time, under the counter's `processDesignKind`) and the members
    /// registry (a seller's stake and its time). With no counter configured the pre-filter passes every claim
    /// through; with one configured, a read against a registry left
    /// `Address::ZERO` fails and drops the claim (see `filter_usage_claims`).
    pub key_registry_address: Address,
    pub members_registry_address: Address,
    pub private_key: String,
}

/// What the counter says of the accrual period a batch must commit to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UsagePeriod {
    /// No counter is configured: there is no accrual.
    NoCounter,
    /// The counter refuses `currentPeriod()`: no period is open (before the
    /// first, or `AccrualClosed` after the last).
    Closed,
    /// The open period.
    Open(u8),
}

/// Read the accrual period a batch must commit to. The provenance leaf's key
/// is the guest's own constant (`kernel::PROVENANCE_LEAF_KEY`), never read.
///
/// No counter configured, and a counter that reverts `currentPeriod()`, are
/// answers: trade goes on, it simply stops being credited, and the batch
/// resolves with an empty accrual. A read the node never answered is `Err`,
/// and says nothing of the period. The revert is read as the pre-filter
/// reads it (`is_call_revert`).
pub async fn read_usage_context(
    rpc_url: &str,
    usage_counter: Address,
) -> Result<UsagePeriod, String> {
    if usage_counter == Address::ZERO {
        return Ok(UsagePeriod::NoCounter);
    }
    let provider = read_provider(rpc_url)?;
    let contract = IUsageCounter::new(usage_counter, &provider);
    match contract.currentPeriod().call().await {
        Ok(period) => Ok(UsagePeriod::Open(period)),
        Err(e) if is_call_revert(&e) => Ok(UsagePeriod::Closed),
        Err(e) => Err(format!(
            "counter period read failed: {}",
            without_urls(&e.to_string())
        )),
    }
}

/// Whether a failed `eth_call` is the node's answer that the call reverted,
/// as against one the node never answered: a refused connection, a timeout,
/// a reply that is no JSON-RPC answer, or an error that is not a revert. The
/// revert is read as the send path reads it (`is_deterministic_send_error`).
fn is_call_revert(e: &alloy::contract::Error) -> bool {
    match e {
        alloy::contract::Error::TransportError(t) => t
            .as_error_resp()
            .is_some_and(|resp| is_deterministic_send_error(&resp.message)),
        _ => false,
    }
}

/// Drop usage claims the `UsageCounter` would not count at resolution, BEFORE
/// they enter a proof.
///
/// The counter SKIPS a use (it never reverts on these) when no period is
/// open, when its process has no attribution and the use names none, when
/// the use names another process design than the one stored, when the
/// process design's registration is not live or not seasoned, when the
/// seller's member stake is not live or not seasoned, when the process was
/// counted in an earlier period, or when the seller of the process is already
/// counted, on either route. A skipped use still costs the batch its proof
/// cycles and its calldata, so filtering here keeps such claims out. One
/// exception: a first order's claim that attributes its process is kept
/// whatever its count's gates say, since the counter writes the attribution
/// before it reads them, and the attribution is what lets every later seller
/// of the process count.
///
/// Seasoning is read against `now`, the chain's latest block time: the batch
/// lands later, so a stake or a registration seasoned now is seasoned then.
/// The residual — a seller who unstakes AFTER this read but before
/// submission — is a use the counter skips; this only shrinks how often that
/// happens.
///
/// The pre-filter is an OPTIMIZATION, never authority: the counter re-checks all
/// of it on-chain. So when a read fails (RPC hiccup) the claim is
/// dropped conservatively — it can be re-submitted — rather than proven on
/// unverified state. The filter is keyed on the COUNTER address, not the
/// registries: with no counter there is no accrual (claims are dropped upstream
/// when `read_usage_context` answers `NoCounter`), so passing them through here is
/// harmless. When a counter IS configured the filter always runs — a misconfig
/// that left the registries at `Address::ZERO` while accrual is live must NOT
/// silently disable the filter; the per-claim reads against a zero registry
/// simply fail and drop the claim loudly, rather than the filter switching
/// itself off.
pub async fn filter_usage_claims(
    config: &SubmitterConfig,
    claims: Vec<UsageClaim>,
    now: u64,
) -> (Vec<UsageClaim>, Vec<(UsageClaim, String)>) {
    if config.usage_counter_address == Address::ZERO || claims.is_empty() {
        return (claims, Vec::new());
    }
    let provider = match read_provider(&config.rpc_url) {
        Ok(p) => p,
        Err(_) => return (claims, Vec::new()), // unparsable RPC — leave to the on-chain backstop
    };
    let counter = IUsageCounter::new(config.usage_counter_address, &provider);
    let designs = IKeyRegistry::new(config.key_registry_address, &provider);
    let members = IMembersRegistry::new(config.members_registry_address, &provider);
    let read_failed = |what: &str, e: &dyn std::fmt::Display| {
        format!("{what} read failed: {}", without_urls(&e.to_string()))
    };

    // The counter's period, seasoning and process design kind, once for the
    // batch. With no open period the counter counts nothing: `currentPeriod`
    // reverts. A read the node never answered says nothing of the period, and
    // its claims are dropped as for any failed read, under their own reason.
    let context = async {
        let open = counter.currentPeriod().call().await.map_err(|e| {
            let text = without_urls(&e.to_string());
            if is_call_revert(&e) {
                format!("no open period: {text}")
            } else {
                format!("counter period read failed (the node did not answer; the period may be open): {text}")
            }
        })?;
        let seasoning = counter
            .seasoning()
            .call()
            .await
            .map_err(|e| read_failed("counter seasoning", &e))?;
        let kind = counter
            .processDesignKind()
            .call()
            .await
            .map_err(|e| read_failed("counter process design kind", &e))?;
        Ok::<(u8, u64, B256), String>((open, seasoning, kind))
    }
    .await;
    let (open, seasoning, kind) = match context {
        Ok(c) => c,
        Err(why) => {
            return (
                Vec::new(),
                claims.into_iter().map(|c| (c, why.clone())).collect(),
            )
        }
    };
    let seasoned = |since: u64| since.saturating_add(seasoning) <= now;

    // The process id a claim's use carries, derived under the verifier's
    // domain as the guest derives it.
    let domain = figaro_kernel::eip712::domain_separator(config.chain_id, config.verifier_address);
    let ids: Vec<B256> = claims
        .iter()
        .map(|c| figaro_kernel::kernel::derive_commitment_ids(&domain, &c.order).1)
        .collect();

    // Each process's stored use, read once.
    let mut stored: HashMap<B256, Result<(B256, bool, u8), String>> = HashMap::new();
    for pid in &ids {
        if !stored.contains_key(pid) {
            let read = counter
                .processUse(*pid)
                .call()
                .await
                .map(|u| (u.processDesignHash, u.counted, u.period))
                .map_err(|e| read_failed("counter processUse", &e));
            stored.insert(*pid, read);
        }
    }
    // The processes a claim of this batch attributes: a first order's
    // claim naming a process design, for a process the counter has not
    // attributed. The guest puts its use before every other.
    let mut attributed_here: HashMap<B256, B256> = HashMap::new();
    for (claim, pid) in claims.iter().zip(&ids) {
        if let (Some(p), Some(Ok((B256::ZERO, _, _)))) = (&claim.provenance, stored.get(pid)) {
            if claim.order.process_id == B256::ZERO {
                attributed_here.entry(*pid).or_insert(p.process_design_hash);
            }
        }
    }

    let mut design_reads: HashMap<B256, Result<(Address, u64, bool), String>> = HashMap::new();
    let mut seller_reads: HashMap<Address, Result<u64, String>> = HashMap::new();
    let mut valid = Vec::with_capacity(claims.len());
    let mut dropped = Vec::new();

    for (claim, pid) in claims.into_iter().zip(ids) {
        let reason: Result<(), String> = async {
            let (stored_design, counted, counted_period) = stored
                .get(&pid)
                .cloned()
                .unwrap_or_else(|| Err("counter processUse not read".to_string()))?;

            // The process design the counter counts the use under, and
            // whether this claim writes the attribution.
            let (design, attributes) = match &claim.provenance {
                Some(p) if p.process_design_hash != B256::ZERO => {
                    if stored_design == B256::ZERO {
                        (p.process_design_hash, true)
                    } else if stored_design == p.process_design_hash {
                        (stored_design, false)
                    } else {
                        return Err(format!(
                            "the process is attributed to another process design ({stored_design})"
                        ));
                    }
                }
                _ => {
                    if stored_design != B256::ZERO {
                        (stored_design, false)
                    } else if let Some(d) = attributed_here.get(&pid) {
                        (*d, false)
                    } else {
                        return Err(
                            "the process is not attributed, and this batch does not attribute it"
                                .to_string(),
                        );
                    }
                }
            };

            let count: Result<(), String> = async {
                // The process design: registered, its stake live, seasoned.
                if let std::collections::hash_map::Entry::Vacant(slot) = design_reads.entry(design)
                {
                    let read = designs
                        .standing(kind, design)
                        .call()
                        .await
                        .map(|b| (b.registeredBy, b.registeredAt, b.depositWithdrawn))
                        .map_err(|e| read_failed("list of keys standing", &e));
                    slot.insert(read);
                }
                let (by, at, withdrawn) = design_reads[&design].clone()?;
                if by == Address::ZERO || at == 0 || withdrawn {
                    return Err("the process design is not live in the list of keys".to_string());
                }
                if !seasoned(at) {
                    return Err("the process design is not seasoned".to_string());
                }

                // The seller: a live member stake, standing for the seasoning time.
                let seller = claim.order.seller;
                if let std::collections::hash_map::Entry::Vacant(slot) = seller_reads.entry(seller)
                {
                    let read = members
                        .liveSince(seller)
                        .call()
                        .await
                        .map_err(|e| read_failed("member liveSince", &e));
                    slot.insert(read);
                }
                let since = seller_reads[&seller].clone()?;
                if since == 0 {
                    return Err("the seller holds no live member stake".to_string());
                }
                if !seasoned(since) {
                    return Err("the seller's member stake is not seasoned".to_string());
                }

                // The process belongs whole to the period of its first
                // counted seller.
                if counted && counted_period != open {
                    return Err(format!(
                        "the process was counted in an earlier period ({counted_period})"
                    ));
                }

                // Once ever per seller of a process.
                match counter.sellerCounted(pid, seller).call().await {
                    Ok(false) => Ok(()),
                    Ok(true) => {
                        Err("the counter has already counted this seller of the process"
                            .to_string())
                    }
                    Err(e) => Err(read_failed("counter sellerCounted", &e)),
                }
            }
            .await;
            match count {
                // The counter writes the attribution before it reads the
                // count's gates, so the claim that attributes is kept.
                Err(_) if attributes => Ok(()),
                other => other,
            }
        }
        .await;

        match reason {
            Ok(()) => valid.push(claim),
            Err(why) => dropped.push((claim, why)),
        }
    }
    (valid, dropped)
}

/// The gas this relay plans for a `settleBatch` call carrying these
/// positions, events, public values, a proof of `proof_len` bytes and this
/// operation stream (`gas::settle_gas_estimate`): what it publishes, its
/// stream's entries and its calldata. The tick cuts a batch by it, and
/// `submit_batch` holds the proved batch to it.
pub fn settle_plan(
    positions: &[NetPosition],
    events: &BatchEvents,
    public_values: &[u8],
    proof_len: usize,
    stream: &[u8],
) -> Result<u64, String> {
    let (operations, wallet_code_attestations, claims) =
        figaro_kernel::operation_stream::decode_operation_stream(stream)?;
    let mut items = crate::gas::SettleItems::of(positions, events).with_stream(
        stream.len(),
        &operations,
        claims.len(),
    );
    // The stream decodes a wallet-code attestation into a list of its own,
    // where `with_stream` counts it among the operations.
    items.stream_wallet_code_attestations += wallet_code_attestations.len();
    let calldata = settle_calldata(positions, events, public_values, proof_len, stream);
    Ok(crate::gas::settle_gas_estimate(&calldata, items))
}

/// The plan of a proved batch, with the proof's own bytes (`settle_plan`).
pub fn planned_settle_gas(result: &ProveResult) -> Result<u64, String> {
    settle_plan(
        &result.positions,
        &result.events,
        &result.public_values_bytes,
        result.proof_bytes.len(),
        &result.operations_bytes,
    )
}

/// Submit a proved batch to the on-chain FigaroBatchVerifier, its gas limit
/// the node's estimate with headroom, capped at the batch's own ceiling: its
/// plan (`planned_settle_gas`) with the margin `gas::settle_ceiling` states,
/// never past `budget`, the tick's. An estimate above that ceiling is
/// refused before anything is sent, as a deterministic refusal: a party's
/// wallet code or token is forwarded all the gas left and can burn it and
/// still succeed, and a limit set at that estimate would have the relay pay
/// past this batch's plan, or, above the most the node takes for one
/// transaction, be refused at the send with an error that is not a revert
/// and read as transient. The ceiling is derived here, from the batch sent,
/// so no caller can hold a batch to the tick's whole budget.
pub async fn submit_batch(
    config: &SubmitterConfig,
    result: &ProveResult,
    budget: u64,
) -> Result<alloy::primitives::B256, SettleError> {
    let transient = |message: String| SettleError {
        message,
        deterministic: false,
    };
    // The same bytes fail the same way: a plan that cannot be read is a
    // deterministic refusal, never re-proved as transient trouble.
    let planned = planned_settle_gas(result).map_err(|e| SettleError {
        message: format!("tx submission refused: the batch's plan could not be read: {e}"),
        deterministic: true,
    })?;
    let gas_ceiling = crate::gas::settle_ceiling(planned, result.positions.len(), budget);
    // Build provider with signer
    let signer: PrivateKeySigner = config
        .private_key
        .parse()
        .map_err(|e| transient(format!("invalid private key: {e}")))?;
    let from = signer.address();
    let wallet = EthereumWallet::from(signer);

    // alloy 1.x: the recommended fillers (nonce, gas, chain id) are the
    // builder's default; only the wallet is added.
    let provider = ProviderBuilder::new()
        .wallet(wallet)
        .connect_http(rpc_endpoint(&config.rpc_url).map_err(transient)?);

    let (positions, events_call, usage_call) = settle_call_args(&result.positions, &result.events);

    let contract = IFigaroBatchVerifier::new(config.verifier_address, &provider);

    let tx = contract.settleBatch(
        Bytes::from(result.proof_bytes.clone()),
        Bytes::from(result.public_values_bytes.clone()),
        positions,
        events_call,
        usage_call,
        Bytes::from(result.operations_bytes.clone()),
    );

    // A send-path revert is the chain's evaluated refusal (the node
    // simulates before accepting) — deterministic, never retried.
    let refused = |e: String| {
        let msg = format!("tx submission failed: {}", without_urls(&e));
        eprintln!("SUBMIT_ERROR: {msg}");
        SettleError {
            deterministic: is_deterministic_send_error(&msg),
            message: msg,
        }
    };
    let tx = tx.from(from);
    let estimate = tx
        .estimate_gas()
        .await
        .map_err(|e| refused(e.to_string()))?;
    if estimate > gas_ceiling {
        let msg = format!(
            "tx submission refused: the node's estimate of {estimate} gas exceeds the planned ceiling of {gas_ceiling} (the batch is planned at {planned} gas with {} positions, under a budget of {budget})",
            result.positions.len()
        );
        eprintln!("SUBMIT_ERROR: {msg}");
        return Err(SettleError {
            message: msg,
            deterministic: true,
        });
    }
    // A batch with uses is sent with at least its plan, so the counter's
    // call is never starved and the verifier never reverts the batch for it
    // (`gas::settle_send_gas_limit`).
    let tx = tx.gas(crate::gas::settle_send_gas_limit(
        estimate,
        planned,
        result.events.uses.len(),
        gas_ceiling,
    ));

    info!(verifier = ?config.verifier_address, %estimate, %planned, %gas_ceiling, "Submitting settleBatch transaction");

    let pending = match tx.send().await {
        Ok(p) => p,
        Err(e) => return Err(refused(e.to_string())),
    };

    let receipt = match pending.get_receipt().await {
        Ok(r) => r,
        Err(e) => {
            let msg = format!("tx confirmation failed: {}", without_urls(&e.to_string()));
            eprintln!("RECEIPT_ERROR: {msg}");
            return Err(transient(msg));
        }
    };

    let tx_hash = receipt.transaction_hash;
    // A mined-but-reverted resolve is DETERMINISTIC failure, not success:
    // advancing the mirror here would fork it from the chain permanently
    // (the chain's root did not move) and fail every later batch's
    // prev-root check.
    if !receipt.status() {
        let msg = format!("settleBatch mined but REVERTED: {tx_hash:?}");
        eprintln!("REVERT_ERROR: {msg}");
        return Err(SettleError {
            message: msg,
            deterministic: true,
        });
    }
    info!(?tx_hash, "settleBatch confirmed");

    Ok(tx_hash)
}

/// The mirror's positions and events as the verifier's call types: the
/// send and the gas estimate encode the same arguments.
pub fn settle_call_args(
    positions: &[NetPosition],
    events: &BatchEvents,
) -> (
    Vec<IFigaroBatchVerifier::NetPositionCall>,
    IFigaroBatchVerifier::BatchEventDataCall,
    IFigaroBatchVerifier::BatchUsageDataCall,
) {
    let positions = positions
        .iter()
        .map(|p| IFigaroBatchVerifier::NetPositionCall {
            token: p.token,
            user: p.user,
            deposit: p.deposit,
            payout: p.payout,
        })
        .collect();
    let attestations = events
        .attestations
        .iter()
        .map(|a| IFigaroBatchVerifier::AttestationDataCall {
            orderHash: a.order_hash,
            processId: a.process_id,
            attester: a.attester,
            clauseId: a.clause_id,
            stage: a.stage,
            contentRef: a.content_ref,
        })
        .collect();
    let events_call = IFigaroBatchVerifier::BatchEventDataCall { attestations };
    // The uses the proof committed. An empty array is normal and resolves
    // fine — the counter treats it as a no-op, which is what lets trade keep
    // resolving after the reward's last period ends. The provenance leaf's
    // key is the one the guest committed in the usage hash, its own constant.
    let usage_call = IFigaroBatchVerifier::BatchUsageDataCall {
        period: events.usage_period,
        provenanceLeaf: figaro_kernel::kernel::PROVENANCE_LEAF_KEY,
        uses: events
            .uses
            .iter()
            .map(|u| IFigaroBatchVerifier::BatchUseCall {
                processDesignHash: u.process_design_hash,
                processId: u.process_id,
                seller: u.seller,
            })
            .collect(),
    };
    (positions, events_call, usage_call)
}

/// The calldata a settle of these positions and events would carry, with
/// `proof_len` bytes standing for the proof, `public_values` as the guest
/// commits them and `operations` the batch's operation stream: what the gas
/// estimate charges per byte.
pub fn settle_calldata(
    positions: &[NetPosition],
    events: &BatchEvents,
    public_values: &[u8],
    proof_len: usize,
    operations: &[u8],
) -> Vec<u8> {
    use alloy::sol_types::SolCall;
    let (positions, events, usage) = settle_call_args(positions, events);
    IFigaroBatchVerifier::settleBatchCall {
        proof: Bytes::from(vec![0xffu8; proof_len]),
        publicValues: Bytes::copy_from_slice(public_values),
        positions,
        events,
        usage,
        operations: Bytes::copy_from_slice(operations),
    }
    .abi_encode()
}

/// The latest block's gas limit: what a batch's settle must fit, with the
/// headroom `gas::settle_gas_budget` keeps.
pub async fn read_block_gas_limit(rpc_url: &str) -> Result<u64, String> {
    Ok(latest_header(rpc_url).await?.gas_limit)
}

/// Read the current on-chain state root.
pub async fn read_state_root(
    rpc_url: &str,
    verifier_address: Address,
) -> Result<alloy::primitives::B256, String> {
    let provider = read_provider(rpc_url)?;

    let contract = IFigaroBatchVerifier::new(verifier_address, &provider);
    let root = contract
        .stateRoot()
        .call()
        .await
        .map_err(|e| format!("stateRoot() call failed: {}", without_urls(&e.to_string())))?;

    Ok(root)
}

/// The guest fingerprint the deployed verifier pins — `programVKey`, an
/// immutable. A relay whose embedded guest hashes to anything else makes
/// proofs that verifier refuses, so the relay compares this at startup
/// against `prover::embedded_vkey()` and refuses to run on a mismatch.
pub async fn read_program_vkey(
    rpc_url: &str,
    verifier_address: Address,
) -> Result<alloy::primitives::B256, String> {
    let provider = read_provider(rpc_url)?;
    let contract = IFigaroBatchVerifier::new(verifier_address, &provider);
    contract.programVKey().call().await.map_err(|e| {
        format!(
            "programVKey() call failed: {}",
            without_urls(&e.to_string())
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy::primitives::{B256, U256};
    use figaro_kernel::types::Commitment;

    /// The key a provider URL carries never reaches a log line or `/status`:
    /// every RPC error text this module formats passes through the one URL
    /// helper (`api::without_urls`), and the send path's message, the one
    /// logged at every failed batch, keeps its prefix and loses the URL whole.
    #[test]
    fn without_urls_strips_every_url_form() {
        let e = "error sending request for url (https://eth-sepolia.g.alchemy.com/v2/SECRETKEY): connection refused";
        assert_eq!(
            without_urls(e),
            "error sending request for url (<url>): connection refused"
        );
        // Stripping keeps the phrase the send path classifies by.
        let reverted =
            "https://h.example/v2/SECRETKEY: execution reverted: custom error 0x7fcdd1f4";
        assert!(is_deterministic_send_error(reverted));
        assert!(is_deterministic_send_error(&without_urls(reverted)));
        for text in [
            "[https://h.example/v2/SECRETKEY] next",
            "`https://h.example/v2/SECRETKEY` next",
            "https://h.example/v2/SECRETKEY: refused",
            "https://h.example/x?apikey=SECRETKEY refused",
            "https://user:SECRETKEY@h.example/x refused",
            "HTTPS://h.example/v2/SECRETKEY refused",
        ] {
            let out = without_urls(text);
            assert!(!out.contains("SECRETKEY"), "{text:?} → {out:?}");
            assert!(out.contains("<url>"), "{text:?} → {out:?}");
        }
        assert_eq!(without_urls("no url here"), "no url here");
    }

    /// The classifier's whole contract: the chain's evaluated refusal is
    /// deterministic; everything transport-shaped is not. The first case is
    /// the exact string of the ProofInvalid loop.
    #[test]
    fn send_error_classification() {
        assert!(is_deterministic_send_error(
            "tx submission failed: server returned an error response: \
             error code 3: execution reverted: custom error 0x7fcdd1f4"
        ));
        for transient in [
            "tx submission failed: error sending request",
            "tx submission failed: connection refused",
            "tx submission failed: nonce too low",
            "tx confirmation failed: timed out",
        ] {
            assert!(!is_deterministic_send_error(transient), "{transient}");
        }
    }

    /// The funding verdict: both the balance and the allowance must cover
    /// the bond; either short and the pull would revert the batch.
    #[test]
    fn a_bond_is_funded_only_with_both_balance_and_allowance() {
        let need = U256::from(200u64);
        assert!(commit_funded(U256::from(200u64), U256::from(200u64), need));
        assert!(commit_funded(U256::MAX, U256::MAX, need));
        assert!(
            !commit_funded(U256::from(199u64), U256::MAX, need),
            "short balance"
        );
        assert!(
            !commit_funded(U256::MAX, U256::from(199u64), need),
            "short allowance"
        );
        assert!(!commit_funded(U256::ZERO, U256::ZERO, need));
    }

    /// The bonds are FigaroCore's: 2 × payment for the buyer, 2 × cumulative
    /// value for the seller; a bond past 2^256 is no bond at all, and a
    /// commit carrying one is dropped as unfundable, never funded at a
    /// saturated figure.
    #[test]
    fn bonds_are_twice_the_payment_and_twice_the_cumulative_value() {
        let mut c = order_of(Address::repeat_byte(0x11), B256::ZERO, 1);
        c.payment = U256::from(100u64);
        c.running_total = U256::from(150u64);
        assert_eq!(bonds_of(&c), Some((U256::from(200u64), U256::from(300u64))));

        c.running_total = U256::from(1u8) << 255;
        assert_eq!(bonds_of(&c), None, "the seller's bond passes 2^256");
        let op = PendingOp {
            id: 7,
            key: B256::ZERO,
            op: KernelOp::Commit {
                commitment: c.clone(),
                buyer_sig: figaro_kernel::types::Signature {
                    v: 27,
                    r: B256::ZERO,
                    s: B256::ZERO,
                },
                seller_sig: figaro_kernel::types::Signature {
                    v: 27,
                    r: B256::ZERO,
                    s: B256::ZERO,
                },
            },
            deferred_since: None,
            behind: Vec::new(),
        };
        let mut funds = HashMap::new();
        funds.insert((c.token, c.buyer), (U256::MAX, U256::MAX));
        funds.insert((c.token, c.seller), (U256::MAX, U256::MAX));
        let (valid, dropped) = allocate_funding(vec![op], &funds);
        assert!(
            valid.is_empty(),
            "a wallet holding U256::MAX funds no bond past it"
        );
        assert_eq!(dropped.len(), 1);
        assert!(dropped[0].1.contains("Overflow"), "{}", dropped[0].1);
    }

    /// No verifier configured means no funding reads: a prove-only dry run
    /// passes everything through, and never touches the (unreachable) rpc.
    #[tokio::test]
    async fn funding_filter_is_a_pass_through_without_a_verifier() {
        let ops = vec![PendingOp {
            id: 1,
            key: B256::repeat_byte(0x01),
            op: KernelOp::Resolve {
                process_id: B256::ZERO,
                running_total: alloy::primitives::U256::ZERO,
                commitments: vec![],
                buyer_sig: figaro_kernel::types::Signature {
                    v: 27,
                    r: B256::ZERO,
                    s: B256::ZERO,
                },
            },
            deferred_since: None,
            behind: Vec::new(),
        }];
        let (valid, dropped) = filter_funded_commits(None, ops).await;
        assert_eq!(valid.len(), 1);
        assert!(dropped.is_empty());
    }

    /// The chain id has one source, the RPC: an unreachable RPC is an error (the relay refuses to
    /// start), never a default chain.
    #[tokio::test]
    async fn the_chain_id_is_read_from_the_rpc_and_never_defaulted() {
        let err = read_chain_id("http://127.0.0.1:1").await.unwrap_err();
        assert!(err.starts_with("chain id read failed"), "{err}");
        let err = read_chain_id("not a url").await.unwrap_err();
        assert!(err.starts_with("invalid RPC_URL"), "{err}");
    }

    /// With a verifier configured but the chain unreachable, a commit is
    /// dropped conservatively — never proved against unverified funding —
    /// and the reason says so; a non-commit op is not a funding question.
    #[tokio::test]
    async fn funding_filter_drops_a_commit_it_cannot_verify() {
        let gate = FundingGate {
            rpc_url: "http://127.0.0.1:1".to_string(),
            verifier: Address::repeat_byte(0x02),
            chain_id: 31337,
        };
        let sig = figaro_kernel::types::Signature {
            v: 27,
            r: B256::ZERO,
            s: B256::ZERO,
        };
        let ops = vec![
            PendingOp {
                id: 1,
                key: B256::repeat_byte(0x01),
                op: KernelOp::Commit {
                    commitment: order_of(Address::repeat_byte(0x11), B256::ZERO, 1),
                    buyer_sig: sig.clone(),
                    seller_sig: sig.clone(),
                },
                deferred_since: None,
                behind: Vec::new(),
            },
            PendingOp {
                id: 2,
                key: B256::repeat_byte(0x02),
                op: KernelOp::Resolve {
                    process_id: B256::ZERO,
                    running_total: alloy::primitives::U256::ZERO,
                    commitments: vec![],
                    buyer_sig: sig,
                },
                deferred_since: None,
                behind: Vec::new(),
            },
        ];
        let (valid, dropped) = filter_funded_commits(Some(&gate), ops).await;
        assert_eq!(valid.len(), 1, "the resolve passes");
        assert_eq!(dropped.len(), 1, "the commit is dropped");
        assert!(
            dropped[0].1.contains("funding unverifiable"),
            "{}",
            dropped[0].1
        );
        let KernelOp::Commit { commitment, .. } = &dropped[0].0.op else {
            panic!("the dropped op is the commit");
        };
        assert_eq!(
            dropped[0].2, commitment.buyer,
            "the drop names the party that fails funding"
        );
    }

    /// The batch loop keeps a wallet whose balance could not be read out of the
    /// revocation log (`is_unverifiable_drop`, read by `batch_loop.rs`). Held here
    /// against the reasons `allocate_funding` itself writes: the drop of a
    /// wallet missing from the balance read is unverifiable, and the drop of a
    /// wallet read short, or of a bond past U256, is not.
    #[test]
    fn only_a_funds_read_that_failed_is_an_unverifiable_drop() {
        let c = |seller: Address, ordinal: u64| {
            let mut c = order_of(seller, B256::ZERO, ordinal);
            c.payment = U256::from(10u64);
            c.running_total = U256::from(10u64);
            c
        };
        let sig = figaro_kernel::types::Signature {
            v: 27,
            r: B256::ZERO,
            s: B256::ZERO,
        };
        let op = |id: u64, commitment: Commitment| PendingOp {
            id,
            key: B256::repeat_byte(id as u8),
            op: KernelOp::Commit {
                commitment,
                buyer_sig: sig.clone(),
                seller_sig: sig.clone(),
            },
            deferred_since: None,
            behind: Vec::new(),
        };
        let unread = c(Address::repeat_byte(0x21), 1);
        let short = c(Address::repeat_byte(0x22), 2);
        let mut overflow = c(Address::repeat_byte(0x23), 3);
        overflow.payment = U256::MAX;
        // The buyer and the short seller are read; the unread seller is not.
        // The buyer holds plenty; the short seller holds one token.
        let plenty = (U256::from(1_000u64), U256::from(1_000u64));
        let funds: HashMap<(Address, Address), Funds> = [
            ((unread.token, unread.buyer), plenty),
            (
                (short.token, short.seller),
                (U256::from(1u64), U256::from(1u64)),
            ),
        ]
        .into_iter()
        .collect();
        let (valid, dropped) = allocate_funding(
            vec![op(1, unread.clone()), op(2, short.clone()), op(3, overflow)],
            &funds,
        );
        assert!(valid.is_empty(), "every commit is dropped");
        let reason_of = |id: u64| {
            dropped
                .iter()
                .find(|(o, _, _)| o.id == id)
                .map(|(_, why, _)| why.clone())
                .unwrap()
        };
        assert!(is_unverifiable_drop(&reason_of(1)), "{}", reason_of(1));
        assert!(!is_unverifiable_drop(&reason_of(2)), "{}", reason_of(2));
        assert!(!is_unverifiable_drop(&reason_of(3)), "{}", reason_of(3));
    }

    /// The revocation log counts one address's refusals within the window
    /// and forgets the ones that aged out — the repeated-revocation signal.
    #[test]
    fn revocation_log_counts_within_the_window_only() {
        let window = Duration::from_secs(3600);
        let log = RevocationLog::new(window);
        let who = Address::repeat_byte(0x0a);
        let other = Address::repeat_byte(0x0b);
        let now = Instant::now();
        let old = now
            .checked_sub(window * 2)
            .expect("the clock has run longer than two windows");

        assert_eq!(log.record_at(who, old), 1, "the first refusal stands alone");
        assert_eq!(
            log.record_at(who, now),
            1,
            "an aged-out refusal is not repetition"
        );
        assert_eq!(
            log.record_at(who, now),
            2,
            "two within the window are the signal"
        );
        assert_eq!(log.record_at(other, now), 1, "addresses are counted apart");
    }

    /// No key, no relay: unset and blank both refuse, and the refusal names
    /// the variable; a set key is taken as given.
    #[test]
    fn signing_key_is_required() {
        for absent in [None, Some(String::new()), Some("   ".to_string())] {
            let err = signing_key_from_env(absent).unwrap_err();
            assert!(err.contains("SEQUENCER_PRIVATE_KEY"), "{err}");
        }
        assert_eq!(
            signing_key_from_env(Some(" 0xabc ".to_string())).unwrap(),
            "0xabc"
        );
    }

    fn dummy_config() -> SubmitterConfig {
        SubmitterConfig {
            chain_id: 31337,
            rpc_url: "http://127.0.0.1:1".to_string(),
            verifier_address: Address::ZERO,
            usage_counter_address: Address::ZERO,
            key_registry_address: Address::ZERO,
            members_registry_address: Address::ZERO,
            private_key: String::new(),
        }
    }

    /// A resolved order of the seller `seller`: the first order of its
    /// process when `process_id` is zero, an order of that process otherwise.
    /// `ordinal` tells two orders of one seller apart: it fills the
    /// commitment's uniqueness field, which is no cryptographic salt.
    fn order_of(seller: Address, process_id: B256, ordinal: u64) -> Commitment {
        Commitment {
            process_id,
            buyer: Address::repeat_byte(0xB0),
            seller,
            token: Address::ZERO,
            payment: U256::from(1),
            running_total: U256::from(1),
            checkout_hash: B256::repeat_byte(0xCC),
            salt: U256::from(ordinal),
            commit_deadline: U256::ZERO,
        }
    }

    /// A claim naming no process design.
    fn seller_claim(order: Commitment) -> UsageClaim {
        UsageClaim {
            order,
            provenance: None,
        }
    }

    /// A first order's claim naming `design`.
    fn first_order_claim(order: Commitment, design: B256) -> UsageClaim {
        UsageClaim {
            order,
            provenance: Some(figaro_kernel::types::UsageProvenance {
                agreement_hash: B256::repeat_byte(0xA9),
                process_design_hash: design,
                inclusion_proof: vec![],
            }),
        }
    }

    // With no counter configured there is no accrual, and the pre-filter
    // passes every claim through UNTOUCHED. It must NOT make chain calls (the
    // rpc here is unreachable) and must NOT drop anything.
    #[tokio::test]
    async fn disabled_when_no_counter_is_configured_passes_all_through() {
        let config = dummy_config();
        let claim = seller_claim(order_of(Address::repeat_byte(0x11), B256::ZERO, 1));
        let (valid, dropped) = filter_usage_claims(&config, vec![claim], 1_000).await;
        assert_eq!(valid.len(), 1, "the one claim survives");
        assert!(dropped.is_empty());
    }

    // Even with a counter configured, an empty claim set short-circuits before
    // any read: the stand-in that would answer every read is asked nothing.
    #[tokio::test]
    async fn empty_claims_return_empty_without_touching_the_chain() {
        let double = chain_double(attributed_chain()).await;
        let calls = double.calls.clone();
        let (valid, dropped) = filter_usage_claims(&live_config(double.url), Vec::new(), NOW).await;
        assert!(valid.is_empty());
        assert!(dropped.is_empty());
        assert!(
            calls.lock().unwrap().is_empty(),
            "no request reaches the chain: {:?}",
            calls.lock().unwrap()
        );
    }

    // ── The pre-filter against a chain double ─────────────────────────

    const COUNTER: Address = Address::repeat_byte(0xC0);
    const PROCESS_DESIGNS: Address = Address::repeat_byte(0xC2);
    /// `keccak256("figaro:process-design")`, the counter's `processDesignKind`
    /// (`src/rewards/ProcessDesignKind.sol`).
    const PROCESS_DESIGN_KIND: B256 = alloy::primitives::b256!(
        "e1e691c201cae3f35548b0c75c754b477c10410859b8ac3e7aba2cb16327d617"
    );
    const MEMBERS: Address = Address::repeat_byte(0xC4);
    const SEASONING: u64 = 90 * 86_400;
    /// The chain's clock in these tests.
    const NOW: u64 = 400 * 86_400;
    /// A start long enough ago to be seasoned at `NOW`.
    const SEASONED: u64 = NOW - SEASONING;
    /// A start one second too recent to be seasoned at `NOW`.
    const UNSEASONED: u64 = NOW - SEASONING + 1;

    /// What the double's counter and registries hold.
    #[derive(Clone, Default)]
    struct CounterChain {
        /// The open period; `None` makes `currentPeriod()` revert.
        open: Option<u8>,
        /// `processUse(processId)`: (process design, counted, period).
        process_use: Vec<(B256, (B256, bool, u8))>,
        /// The (process, seller) pairs `sellerCounted` answers true for.
        counted: Vec<(B256, Address)>,
        /// `members.liveSince(seller)`; absent is zero.
        live_since: Vec<(Address, u64)>,
        /// `keys.standing(processDesignKind, design).registeredAt`; absent is unregistered.
        registered_at: Vec<(B256, u64)>,
        /// The registered process designs whose stake was withdrawn
        /// (`standing(..).depositWithdrawn`).
        withdrawn: Vec<B256>,
    }

    /// A JSON-RPC double (`rpc_double`) answering `eth_call` for the counter,
    /// the list of keys and the members registry from `chain`. Every read
    /// must go to the contract that holds it: the counter for the period,
    /// the seasoning, the attribution and the counted sellers; the members
    /// registry for a seller's stake; the list of keys for a process
    /// design's registration.
    async fn chain_double(chain: CounterChain) -> crate::rpc_double::RpcDouble {
        use crate::rpc_double::{serve, unserved};

        serve(move |method, params| match method {
            "eth_chainId" => Ok(serde_json::json!("0x7a69")),
            "eth_blockNumber" => Ok(serde_json::json!("0x1")),
            "eth_call" => counter_call(&chain, params),
            other => unserved(other),
        })
        .await
    }

    /// The counter double's answer to an `eth_call` (`chain_double`).
    fn counter_call(chain: &CounterChain, params: &serde_json::Value) -> crate::rpc_double::Answer {
        use crate::rpc_double::{call_of, hex_value, reverted};
        use alloy::sol_types::{SolCall, SolValue};

        let (to, input) = call_of(params);
        let selector: [u8; 4] = input[..4].try_into().unwrap();
        let out: Vec<u8> = if selector == IUsageCounter::currentPeriodCall::SELECTOR {
            assert_eq!(to, COUNTER);
            match chain.open {
                Some(p) => U256::from(p).abi_encode(),
                None => return reverted(),
            }
        } else if selector == IUsageCounter::seasoningCall::SELECTOR {
            assert_eq!(to, COUNTER);
            SEASONING.abi_encode()
        } else if selector == IUsageCounter::processDesignKindCall::SELECTOR {
            assert_eq!(to, COUNTER, "the kind the rewards read is the counter's");
            PROCESS_DESIGN_KIND.abi_encode()
        } else if selector == IUsageCounter::processUseCall::SELECTOR {
            assert_eq!(to, COUNTER, "the attribution is the counter's");
            let call = IUsageCounter::processUseCall::abi_decode(&input).unwrap();
            let (design, counted, period) = chain
                .process_use
                .iter()
                .find(|(pid, _)| *pid == call.processId)
                .map(|(_, u)| *u)
                .unwrap_or((B256::ZERO, false, 0));
            (design, counted, U256::from(period)).abi_encode_params()
        } else if selector == IUsageCounter::sellerCountedCall::SELECTOR {
            assert_eq!(to, COUNTER, "the counted set is the counter's");
            let call = IUsageCounter::sellerCountedCall::abi_decode(&input).unwrap();
            chain
                .counted
                .contains(&(call.processId, call.seller))
                .abi_encode()
        } else if selector == IMembersRegistry::liveSinceCall::SELECTOR {
            assert_eq!(to, MEMBERS, "the stake is the members registry's");
            let call = IMembersRegistry::liveSinceCall::abi_decode(&input).unwrap();
            chain
                .live_since
                .iter()
                .find(|(m, _)| *m == call.member)
                .map(|(_, t)| *t)
                .unwrap_or(0)
                .abi_encode()
        } else if selector == IKeyRegistry::standingCall::SELECTOR {
            assert_eq!(to, PROCESS_DESIGNS, "the registration is the list of keys'");
            let call = IKeyRegistry::standingCall::abi_decode(&input).unwrap();
            // Only the process design kind holds the chain's
            // registrations: a read under any other kind is a key
            // the list does not hold for the rewards.
            match chain
                .registered_at
                .iter()
                .find(|(d, _)| call.kind == PROCESS_DESIGN_KIND && *d == call.key)
            {
                Some((d, at)) => (Address::repeat_byte(0xDE), *at, chain.withdrawn.contains(d))
                    .abi_encode_params(),
                None => (Address::ZERO, 0u64, false).abi_encode_params(),
            }
        } else {
            panic!("unexpected call to {to}");
        };
        Ok(hex_value(&out))
    }

    fn live_config(rpc_url: String) -> SubmitterConfig {
        SubmitterConfig {
            chain_id: 31337,
            rpc_url,
            verifier_address: Address::ZERO,
            usage_counter_address: COUNTER,
            key_registry_address: PROCESS_DESIGNS,
            members_registry_address: MEMBERS,
            private_key: String::new(),
        }
    }

    /// The process id the guest derives for `order` under the config's domain.
    fn pid(order: &Commitment) -> B256 {
        let domain = figaro_kernel::eip712::domain_separator(31337, Address::ZERO);
        figaro_kernel::kernel::derive_commitment_ids(&domain, order).1
    }

    const DESIGN: B256 = B256::repeat_byte(0xD1);
    const S1: Address = Address::repeat_byte(0x11);
    const S2: Address = Address::repeat_byte(0x12);
    const PROCESS: B256 = B256::repeat_byte(0x9A);

    /// A chain where `PROCESS` is attributed to `DESIGN` and not yet counted,
    /// the design and both sellers seasoned, period 3 open.
    fn attributed_chain() -> CounterChain {
        CounterChain {
            open: Some(3),
            process_use: vec![(PROCESS, (DESIGN, false, 0))],
            live_since: vec![(S1, SEASONED), (S2, SEASONED)],
            registered_at: vec![(DESIGN, SEASONED)],
            ..CounterChain::default()
        }
    }

    fn why_of(dropped: &[(UsageClaim, String)], seller: Address) -> String {
        dropped
            .iter()
            .find(|(c, _)| c.order.seller == seller)
            .map(|(_, why)| why.clone())
            .unwrap_or_else(|| panic!("no dropped claim of {seller}"))
    }

    // A seller whose member stake has not stood for the seasoning time, or
    // holds none, adds nothing at the counter: its claim is dropped; a
    // seasoned seller's claim of the same process is kept.
    #[tokio::test]
    async fn an_unseasoned_seller_s_claim_is_dropped() {
        let s3 = Address::repeat_byte(0x13);
        let mut chain = attributed_chain();
        chain.live_since = vec![(S1, SEASONED), (S2, UNSEASONED)];
        let double = chain_double(chain).await;
        let claims = vec![
            seller_claim(order_of(S1, PROCESS, 1)),
            seller_claim(order_of(S2, PROCESS, 2)),
            seller_claim(order_of(s3, PROCESS, 3)),
        ];
        let (valid, dropped) = filter_usage_claims(&live_config(double.url), claims, NOW).await;
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].order.seller, S1);
        assert!(why_of(&dropped, S2).contains("not seasoned"), "{dropped:?}");
        assert!(
            why_of(&dropped, s3).contains("no live member stake"),
            "{dropped:?}"
        );
    }

    // A process design registered less than the seasoning time ago, or not
    // registered, counts nothing at the counter: the claims under it are
    // dropped.
    #[tokio::test]
    async fn an_unseasoned_process_design_s_claims_are_dropped() {
        let unregistered_process = B256::repeat_byte(0x9B);
        let unregistered = B256::repeat_byte(0xD2);
        let mut chain = attributed_chain();
        chain.registered_at = vec![(DESIGN, UNSEASONED)];
        chain
            .process_use
            .push((unregistered_process, (unregistered, false, 0)));
        let double = chain_double(chain).await;
        let claims = vec![
            seller_claim(order_of(S1, PROCESS, 1)),
            seller_claim(order_of(S2, unregistered_process, 2)),
        ];
        let (valid, dropped) = filter_usage_claims(&live_config(double.url), claims, NOW).await;
        assert!(valid.is_empty(), "{valid:?}");
        assert!(
            why_of(&dropped, S1).contains("process design is not seasoned"),
            "{dropped:?}"
        );
        assert!(
            why_of(&dropped, S2).contains("process design is not live"),
            "{dropped:?}"
        );
    }

    // A claim naming no process design, for a process the counter has not
    // attributed, is skipped at the counter: dropped, unless the same batch
    // carries the process's first order's claim, which attributes it first.
    #[tokio::test]
    async fn a_claim_before_any_attribution_is_dropped_unless_the_batch_attributes() {
        let chain = CounterChain {
            open: Some(3),
            live_since: vec![(S1, SEASONED), (S2, SEASONED)],
            registered_at: vec![(DESIGN, SEASONED)],
            ..CounterChain::default()
        };
        let double = chain_double(chain).await;
        let config = live_config(double.url);

        let first = order_of(S1, B256::ZERO, 1);
        let process = pid(&first);
        let second = order_of(S2, process, 2);

        let (valid, dropped) =
            filter_usage_claims(&config, vec![seller_claim(second.clone())], NOW).await;
        assert!(valid.is_empty());
        assert!(
            why_of(&dropped, S2).contains("not attributed"),
            "{dropped:?}"
        );

        let (valid, dropped) = filter_usage_claims(
            &config,
            vec![seller_claim(second), first_order_claim(first, DESIGN)],
            NOW,
        )
        .await;
        assert_eq!(valid.len(), 2, "{dropped:?}");
    }

    // A seller of a process the counter has already counted, on either
    // route, adds nothing: its claim is dropped; another seller of the same
    // process is kept. The read passes the claim's own process and seller.
    #[tokio::test]
    async fn a_seller_already_counted_is_dropped() {
        let mut chain = attributed_chain();
        chain.process_use = vec![(PROCESS, (DESIGN, true, 3))];
        chain.counted = vec![(PROCESS, S1)];
        let double = chain_double(chain).await;
        let claims = vec![
            seller_claim(order_of(S1, PROCESS, 1)),
            seller_claim(order_of(S2, PROCESS, 2)),
        ];
        let (valid, dropped) = filter_usage_claims(&live_config(double.url), claims, NOW).await;
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].order.seller, S2);
        assert!(
            why_of(&dropped, S1).contains("already counted"),
            "{dropped:?}"
        );
    }

    // A process belongs whole to the period of its first counted seller: once
    // a later period is open, a seller of it not yet counted adds nothing, so
    // its claim is dropped.
    #[tokio::test]
    async fn a_process_counted_in_an_earlier_period_is_dropped() {
        let mut chain = attributed_chain();
        chain.process_use = vec![(PROCESS, (DESIGN, true, 2))];
        chain.counted = vec![(PROCESS, S1)];
        let double = chain_double(chain).await;
        let (valid, dropped) = filter_usage_claims(
            &live_config(double.url),
            vec![seller_claim(order_of(S2, PROCESS, 2))],
            NOW,
        )
        .await;
        assert!(valid.is_empty());
        assert!(
            why_of(&dropped, S2).contains("earlier period"),
            "{dropped:?}"
        );
    }

    // A first order's claim that would attribute its process is kept even
    // when the count it carries would be refused: the counter attributes the
    // process whatever its gates say, and the attribution is what lets every
    // later seller count.
    #[tokio::test]
    async fn a_first_order_s_attributing_claim_is_kept_when_its_count_is_refused() {
        let chain = CounterChain {
            open: Some(3),
            live_since: vec![(S1, UNSEASONED)],
            registered_at: vec![(DESIGN, UNSEASONED)],
            ..CounterChain::default()
        };
        let double = chain_double(chain).await;
        let (valid, dropped) = filter_usage_claims(
            &live_config(double.url),
            vec![first_order_claim(order_of(S1, B256::ZERO, 1), DESIGN)],
            NOW,
        )
        .await;
        assert_eq!(valid.len(), 1, "{dropped:?}");
    }

    // A first order's claim naming another process design than the one the
    // counter stored changes nothing at the counter: dropped.
    #[tokio::test]
    async fn a_first_order_naming_another_process_design_is_dropped() {
        let first = order_of(S1, B256::ZERO, 1);
        let mut chain = attributed_chain();
        chain.process_use = vec![(pid(&first), (DESIGN, false, 0))];
        let double = chain_double(chain).await;
        let (valid, dropped) = filter_usage_claims(
            &live_config(double.url),
            vec![first_order_claim(first, B256::repeat_byte(0xD9))],
            NOW,
        )
        .await;
        assert!(valid.is_empty());
        assert!(
            why_of(&dropped, S1).contains("attributed to another"),
            "{dropped:?}"
        );
    }

    // A claim that passes every gate is kept, and the filter never reads a
    // clause or agreement registry: the double panics at any call it does
    // not serve.
    #[tokio::test]
    async fn a_claim_that_passes_every_gate_is_kept() {
        let double = chain_double(attributed_chain()).await;
        let (valid, dropped) = filter_usage_claims(
            &live_config(double.url),
            vec![seller_claim(order_of(S1, PROCESS, 1))],
            NOW,
        )
        .await;
        assert_eq!(valid.len(), 1, "{dropped:?}");
    }

    // With no open period (before genesis, or after the last period) the
    // counter counts nothing: every claim is dropped.
    #[tokio::test]
    async fn every_claim_is_dropped_when_no_period_is_open() {
        let mut chain = attributed_chain();
        chain.open = None;
        let double = chain_double(chain).await;
        let (valid, dropped) = filter_usage_claims(
            &live_config(double.url.clone()),
            vec![
                seller_claim(order_of(S1, PROCESS, 1)),
                first_order_claim(order_of(S2, B256::ZERO, 2), DESIGN),
            ],
            NOW,
        )
        .await;
        assert!(valid.is_empty());
        assert_eq!(dropped.len(), 2);
        // Dropped for the counter's revert of `currentPeriod`, the double's
        // answer for no open period, and not for a read the double failed.
        for seller in [S1, S2] {
            let why = why_of(&dropped, seller);
            assert!(
                why.starts_with("no open period: ") && why.contains("execution reverted"),
                "{why}"
            );
        }
        assert_eq!(
            double.calls_to("eth_call").len(),
            1,
            "one read, the period's, and nothing after it"
        );
    }

    // A node that does not answer is not a closed period: the claims are
    // dropped as for any failed read (they can be submitted again), with a
    // reason that says the period could not be read, never that none is open.
    #[tokio::test]
    async fn a_period_read_the_node_never_answered_is_not_reported_as_no_open_period() {
        // A port nothing listens on: the connection is refused.
        let closed = {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            listener.local_addr().unwrap()
        };
        let (valid, dropped) = filter_usage_claims(
            &live_config(format!("http://{closed}")),
            vec![seller_claim(order_of(S1, PROCESS, 1))],
            NOW,
        )
        .await;
        assert!(valid.is_empty());
        let why = why_of(&dropped, S1);
        assert!(
            why.starts_with("counter period read failed (the node did not answer;"),
            "{why}"
        );
        assert!(!why.contains("no open period"), "{why}");
        assert!(!why.contains("127.0.0.1"), "no URL in the reason: {why}");
    }

    // A process design whose stake was withdrawn, or that the list of keys
    // never registered, earns nothing at the counter: a seller's claim of a
    // process attributed to it is dropped, while a claim of a process
    // attributed to a live design is kept. (A first order's claim that
    // attributes is kept whatever these gates say; these claims attribute
    // nothing, since their processes are attributed already.)
    #[tokio::test]
    async fn a_claim_under_a_withdrawn_or_unregistered_process_design_is_dropped() {
        let withdrawn_design = B256::repeat_byte(0xD2);
        let unregistered_design = B256::repeat_byte(0xD3);
        let under_withdrawn = B256::repeat_byte(0x9B);
        let under_unregistered = B256::repeat_byte(0x9C);
        let s3 = Address::repeat_byte(0x13);
        let mut chain = attributed_chain();
        chain.live_since.push((s3, SEASONED));
        chain
            .process_use
            .push((under_withdrawn, (withdrawn_design, false, 0)));
        chain
            .process_use
            .push((under_unregistered, (unregistered_design, false, 0)));
        chain.registered_at.push((withdrawn_design, SEASONED));
        chain.withdrawn = vec![withdrawn_design];
        let double = chain_double(chain).await;
        let (valid, dropped) = filter_usage_claims(
            &live_config(double.url),
            vec![
                seller_claim(order_of(S1, PROCESS, 1)),
                seller_claim(order_of(S2, under_withdrawn, 2)),
                seller_claim(order_of(s3, under_unregistered, 3)),
            ],
            NOW,
        )
        .await;
        assert_eq!(valid.len(), 1, "{dropped:?}");
        assert_eq!(valid[0].order.seller, S1, "the live design's claim is kept");
        for seller in [S2, s3] {
            assert_eq!(
                why_of(&dropped, seller),
                "the process design is not live in the list of keys"
            );
        }
    }

    // The period a batch commits to: none without a counter, and no request
    // is made; the open period when the counter answers one; closed when the
    // counter reverts (`AccrualClosed` after the last period), which leaves
    // trade going with an empty accrual; and a read the node never answered,
    // which is none of the three.
    #[tokio::test]
    async fn the_usage_context_is_the_counter_s_open_period_or_none() {
        let open = chain_double(attributed_chain()).await;
        assert_eq!(
            read_usage_context(&open.url, COUNTER).await,
            Ok(UsagePeriod::Open(3))
        );
        assert_eq!(open.calls_to("eth_call").len(), 1);

        let mut closed_chain = attributed_chain();
        closed_chain.open = None;
        let closed = chain_double(closed_chain).await;
        assert_eq!(
            read_usage_context(&closed.url, COUNTER).await,
            Ok(UsagePeriod::Closed)
        );
        assert_eq!(
            closed.calls_to("eth_call").len(),
            1,
            "the counter was asked, and refused"
        );

        let unasked = chain_double(attributed_chain()).await;
        let calls = unasked.calls.clone();
        assert_eq!(
            read_usage_context(&unasked.url, Address::ZERO).await,
            Ok(UsagePeriod::NoCounter)
        );
        assert!(
            calls.lock().unwrap().is_empty(),
            "no counter configured, no request"
        );

        let silent =
            crate::rpc_double::serve(|_, _| Err((-32000, "header not found".to_string()))).await;
        let why = read_usage_context(&silent.url, COUNTER).await.unwrap_err();
        assert!(
            why.starts_with("counter period read failed: ") && why.contains("header not found"),
            "{why}"
        );
        assert!(!why.contains("127.0.0.1"), "no URL in the reason: {why}");
    }

    // ── Wallet-code resolves, against a chain double ──────────────────

    const VERIFIER: Address = Address::repeat_byte(0x77);

    /// What a buyer's account answers in the wallet-code double.
    #[derive(Clone, Copy)]
    enum WalletCode {
        Absent,
        Magic,
        Other,
        Reverts,
    }

    /// A JSON-RPC double holding each listed buyer's account: its code
    /// (`eth_getCode`) and what that code answers to `isValidSignature`.
    async fn wallet_code_double(
        accounts: Vec<(Address, WalletCode)>,
    ) -> crate::rpc_double::RpcDouble {
        use crate::rpc_double::{call_of, hex_value, reverted, serve, unserved};
        use alloy::sol_types::SolCall;
        let held = move |who: Address| {
            accounts
                .iter()
                .find(|(a, _)| *a == who)
                .map(|(_, c)| *c)
                .unwrap_or(WalletCode::Absent)
        };
        serve(move |method, params| match method {
            "eth_chainId" => Ok(serde_json::json!("0x7a69")),
            "eth_getCode" => {
                let who: Address = params[0].as_str().unwrap().parse().unwrap();
                Ok(match held(who) {
                    WalletCode::Absent => serde_json::json!("0x"),
                    _ => serde_json::json!("0x6001600055"),
                })
            }
            "eth_call" => {
                let (to, input) = call_of(params);
                assert_eq!(
                    input[..4],
                    IERC1271WalletCode::isValidSignatureCall::SELECTOR
                );
                let mut word = [0u8; 32];
                match held(to) {
                    WalletCode::Magic => word[..4].copy_from_slice(&ERC1271_MAGIC_VALUE),
                    WalletCode::Other => word[..4].copy_from_slice(&[0xff, 0xff, 0xff, 0xff]),
                    WalletCode::Reverts | WalletCode::Absent => return reverted(),
                }
                Ok(hex_value(&word))
            }
            other => unserved(other),
        })
        .await
    }

    /// A wallet-code resolve of the canonical order, its buyer set to `buyer`.
    fn wallet_code_resolve(buyer: Address) -> KernelOp {
        let KernelOp::Commit {
            commitment: mut order,
            ..
        } = figaro_prove_test::build_canonical_batch_input().operations[0].clone()
        else {
            panic!("the canonical batch opens with a commit");
        };
        order.buyer = buyer;
        KernelOp::ResolveByWalletCode {
            process_id: order.process_id,
            running_total: order.payment,
            commitments: vec![order],
            authorization: Bytes::from_static(b"guardian-approval"),
        }
    }

    fn pending(id: u64, op: KernelOp) -> PendingOp {
        PendingOp {
            id,
            key: B256::with_last_byte(id as u8),
            op,
            deferred_since: None,
            behind: Vec::new(),
        }
    }

    fn gate(rpc_url: String) -> FundingGate {
        FundingGate {
            rpc_url,
            verifier: VERIFIER,
            chain_id: 31337,
        }
    }

    // The relay asks the buyer's code the verifier's question, from the
    // verifier's address, under the gas it plans for the wallet's code, and
    // admits the resolve only on the ERC-1271 magic value.
    #[tokio::test]
    async fn a_wallet_code_resolve_passes_only_on_the_magic_value() {
        let (yes, other, reverts, codeless) = (
            Address::repeat_byte(0xA1),
            Address::repeat_byte(0xA2),
            Address::repeat_byte(0xA3),
            Address::repeat_byte(0xA4),
        );
        let double = wallet_code_double(vec![
            (yes, WalletCode::Magic),
            (other, WalletCode::Other),
            (reverts, WalletCode::Reverts),
        ])
        .await;
        let gate = gate(double.url.clone());

        let op = wallet_code_resolve(yes);
        assert_eq!(check_wallet_code(&gate, &op).await, Ok(Ok(())));
        let asked = double.calls_to("eth_call");
        assert_eq!(asked.len(), 1);
        let (_, digest, bytes) = wallet_code_question(31337, VERIFIER, &op).unwrap();
        let (to, input) = crate::rpc_double::call_of(&asked[0]);
        assert_eq!(to, yes, "the buyer's own account is asked");
        assert_eq!(
            &input[4..36],
            digest.as_slice(),
            "the digest is the verifier's"
        );
        assert!(
            input.windows(bytes.len()).any(|w| w == bytes.as_ref()),
            "the resolve's bytes are passed"
        );
        assert_eq!(
            asked[0][0]["from"]
                .as_str()
                .unwrap()
                .parse::<Address>()
                .unwrap(),
            VERIFIER,
            "asked from the verifier"
        );
        assert_eq!(
            u64::from_str_radix(
                asked[0][0]["gas"]
                    .as_str()
                    .unwrap()
                    .trim_start_matches("0x"),
                16
            )
            .unwrap(),
            crate::gas::WALLET_CODE_EXECUTION_GAS,
            "under the gas the relay plans"
        );

        let refused = check_wallet_code(&gate, &wallet_code_resolve(other))
            .await
            .unwrap()
            .unwrap_err();
        assert!(
            refused.contains("not the ERC-1271 magic value"),
            "{refused}"
        );
        let refused = check_wallet_code(&gate, &wallet_code_resolve(reverts))
            .await
            .unwrap()
            .unwrap_err();
        assert!(refused.contains("reverted"), "{refused}");
        let refused = check_wallet_code(&gate, &wallet_code_resolve(codeless))
            .await
            .unwrap()
            .unwrap_err();
        assert!(refused.contains("BuyerHasNoCode"), "{refused}");
    }

    // An op of any other form is no wallet-code question: it passes without
    // a read (the RPC here is unreachable). A chain that cannot be asked is a
    // read failure, never a verdict, and its text carries no URL.
    #[tokio::test]
    async fn a_wallet_code_check_reads_only_for_its_form_and_its_errors_carry_no_url() {
        let gate = gate("http://127.0.0.1:1/v2/SECRETKEY".to_string());
        let commit = figaro_prove_test::build_canonical_batch_input().operations[0].clone();
        assert_eq!(check_wallet_code(&gate, &commit).await, Ok(Ok(())));
        let err = check_wallet_code(&gate, &wallet_code_resolve(Address::repeat_byte(0xA1)))
            .await
            .unwrap_err();
        assert!(err.starts_with("code read of"), "{err}");
        assert!(
            !err.contains("SECRETKEY") && !err.contains("127.0.0.1"),
            "{err}"
        );
    }

    // The batch filter keeps a validated resolve and every other op, drops a
    // refused one with its verdict and an unaskable one conservatively, and
    // with no verifier configured passes everything through.
    #[tokio::test]
    async fn the_wallet_code_filter_drops_what_the_buyers_code_refuses() {
        let (yes, no) = (Address::repeat_byte(0xB1), Address::repeat_byte(0xB2));
        let double =
            wallet_code_double(vec![(yes, WalletCode::Magic), (no, WalletCode::Other)]).await;
        let commit = figaro_prove_test::build_canonical_batch_input().operations[0].clone();
        let ops = || {
            vec![
                pending(1, wallet_code_resolve(yes)),
                pending(2, wallet_code_resolve(no)),
                pending(3, commit.clone()),
            ]
        };

        let (valid, dropped) = filter_wallet_code_ops(Some(&gate(double.url.clone())), ops()).await;
        assert_eq!(valid.iter().map(|p| p.id).collect::<Vec<_>>(), vec![1, 3]);
        assert_eq!(dropped.len(), 1);
        assert_eq!(dropped[0].0.id, 2);
        assert!(
            dropped[0].1.contains("WalletCodeAuthorizationRefused"),
            "{}",
            dropped[0].1
        );

        let (valid, dropped) =
            filter_wallet_code_ops(Some(&gate("http://127.0.0.1:1".to_string())), ops()).await;
        assert_eq!(valid.iter().map(|p| p.id).collect::<Vec<_>>(), vec![3]);
        assert_eq!(dropped.len(), 2);
        for (_, why) in &dropped {
            assert!(why.contains("dropped conservatively"), "{why}");
        }

        let (valid, dropped) = filter_wallet_code_ops(None, ops()).await;
        assert_eq!(valid.len(), 3);
        assert!(dropped.is_empty());
    }

    /// The canonical seller attestation in the wallet-code form, its seller
    /// set to `seller`.
    fn wallet_code_attestation(seller: Address) -> KernelOp {
        let mut op = figaro_prove_test::wallet_code_attestation_of(
            figaro_kernel::types::AttesterRole::Seller,
            b"session-key-approval",
        );
        if let KernelOp::AttestByWalletCode { target, .. } = &mut op {
            target.seller = seller;
        }
        op
    }

    // The door and the formation ask the attesting party's code the
    // verifier's question: a refusal reverts the whole batch on chain, so an
    // attestation the code refuses never reaches proving.
    #[tokio::test]
    async fn a_wallet_code_attestation_passes_the_door_and_the_formation_only_on_the_magic_value() {
        let (yes, other, codeless) = (
            Address::repeat_byte(0xC1),
            Address::repeat_byte(0xC2),
            Address::repeat_byte(0xC4),
        );
        let double =
            wallet_code_double(vec![(yes, WalletCode::Magic), (other, WalletCode::Other)]).await;
        let gate = gate(double.url.clone());

        let op = wallet_code_attestation(yes);
        assert_eq!(check_wallet_code(&gate, &op).await, Ok(Ok(())));
        let asked = double.calls_to("eth_call");
        let (_, digest, _) = wallet_code_question(31337, VERIFIER, &op).unwrap();
        let (to, input) = crate::rpc_double::call_of(&asked[0]);
        assert_eq!(to, yes, "the seller's own account is asked");
        assert_eq!(
            &input[4..36],
            digest.as_slice(),
            "the digest is the verifier's"
        );

        let refused = check_wallet_code(&gate, &wallet_code_attestation(other))
            .await
            .unwrap()
            .unwrap_err();
        assert!(
            refused.contains("seller") && refused.contains("WalletCodeAttestationRefused"),
            "{refused}"
        );
        let refused = check_wallet_code(&gate, &wallet_code_attestation(codeless))
            .await
            .unwrap()
            .unwrap_err();
        assert!(
            refused.contains("no account code") && refused.contains("AttesterHasNoCode"),
            "{refused}"
        );

        let ops = vec![
            pending(1, wallet_code_attestation(yes)),
            pending(2, wallet_code_attestation(other)),
        ];
        let (valid, dropped) = filter_wallet_code_ops(Some(&gate), ops).await;
        assert_eq!(valid.iter().map(|p| p.id).collect::<Vec<_>>(), vec![1]);
        assert_eq!(
            dropped.iter().map(|(p, _)| p.id).collect::<Vec<_>>(),
            vec![2]
        );
    }

    // ── The chain write: `submit_batch` against a chain double ────────

    const SIGNING_KEY: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";

    /// How the submit double's chain treats the transaction.
    #[derive(Clone, Copy)]
    enum Chain {
        Lands,
        MinedReverted,
        RefusesAtEstimate,
    }

    /// A JSON-RPC double for a signed send: it fills nonce, gas and the
    /// EIP-1559 price, takes the raw transaction, and answers its receipt
    /// with the status `chain` names.
    async fn submit_double(chain: Chain) -> crate::rpc_double::RpcDouble {
        use crate::rpc_double::{reverted, serve, unserved};
        serve(move |method, params| match method {
            "eth_chainId" => Ok(serde_json::json!("0x7a69")),
            "eth_getTransactionCount" => Ok(serde_json::json!("0x0")),
            "eth_estimateGas" => match chain {
                Chain::RefusesAtEstimate => reverted(),
                _ => Ok(serde_json::json!("0x100000")),
            },
            "eth_feeHistory" => Ok(serde_json::json!({
                "oldestBlock": "0x1",
                "baseFeePerGas": ["0x3b9aca00", "0x3b9aca00"],
                "gasUsedRatio": [0.5],
                "reward": [["0x1"]],
            })),
            "eth_sendRawTransaction" => {
                let raw = alloy::primitives::hex::decode(params[0].as_str().unwrap()).unwrap();
                Ok(serde_json::json!(alloy::primitives::keccak256(&raw)))
            }
            "eth_getTransactionReceipt" => Ok(serde_json::json!({
                "transactionHash": params[0],
                "transactionIndex": "0x0",
                "blockHash": B256::repeat_byte(0x0b),
                "blockNumber": "0x2",
                "from": Address::repeat_byte(0x0f),
                "to": VERIFIER,
                "cumulativeGasUsed": "0x5208",
                "gasUsed": "0x5208",
                "effectiveGasPrice": "0x3b9aca01",
                "contractAddress": null,
                "logs": [],
                "logsBloom": format!("0x{}", "00".repeat(256)),
                "type": "0x2",
                "status": match chain { Chain::MinedReverted => "0x0", _ => "0x1" },
            })),
            "eth_blockNumber" => Ok(serde_json::json!("0x2")),
            other => unserved(other),
        })
        .await
    }

    fn submit_config(rpc_url: String) -> SubmitterConfig {
        SubmitterConfig {
            verifier_address: VERIFIER,
            private_key: SIGNING_KEY.to_string(),
            ..live_config(rpc_url)
        }
    }

    /// The canonical batch, executed, as the prover hands it to the submitter.
    fn proved_canonical_batch() -> ProveResult {
        let input = figaro_prove_test::build_canonical_batch_input();
        let (pv, positions, events, post_state) =
            figaro_kernel::kernel::apply_batch_with_state(&input)
                .expect("the canonical batch applies");
        ProveResult {
            public_values_bytes: pv.abi_encode(),
            public_values: pv,
            positions,
            events,
            proof_bytes: vec![0xAB; 7],
            operations_bytes: figaro_kernel::operation_stream::encode_operation_stream(
                &input.operations,
                &input.usage_claims,
            ),
            post_state,
        }
    }

    // The relay's one chain write: a transaction signed by the relay's key,
    // to the verifier, on the RPC's chain, carrying `settleBatch` with the
    // proof, the public values, the positions, the uses and the operation
    // stream the prover handed over; its hash is the one returned.
    #[tokio::test]
    async fn the_batch_is_sent_signed_to_the_verifier_with_the_proved_arguments() {
        use alloy::consensus::transaction::SignerRecoverable;
        use alloy::consensus::{Transaction, TxEnvelope};
        use alloy::eips::eip2718::Decodable2718;
        use alloy::sol_types::SolCall;

        let double = submit_double(Chain::Lands).await;
        let result = proved_canonical_batch();
        let hash = submit_batch(&submit_config(double.url.clone()), &result, u64::MAX)
            .await
            .expect("the batch lands");

        let sent = double.calls_to("eth_sendRawTransaction");
        assert_eq!(sent.len(), 1, "one transaction is sent");
        let raw = alloy::primitives::hex::decode(sent[0][0].as_str().unwrap()).unwrap();
        assert_eq!(
            hash,
            alloy::primitives::keccak256(&raw),
            "the returned hash is the sent transaction's"
        );
        let tx = TxEnvelope::decode_2718(&mut raw.as_slice()).expect("a signed transaction");
        let relay: PrivateKeySigner = SIGNING_KEY.parse().unwrap();
        assert_eq!(
            tx.recover_signer().unwrap(),
            relay.address(),
            "signed by the relay's key"
        );
        assert_eq!(tx.to(), Some(VERIFIER), "sent to the verifier");
        assert_eq!(tx.chain_id(), Some(31337), "on the RPC's chain");
        let call = IFigaroBatchVerifier::settleBatchCall::abi_decode(tx.input())
            .expect("a settleBatch call");
        assert_eq!(call.proof.as_ref(), result.proof_bytes.as_slice());
        assert_eq!(
            call.publicValues.as_ref(),
            result.public_values_bytes.as_slice()
        );
        assert_eq!(call.operations.as_ref(), result.operations_bytes.as_slice());
        assert_eq!(
            call.positions
                .iter()
                .map(|p| (p.token, p.user, p.deposit, p.payout))
                .collect::<Vec<_>>(),
            result
                .positions
                .iter()
                .map(|p| (p.token, p.user, p.deposit, p.payout))
                .collect::<Vec<_>>()
        );
        assert_eq!(
            call.events.attestations.len(),
            result.events.attestations.len()
        );
        assert_eq!(
            call.usage.provenanceLeaf,
            figaro_kernel::kernel::PROVENANCE_LEAF_KEY
        );
        assert_eq!(call.usage.uses.len(), result.events.uses.len());
    }

    // A transaction mined but reverted is a deterministic failure, never a
    // success: the chain's root did not move, so the mirror must not advance.
    #[tokio::test]
    async fn a_mined_but_reverted_batch_is_a_deterministic_failure() {
        let double = submit_double(Chain::MinedReverted).await;
        let err = submit_batch(
            &submit_config(double.url.clone()),
            &proved_canonical_batch(),
            u64::MAX,
        )
        .await
        .unwrap_err();
        assert!(err.deterministic, "{}", err.message);
        assert!(err.message.contains("REVERTED"), "{}", err.message);
    }

    // A revert at the send path is the chain's evaluated refusal:
    // deterministic, and nothing is sent. Transport trouble is transient.
    // Neither text carries the RPC's URL.
    #[tokio::test]
    async fn a_send_path_revert_is_deterministic_and_transport_trouble_is_not() {
        let double = submit_double(Chain::RefusesAtEstimate).await;
        let err = submit_batch(
            &submit_config(double.url.clone()),
            &proved_canonical_batch(),
            u64::MAX,
        )
        .await
        .unwrap_err();
        assert!(err.deterministic, "{}", err.message);
        assert!(
            double.calls_to("eth_sendRawTransaction").is_empty(),
            "nothing is sent"
        );
        assert!(!err.message.contains(&double.url), "{}", err.message);

        let err = submit_batch(
            &submit_config("http://127.0.0.1:1/v2/SECRETKEY".to_string()),
            &proved_canonical_batch(),
            u64::MAX,
        )
        .await
        .unwrap_err();
        assert!(!err.deterministic, "{}", err.message);
        assert!(
            err.message.starts_with("tx submission failed"),
            "{}",
            err.message
        );
        assert!(
            !err.message.contains("SECRETKEY") && !err.message.contains("127.0.0.1"),
            "{}",
            err.message
        );
    }

    // ── A revert that names nobody: isolation by splitting ────────────

    /// A root commit of its own process, the canonical order's with `salt`,
    /// signed by both parties: commits of distinct salts apply together.
    fn signed_root_commit(salt: u64) -> KernelOp {
        let KernelOp::Commit { commitment, .. } =
            figaro_prove_test::build_canonical_batch_input().operations[0].clone()
        else {
            panic!("the canonical batch opens with a commit")
        };
        figaro_prove_test::signed_commit_of(&Commitment {
            salt: U256::from(salt),
            ..commitment
        })
    }

    fn salt_of(op: &KernelOp) -> u64 {
        match op {
            KernelOp::Commit { commitment, .. } => commitment.salt.to::<u64>(),
            other => panic!("a commit, got {other:?}"),
        }
    }

    fn landed_receipt(hash: &serde_json::Value, status: bool) -> serde_json::Value {
        serde_json::json!({
            "transactionHash": hash,
            "transactionIndex": "0x0",
            "blockHash": B256::repeat_byte(0x0b),
            "blockNumber": "0x2",
            "from": Address::repeat_byte(0x0f),
            "to": VERIFIER,
            "cumulativeGasUsed": "0x5208",
            "gasUsed": "0x5208",
            "effectiveGasPrice": "0x3b9aca01",
            "contractAddress": null,
            "logs": [],
            "logsBloom": format!("0x{}", "00".repeat(256)),
            "type": "0x2",
            "status": if status { "0x1" } else { "0x0" },
        })
    }

    /// The answers a signed send needs besides the estimate and the receipt.
    fn send_answers(method: &str, params: &serde_json::Value) -> Option<crate::rpc_double::Answer> {
        match method {
            "eth_chainId" => Some(Ok(serde_json::json!("0x7a69"))),
            "eth_getTransactionCount" => Some(Ok(serde_json::json!("0x0"))),
            "eth_feeHistory" => Some(Ok(serde_json::json!({
                "oldestBlock": "0x1",
                "baseFeePerGas": ["0x3b9aca00", "0x3b9aca00"],
                "gasUsedRatio": [0.5],
                "reward": [["0x1"]],
            }))),
            "eth_sendRawTransaction" => {
                let raw = alloy::primitives::hex::decode(params[0].as_str().unwrap()).unwrap();
                Some(Ok(serde_json::json!(alloy::primitives::keccak256(&raw))))
            }
            "eth_blockNumber" => Some(Ok(serde_json::json!("0x2"))),
            _ => None,
        }
    }

    /// What the tick double's chain holds: the verifier's root, which a
    /// landed `settleBatch` call moves to its new root; the latest block's
    /// clock; the salts whose commit reverts any `settleBatch` call it rides
    /// in; and how many more `settleBatch` calls the verifier refuses whatever they carry.
    struct TickChain {
        root: B256,
        timestamp: u64,
        offenders: Vec<u64>,
        refuse_next: usize,
    }

    /// The latest block the doubles answer: its time is `timestamp`, its
    /// gas limit 30,000,000.
    fn block_at(timestamp: u64) -> serde_json::Value {
        serde_json::json!({
            "hash": B256::repeat_byte(0x0b),
            "parentHash": B256::ZERO,
            "sha3Uncles": B256::ZERO,
            "miner": Address::ZERO,
            "stateRoot": B256::ZERO,
            "transactionsRoot": B256::ZERO,
            "receiptsRoot": B256::ZERO,
            "logsBloom": format!("0x{}", "00".repeat(256)),
            "difficulty": "0x0",
            "number": "0x2",
            "gasLimit": format!("0x{:x}", 30_000_000u64),
            "gasUsed": "0x0",
            "timestamp": format!("0x{timestamp:x}"),
            "extraData": "0x",
            "mixHash": B256::ZERO,
            "nonce": "0x0000000000000000",
            "baseFeePerGas": "0x3b9aca00",
            "uncles": [],
            "transactions": [],
        })
    }

    /// A chain double for `batch_loop::tick`, the relay's batch loop: the
    /// verifier's root, the latest block, the counter's period (none open,
    /// so no claim is drained here), and the `settleBatch` send. A refused
    /// `settleBatch` call is refused at the estimate, naming nobody: a
    /// reason no re-read names. Every other lands, and moves the root to the
    /// new root its public values carry.
    async fn tick_double(
        chain: std::sync::Arc<std::sync::Mutex<TickChain>>,
    ) -> crate::rpc_double::RpcDouble {
        use crate::rpc_double::{call_of, hex_value, reverted, serve, unserved};
        use alloy::sol_types::{SolCall, SolValue};
        serve(move |method, params| match method {
            "eth_call" => {
                let (_, input) = call_of(params);
                let selector: [u8; 4] = input[..4].try_into().unwrap();
                if selector == IFigaroBatchVerifier::stateRootCall::SELECTOR {
                    Ok(hex_value(&chain.lock().unwrap().root.abi_encode()))
                } else if selector == IUsageCounter::currentPeriodCall::SELECTOR {
                    reverted()
                } else {
                    panic!("unexpected eth_call {selector:?}")
                }
            }
            "eth_getBlockByNumber" => Ok(block_at(chain.lock().unwrap().timestamp)),
            "eth_estimateGas" => {
                let (_, input) = call_of(params);
                let call = IFigaroBatchVerifier::settleBatchCall::abi_decode(&input)
                    .expect("a settleBatch call");
                let (ops, _, _) =
                    figaro_kernel::operation_stream::decode_operation_stream(&call.operations)
                        .unwrap();
                let mut chain = chain.lock().unwrap();
                if chain.refuse_next > 0 {
                    chain.refuse_next -= 1;
                    reverted()
                } else if ops.iter().any(|op| chain.offenders.contains(&salt_of(op))) {
                    reverted()
                } else {
                    Ok(serde_json::json!("0x100000"))
                }
            }
            "eth_sendRawTransaction" => {
                use alloy::consensus::{Transaction, TxEnvelope};
                use alloy::eips::eip2718::Decodable2718;
                let raw = alloy::primitives::hex::decode(params[0].as_str().unwrap()).unwrap();
                let tx = TxEnvelope::decode_2718(&mut raw.as_slice()).unwrap();
                let call = IFigaroBatchVerifier::settleBatchCall::abi_decode(tx.input())
                    .expect("a settleBatch call");
                let pv = figaro_kernel::types::PublicValues::abi_decode(&call.publicValues)
                    .expect("public values");
                chain.lock().unwrap().root = pv.new_state_root;
                Ok(serde_json::json!(alloy::primitives::keccak256(&raw)))
            }
            "eth_getTransactionReceipt" => Ok(landed_receipt(&params[0], true)),
            other => send_answers(other, params).unwrap_or_else(|| unserved(other)),
        })
        .await
    }

    /// The prover a test's tick runs: the batch executed, as the mirror runs
    /// it, with a proof the double's verifier takes as it is.
    fn executed(
        batch: &figaro_kernel::types::BatchInput,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<ProveResult, String>> + Send + '_>>
    {
        Box::pin(async move {
            let (pv, positions, events, post_state) =
                figaro_kernel::kernel::apply_batch_with_state(batch)
                    .map_err(|e| format!("kernel execution failed: {e}"))?;
            Ok(ProveResult {
                public_values_bytes: pv.abi_encode(),
                public_values: pv,
                positions,
                events,
                proof_bytes: vec![0xAB; 7],
                operations_bytes: figaro_kernel::operation_stream::encode_operation_stream(
                    &batch.operations,
                    &batch.usage_claims,
                ),
                post_state,
            })
        })
    }

    /// The relay over `mempool`, against the double at `rpc_url`, on the
    /// genesis state, with the test prover.
    async fn relay_on(
        mempool: &crate::mempool::Mempool,
        rpc_url: String,
    ) -> crate::batch_loop::Relay {
        let config = crate::assembler::AssemblerConfig {
            max_ops: 100,
            settle_gas_cap: 16_000_000,
            settle_gas_cap_checked: false,
            interval_secs: 1,
        };
        let (state_store, _) = crate::state::StateStore::open(None).await.unwrap();
        crate::batch_loop::Relay {
            mempool: mempool.clone(),
            state_mirror: crate::state::StateMirror::genesis(),
            state_store,
            batch_count: Default::default(),
            failures: crate::api::FailureLog::default(),
            config,
            submitter_config: submit_config(rpc_url),
            funding: None,
            chain_id: figaro_prove_test::CHAIN_ID,
            verifying_contract: figaro_prove_test::CORE,
            prove: executed,
        }
    }

    /// The chain double's state, starting at the genesis root.
    fn tick_chain(
        timestamp: u64,
        offenders: Vec<u64>,
        refuse_next: usize,
    ) -> std::sync::Arc<std::sync::Mutex<TickChain>> {
        std::sync::Arc::new(std::sync::Mutex::new(TickChain {
            root: figaro_kernel::state::KernelState::default().compute_root(),
            timestamp,
            offenders,
            refuse_next,
        }))
    }

    /// The salts of every commit the double's verifier took, sorted.
    fn landed_salts(double: &crate::rpc_double::RpcDouble) -> Vec<u64> {
        use alloy::consensus::{Transaction, TxEnvelope};
        use alloy::eips::eip2718::Decodable2718;
        use alloy::sol_types::SolCall;
        let mut landed: Vec<u64> = double
            .calls_to("eth_sendRawTransaction")
            .iter()
            .flat_map(|p| {
                let raw = alloy::primitives::hex::decode(p[0].as_str().unwrap()).unwrap();
                let tx = TxEnvelope::decode_2718(&mut raw.as_slice()).unwrap();
                let call = IFigaroBatchVerifier::settleBatchCall::abi_decode(tx.input()).unwrap();
                let (ops, _, _) =
                    figaro_kernel::operation_stream::decode_operation_stream(&call.operations)
                        .unwrap();
                ops.iter().map(salt_of).collect::<Vec<_>>()
            })
            .collect();
        landed.sort_unstable();
        landed
    }

    /// The relay's batch loop, `batch_loop::tick`, run until its mempool is
    /// empty. Returns the number of `settleBatch` calls tried (each is
    /// estimated once).
    async fn tick_until_empty(
        relay: &crate::batch_loop::Relay,
        double: &crate::rpc_double::RpcDouble,
    ) -> usize {
        let mut memory = crate::batch_loop::TickMemory::new(&relay.config);
        let mut ticks = 0;
        while relay.mempool.len().await > 0 {
            ticks += 1;
            assert!(ticks <= 200, "the isolation ends");
            crate::batch_loop::tick(relay, &mut memory)
                .await
                .expect("the relay runs");
        }
        double.calls_to("eth_estimateGas").len()
    }

    async fn queued(salts: impl IntoIterator<Item = u64>) -> crate::mempool::Mempool {
        let mempool =
            crate::mempool::Mempool::new(figaro_prove_test::CHAIN_ID, figaro_prove_test::CORE);
        for salt in salts {
            mempool
                .submit(signed_root_commit(salt))
                .await
                .expect("admitted");
        }
        mempool
    }

    // The blind audit's finding: a batch the chain refuses naming nobody
    // was dead-lettered whole, so one operation that reverts sank every
    // honest operation beside it. Every honest operation lands, and the
    // offender alone is dead-lettered, with the reason.
    #[tokio::test]
    async fn an_unnamed_revert_dead_letters_the_offender_alone_and_every_honest_operation_lands() {
        let double = tick_double(tick_chain(1000, vec![105], 0)).await;
        let mempool = queued(100..110).await;
        let relay = relay_on(&mempool, double.url.clone()).await;
        let tries = tick_until_empty(&relay, &double).await;
        assert_eq!(
            landed_salts(&double),
            (100..110).filter(|s| *s != 105).collect::<Vec<_>>(),
            "every honest operation lands"
        );
        let (dead, why) = relay.failures.snapshot().await;
        assert_eq!(dead, 1, "the offender alone is dead-lettered");
        let why = why.unwrap();
        assert!(why.contains("alone"), "{why}");
        // One offender among ten: the batch, then two halves at each of the
        // ⌈log2 10⌉ = 4 levels at most — never more than 9 `settleBatch` calls.
        assert!(tries <= 9, "{tries} settles");
        assert_eq!(mempool.len().await, 0, "nothing is left waiting");
    }

    // Every operation reverts alone: each is dead-lettered alone, with the
    // reason that it reverted alone, none by the split budget, which a batch
    // of four never exhausts.
    #[tokio::test]
    async fn a_batch_whose_every_operation_reverts_dead_letters_each_alone_under_the_cap() {
        let double = tick_double(tick_chain(1000, vec![1, 2, 3, 4], 0)).await;
        let mempool = queued(1..=4).await;
        let relay = relay_on(&mempool, double.url.clone()).await;
        let tries = tick_until_empty(&relay, &double).await;
        assert!(landed_salts(&double).is_empty());
        let (dead, why) = relay.failures.snapshot().await;
        assert_eq!(dead, 4, "each dead-lettered once");
        let why = why.unwrap();
        assert!(
            why.contains("alone") && !why.contains("split budget"),
            "{why}"
        );
        assert_eq!(tries, 7, "the batch, two halves, four singles");
    }

    // The chain refuses a batch of four root commits naming nobody, at a
    // clock every deadline still admits. By the time each half is drained
    // alone, the chain's clock has passed one commit's deadline. Batch
    // formation refuses that commit for good against the landed state
    // (`DeadlineExpired`), so it is dead-lettered alone, and the three
    // others land.
    #[tokio::test]
    async fn a_commit_whose_deadline_passes_during_the_isolation_is_dropped_alone_and_the_rest_land(
    ) {
        let KernelOp::Commit { commitment, .. } =
            figaro_prove_test::build_canonical_batch_input().operations[0].clone()
        else {
            panic!("the canonical batch opens with a commit")
        };
        // Four root commits, each opening a process of its own. Commit 3's
        // deadline is 1200; the others' is 5000.
        let mempool =
            crate::mempool::Mempool::new(figaro_prove_test::CHAIN_ID, figaro_prove_test::CORE);
        for (salt, deadline) in [(1u64, 5000u64), (2, 5000), (3, 1200), (4, 5000)] {
            mempool
                .submit(figaro_prove_test::signed_commit_of(&Commitment {
                    salt: U256::from(salt),
                    commit_deadline: U256::from(deadline),
                    ..commitment.clone()
                }))
                .await
                .expect("admitted");
        }
        let chain = tick_chain(1000, vec![], 1);
        let double = tick_double(chain.clone()).await;
        let relay = relay_on(&mempool, double.url.clone()).await;
        let mut memory = crate::batch_loop::TickMemory::new(&relay.config);

        // At 1000 every commit applies; the chain refuses the batch naming
        // nobody, and the relay isolates it rather than re-sending it.
        crate::batch_loop::tick(&relay, &mut memory).await.unwrap();
        assert_eq!(double.calls_to("eth_estimateGas").len(), 1);
        assert!(landed_salts(&double).is_empty());
        assert_eq!(
            relay.failures.snapshot().await.0,
            0,
            "split, none dead-lettered"
        );
        assert_eq!(mempool.len().await, 4);

        // At 1500 each set is drained alone, formed against what has landed,
        // and landed.
        chain.lock().unwrap().timestamp = 1500;
        tick_until_empty(&relay, &double).await;
        assert_eq!(
            landed_salts(&double),
            vec![1, 2, 4],
            "every other commit lands"
        );
        let (dead, why) = relay.failures.snapshot().await;
        assert_eq!(dead, 1, "{why:?}");
        let why = why.unwrap();
        assert!(why.contains("DeadlineExpired"), "{why}");
        assert_eq!(mempool.len().await, 0, "nothing waits");
        assert_eq!(
            relay.state_mirror.snapshot().await.processes.len(),
            3,
            "three processes opened"
        );
    }

    // Each operation the isolation dead-letters is named by the id `/submit`
    // acknowledged, with its own reason: a reader of the failure log
    // reads each dropped operation beside the reason for it.
    #[tokio::test]
    async fn each_operation_dead_lettered_by_the_isolation_is_named_with_its_own_reason() {
        let double = tick_double(tick_chain(1000, vec![1, 2, 3, 4], 0)).await;
        let mempool =
            crate::mempool::Mempool::new(figaro_prove_test::CHAIN_ID, figaro_prove_test::CORE);
        let mut ids = Vec::new();
        for salt in 1..=4 {
            ids.push(
                mempool
                    .submit(signed_root_commit(salt))
                    .await
                    .expect("admitted")
                    .id,
            );
        }
        let relay = relay_on(&mempool, double.url.clone()).await;
        tick_until_empty(&relay, &double).await;
        let dropped = relay.failures.dropped_ops().await;
        let mut named: Vec<u64> = dropped.iter().map(|(id, _)| *id).collect();
        named.sort_unstable();
        assert_eq!(named, ids, "every operation, each once: {dropped:?}");
        for (id, why) in &dropped {
            assert!(why.contains("alone"), "operation {id}: {why}");
        }
    }

    // The tick reads the counter's period a second time after the
    // pre-filter's read. A node that answers the pre-filter and then fails
    // says nothing of the period: the claim waits for the next tick, and is
    // never dropped as if no counter were configured or accrual had closed.
    #[tokio::test]
    async fn a_period_read_that_fails_in_the_tick_requeues_the_claims_and_drops_none() {
        use crate::rpc_double::{call_of, hex_value, serve, unserved};
        use alloy::sol_types::{SolCall, SolValue};
        let chain = attributed_chain();
        let period_reads = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let reads = period_reads.clone();
        let root = figaro_kernel::state::KernelState::default().compute_root();
        // The tick's node: the verifier's root and the latest block, the
        // period open at the first read and unanswered at the second; every
        // other read is the counter double's.
        let node = serve(move |method, params| match method {
            "eth_getBlockByNumber" => Ok(block_at(NOW)),
            "eth_call" => {
                let (_, input) = call_of(params);
                let selector: [u8; 4] = input[..4].try_into().unwrap();
                if selector == IFigaroBatchVerifier::stateRootCall::SELECTOR {
                    return Ok(hex_value(&root.abi_encode()));
                }
                if selector == IUsageCounter::currentPeriodCall::SELECTOR
                    && reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst) > 0
                {
                    return Err((-32000, "header not found".to_string()));
                }
                counter_call(&chain, params)
            }
            other => unserved(other),
        })
        .await;
        let mempool =
            crate::mempool::Mempool::new(figaro_prove_test::CHAIN_ID, figaro_prove_test::CORE);
        mempool
            .submit_usage_claim(seller_claim(order_of(S1, PROCESS, 1)))
            .await
            .expect("admitted");
        let relay = relay_on(&mempool, node.url.clone()).await;
        let mut memory = crate::batch_loop::TickMemory::new(&relay.config);
        crate::batch_loop::tick(&relay, &mut memory).await.unwrap();

        assert_eq!(
            period_reads.load(std::sync::atomic::Ordering::SeqCst),
            2,
            "the pre-filter's read, then the tick's"
        );
        assert_eq!(
            relay.failures.claims_snapshot().await,
            (0, None),
            "no claim is dropped for a read that failed"
        );
        assert_eq!(mempool.usage_len().await, 1, "the claim waits");
    }

    // The reads the tick and the startup make of the chain: the latest
    // block's time and gas limit, the verifier's root and the guest key it
    // pins. Each is the node's answer, read from the verifier for the last
    // two; a node that refuses gives an error naming the read, with no URL.
    #[tokio::test]
    async fn the_chain_reads_are_the_node_s_answers_and_a_refusal_names_the_read() {
        use crate::rpc_double::{call_of, hex_value, serve, unserved};
        use alloy::sol_types::{SolCall, SolValue};
        let root = B256::repeat_byte(0x5a);
        let vkey = B256::repeat_byte(0x7c);
        let node = serve(move |method, params| match method {
            "eth_getBlockByNumber" => Ok(block_at(1234)),
            "eth_call" => {
                let (to, input) = call_of(params);
                assert_eq!(to, VERIFIER, "both are the verifier's");
                let selector: [u8; 4] = input[..4].try_into().unwrap();
                if selector == IFigaroBatchVerifier::stateRootCall::SELECTOR {
                    Ok(hex_value(&root.abi_encode()))
                } else if selector == IFigaroBatchVerifier::programVKeyCall::SELECTOR {
                    Ok(hex_value(&vkey.abi_encode()))
                } else {
                    unserved("this eth_call")
                }
            }
            other => unserved(other),
        })
        .await;
        assert_eq!(read_chain_timestamp(&node.url).await, Ok(1234));
        assert_eq!(read_block_gas_limit(&node.url).await, Ok(30_000_000));
        assert_eq!(read_state_root(&node.url, VERIFIER).await, Ok(root));
        assert_eq!(read_program_vkey(&node.url, VERIFIER).await, Ok(vkey));

        let refusing = serve(|_, _| Err((-32000, "header not found".to_string()))).await;
        let url = refusing.url.clone();
        for (why, read) in [
            (
                read_chain_timestamp(&url).await.unwrap_err(),
                "latest block read failed: ",
            ),
            (
                read_block_gas_limit(&url).await.unwrap_err(),
                "latest block read failed: ",
            ),
            (
                read_state_root(&url, VERIFIER).await.unwrap_err(),
                "stateRoot() call failed: ",
            ),
            (
                read_program_vkey(&url, VERIFIER).await.unwrap_err(),
                "programVKey() call failed: ",
            ),
        ] {
            assert!(
                why.starts_with(read) && why.contains("header not found"),
                "{why}"
            );
            assert!(!why.contains("127.0.0.1"), "no URL in the reason: {why}");
        }

        let blockless = serve(|method, _| match method {
            "eth_getBlockByNumber" => Ok(serde_json::Value::Null),
            other => unserved(other),
        })
        .await;
        assert_eq!(
            read_chain_timestamp(&blockless.url).await,
            Err("the node returned no latest block".to_string())
        );
    }

    // ── The `settleBatch` call's gas headroom ─────────────────────────────────────

    /// A chain double whose `settleBatch` call costs `inclusion` gas when it is mined,
    /// though the node estimates `estimate`: a party's wallet code that costs
    /// more at inclusion than at the estimate. The receipt lands iff the
    /// transaction's gas limit covers the inclusion cost. On chain, below it
    /// the code runs out of gas and the verifier reverts the whole batch,
    /// where a limit that covers the code lets it answer — the verifier's
    /// half, tested on the Forge side
    /// (`FigaroBatchVerifierTest.test_settleBatch_walletCodeAttestation_gasStarvationProbe`).
    async fn rising_cost_double(
        estimate: u64,
        inclusion: u64,
    ) -> (
        crate::rpc_double::RpcDouble,
        std::sync::Arc<std::sync::Mutex<u64>>,
    ) {
        use crate::rpc_double::{serve, unserved};
        let sent_limit = std::sync::Arc::new(std::sync::Mutex::new(0u64));
        let seen = sent_limit.clone();
        let double = serve(move |method, params| match method {
            "eth_estimateGas" => Ok(serde_json::json!(format!("0x{estimate:x}"))),
            "eth_sendRawTransaction" => {
                use alloy::consensus::{Transaction, TxEnvelope};
                use alloy::eips::eip2718::Decodable2718;
                let raw = alloy::primitives::hex::decode(params[0].as_str().unwrap()).unwrap();
                let tx = TxEnvelope::decode_2718(&mut raw.as_slice()).unwrap();
                *seen.lock().unwrap() = tx.gas_limit();
                Ok(serde_json::json!(alloy::primitives::keccak256(&raw)))
            }
            "eth_getTransactionReceipt" => Ok(landed_receipt(
                &params[0],
                *seen.lock().unwrap() >= inclusion,
            )),
            other => send_answers(other, params).unwrap_or_else(|| unserved(other)),
        })
        .await;
        (double, sent_limit)
    }

    // A `settleBatch` call whose wallet code costs an eighth more at inclusion than at
    // the estimate lands: the relay sends it with headroom over the estimate.
    #[tokio::test]
    async fn a_settle_whose_code_cost_rises_after_the_estimate_lands() {
        let estimate = 1_000_000;
        let (double, limit) = rising_cost_double(estimate, estimate + estimate / 8).await;
        let landed = submit_batch(
            &submit_config(double.url.clone()),
            &proved_canonical_batch(),
            16_777_216,
        )
        .await;
        assert!(
            landed.is_ok(),
            "{:?} under a limit of {}",
            landed.err(),
            limit.lock().unwrap()
        );
        assert!(
            *limit.lock().unwrap() > estimate,
            "the limit carries headroom over the estimate"
        );
    }

    // The headroom never takes the limit above the ceiling the relay plans
    // the batch against.
    #[tokio::test]
    async fn the_settles_headroom_stops_at_the_planned_ceiling() {
        let estimate = 1_000_000;
        let (double, limit) = rising_cost_double(estimate, estimate).await;
        submit_batch(
            &submit_config(double.url.clone()),
            &proved_canonical_batch(),
            estimate + 1_000,
        )
        .await
        .unwrap();
        assert_eq!(
            *limit.lock().unwrap(),
            estimate + 1_000,
            "capped at the ceiling"
        );
    }

    // A party's wallet code can answer the relay's check cheaply and cost
    // far more in the node's estimate. A `settleBatch` call whose estimate
    // exceeds the ceiling the batch was planned against is refused before
    // anything is sent, as a deterministic refusal naming nobody: the relay
    // never pays past its plan, and the refusal goes to the arm that
    // dead-letters the batch's wallet-code operations alone. Since the
    // ceiling never passes the tick's budget, an estimate above the most the
    // node takes for one transaction meets this same refusal whenever the
    // budget is that most: the node's refusal of the send, which is not a
    // revert, is never reached.
    #[tokio::test]
    async fn a_settle_whose_estimate_exceeds_the_planned_ceiling_is_refused_unsent_and_deterministic(
    ) {
        let estimate = 1_000_000;
        let (double, _) = rising_cost_double(estimate, estimate).await;
        let err = submit_batch(
            &submit_config(double.url.clone()),
            &proved_canonical_batch(),
            estimate - 1_000,
        )
        .await
        .unwrap_err();
        assert!(err.deterministic, "{}", err.message);
        assert!(
            err.message.contains("exceeds the planned ceiling"),
            "{}",
            err.message
        );
        assert!(
            double.calls_to("eth_sendRawTransaction").is_empty(),
            "nothing is sent"
        );
    }

    // A party's wallet code, or a token's transfer, is forwarded all the gas
    // left and can burn it and still answer yes; the node's estimate carries
    // what it burns. Whatever it burns, the relay either sends nothing or
    // sends a gas limit within the batch's own ceiling, read from the batch
    // it sends: never the tick's whole budget.
    #[tokio::test]
    async fn a_batch_whose_code_burns_the_forwarded_gas_costs_the_relay_no_more_than_its_own_ceiling(
    ) {
        let result = proved_canonical_batch();
        let planned = planned_settle_gas(&result).unwrap();
        let budget = crate::gas::DEFAULT_SETTLE_GAS_CAP;
        let ceiling = crate::gas::settle_ceiling(planned, result.positions.len(), budget);
        assert!(
            ceiling < budget / 2,
            "the canonical batch's own ceiling ({ceiling}) is well under the tick's budget"
        );
        // Both arms below must run: a change that sent every case, or refused
        // every case, would otherwise pass unseen.
        let (mut sent_within, mut refused) = (0, 0);
        for burned in [0, planned / 4, planned, 4_000_000, budget - planned] {
            let estimate = planned + burned;
            let (double, limit) = rising_cost_double(estimate, estimate).await;
            let outcome = submit_batch(&submit_config(double.url.clone()), &result, budget).await;
            let sent = double.calls_to("eth_sendRawTransaction");
            match outcome {
                Ok(_) => {
                    let limit = *limit.lock().unwrap();
                    assert!(
                        limit <= ceiling,
                        "burning {burned}: sent with a limit of {limit}, past the batch's ceiling of {ceiling}"
                    );
                    sent_within += 1;
                }
                Err(err) => {
                    assert!(err.deterministic, "{}", err.message);
                    assert!(
                        err.message.contains("exceeds the planned ceiling"),
                        "{}",
                        err.message
                    );
                    assert!(sent.is_empty(), "burning {burned}: nothing is sent");
                    assert!(
                        estimate > ceiling,
                        "burning {burned}: refused within the ceiling"
                    );
                    refused += 1;
                }
            }
        }
        assert!(sent_within > 0, "no case was sent");
        assert!(refused > 0, "no case was refused");
    }

    // ── The floor a batch's uses put under its gas limit ─────────────────────

    // The verifier reverts a batch whose call to the counter ran out of the
    // gas it was handed (`AccrualStarvedOfGas`). The node's estimate is the
    // lowest gas at which the call does not revert, and a limit near it can
    // starve the counter at inclusion. A batch that carries uses is therefore
    // sent with at least its own plan, which counts `SETTLE_GAS_PER_USE` for
    // each use: here the batch lands only at the plan's gas, and the estimate
    // is half of it.
    #[tokio::test]
    async fn a_batch_with_uses_is_sent_with_at_least_its_plan_when_the_estimate_is_lower() {
        let result = proved_canonical_batch();
        assert!(
            !result.events.uses.is_empty(),
            "the canonical batch carries a use"
        );
        let planned = planned_settle_gas(&result).unwrap();
        let budget = crate::gas::DEFAULT_SETTLE_GAS_CAP;
        let ceiling = crate::gas::settle_ceiling(planned, result.positions.len(), budget);
        let estimate = planned / 2;
        let (double, limit) = rising_cost_double(estimate, planned).await;
        let landed = submit_batch(&submit_config(double.url.clone()), &result, budget).await;
        assert!(landed.is_ok(), "{:?}", landed.err());
        let limit = *limit.lock().unwrap();
        assert!(
            limit >= planned,
            "sent with {limit}, under the plan of {planned}"
        );
        assert!(
            limit <= ceiling,
            "sent with {limit}, past the ceiling of {ceiling}"
        );
    }

    // A batch with no use keeps the rule it had: the estimate with its
    // headroom, capped at the ceiling.
    #[tokio::test]
    async fn a_batch_with_no_use_is_sent_at_its_estimate_with_headroom() {
        let mut result = proved_canonical_batch();
        result.events.uses.clear();
        let planned = planned_settle_gas(&result).unwrap();
        let budget = crate::gas::DEFAULT_SETTLE_GAS_CAP;
        let ceiling = crate::gas::settle_ceiling(planned, result.positions.len(), budget);
        // A quarter over an estimate of 400,000 is 100,000: the limit is
        // 500,000, under the batch's ceiling.
        let estimate = 400_000;
        assert!(
            ceiling > 500_000,
            "the ceiling ({ceiling}) does not cut the headroom"
        );
        let (double, limit) = rising_cost_double(estimate, estimate).await;
        submit_batch(&submit_config(double.url.clone()), &result, budget)
            .await
            .unwrap();
        assert_eq!(
            *limit.lock().unwrap(),
            500_000,
            "the estimate with its headroom, as before"
        );
    }

    // The floor never takes the limit past the batch's ceiling: under a
    // budget below the plan, a batch with uses is sent at the ceiling.
    #[tokio::test]
    async fn a_batch_with_uses_never_sends_past_its_ceiling() {
        let result = proved_canonical_batch();
        let planned = planned_settle_gas(&result).unwrap();
        let budget = planned / 2;
        let ceiling = crate::gas::settle_ceiling(planned, result.positions.len(), budget);
        assert!(
            ceiling < planned,
            "the budget holds the ceiling under the plan"
        );
        let estimate = ceiling / 2;
        let (double, limit) = rising_cost_double(estimate, estimate).await;
        submit_batch(&submit_config(double.url.clone()), &result, budget)
            .await
            .unwrap();
        assert_eq!(*limit.lock().unwrap(), ceiling, "capped at the ceiling");
    }

    // The margin is for the parties' token: a batch in a token whose
    // transfer costs twice what a position is planned at lands, its send
    // carrying the whole headroom over the estimate.
    #[tokio::test]
    async fn a_batch_in_a_token_costing_twice_the_planned_transfer_lands() {
        let result = proved_canonical_batch();
        let planned = planned_settle_gas(&result).unwrap();

        let estimate =
            planned + result.positions.len() as u64 * crate::gas::SETTLE_GAS_PER_POSITION;
        let (double, limit) = rising_cost_double(estimate, estimate).await;
        let landed = submit_batch(
            &submit_config(double.url.clone()),
            &result,
            crate::gas::DEFAULT_SETTLE_GAS_CAP,
        )
        .await;
        assert!(landed.is_ok(), "{:?}", landed.err());
        // The canonical batch's plan, 1,437,790, is pinned as the relay
        // reads it (the sum worked in the integration test
        // `the_canonical_batch_is_planned_from_its_own_execution_and_fits_a_block`,
        // here with a 7-byte proof and the stream's entries counted). Worked
        // by hand from it: one more planned transfer for each of its two
        // positions, 2 × 120,000, makes the estimate 1,677,790; a quarter
        // over it, 1,677,790 / 100 × 25 = 419,425 in whole hundredths, gives
        // the limit 2,097,215.
        assert_eq!(planned, 1_437_790, "the canonical batch's plan");
        assert_eq!(estimate, 1_677_790);
        assert_eq!(
            *limit.lock().unwrap(),
            2_097_215,
            "the headroom over the estimate is whole"
        );
    }

    // The plan the submit reads from a proved batch is the plan the tick
    // cut it by: the same items, counted from the operations themselves.
    #[test]
    fn a_proved_batchs_plan_is_the_one_its_items_give() {
        let result = proved_canonical_batch();
        let input = figaro_prove_test::build_canonical_batch_input();
        let calldata = settle_calldata(
            &result.positions,
            &result.events,
            &result.public_values_bytes,
            result.proof_bytes.len(),
            &result.operations_bytes,
        );
        let items = crate::gas::SettleItems::of(&result.positions, &result.events).with_stream(
            result.operations_bytes.len(),
            &input.operations,
            input.usage_claims.len(),
        );
        assert_eq!(
            planned_settle_gas(&result).unwrap(),
            crate::gas::settle_gas_estimate(&calldata, items)
        );
    }
}

#[cfg(test)]
mod abi_drift_tests {
    //! The relay writes the contracts' interfaces by hand (`sol!` above);
    //! the repository tracks each contract's compiled ABI under `abi/`
    //! (`scripts/emit-abi-bundle.sh` writes it from the Foundry build). Every
    //! function the relay calls and every event it reads is held here to
    //! the tracked ABI: the selector or topic, and a function's return
    //! types, so a drift fails in `cargo test`, not on a chain. The two
    //! standard interfaces (`IERC20Funding`, ERC-20; `IERC1271WalletCode`,
    //! ERC-1271) are a token's and a wallet's, not this repository's, and
    //! have no tracked ABI.
    use super::*;
    use alloy::json_abi::JsonAbi;
    use alloy::sol_types::{SolCall, SolEvent, SolType};

    fn tracked(contract: &str) -> JsonAbi {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../abi")
            .join(format!("{contract}.json"));
        let text = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
        serde_json::from_str(&text).unwrap_or_else(|e| panic!("{contract}'s ABI: {e}"))
    }

    /// The relay's call `C` is `contract`'s function `name`: the same
    /// selector and the same return types.
    fn same_call<C: SolCall>(abi: &JsonAbi, contract: &str, name: &str) {
        let functions = abi
            .function(name)
            .unwrap_or_else(|| panic!("{contract} has no function {name}"));
        let f = functions
            .iter()
            .find(|f| f.selector() == C::SELECTOR)
            .unwrap_or_else(|| {
                panic!(
                    "{contract}.{name}: the relay calls {} and the tracked ABI has {:?}",
                    C::SIGNATURE,
                    functions.iter().map(|f| f.signature()).collect::<Vec<_>>()
                )
            });
        let outputs = format!(
            "({})",
            f.outputs
                .iter()
                .map(|p| p.selector_type().into_owned())
                .collect::<Vec<_>>()
                .join(",")
        );
        assert_eq!(
            <C::ReturnTuple<'_> as SolType>::SOL_NAME,
            outputs,
            "{contract}.{name}: the return types the relay decodes"
        );
    }

    /// The relay's event `E` is `contract`'s event `name`: the same topic.
    fn same_event<E: SolEvent>(abi: &JsonAbi, contract: &str, name: &str) {
        let events = abi
            .event(name)
            .unwrap_or_else(|| panic!("{contract} has no event {name}"));
        assert!(
            events.iter().any(|e| e.selector() == E::SIGNATURE_HASH),
            "{contract}.{name}: the relay reads {} and the tracked ABI has {:?}",
            E::SIGNATURE,
            events.iter().map(|e| e.signature()).collect::<Vec<_>>()
        );
    }

    #[test]
    fn the_relay_s_interfaces_are_the_tracked_abis() {
        let v = tracked("FigaroBatchVerifier");
        same_call::<IFigaroBatchVerifier::settleBatchCall>(
            &v,
            "FigaroBatchVerifier",
            "settleBatch",
        );
        same_call::<IFigaroBatchVerifier::stateRootCall>(&v, "FigaroBatchVerifier", "stateRoot");
        same_call::<IFigaroBatchVerifier::programVKeyCall>(
            &v,
            "FigaroBatchVerifier",
            "programVKey",
        );
        same_event::<IFigaroBatchVerifier::BatchSettled>(&v, "FigaroBatchVerifier", "BatchSettled");
        same_event::<IFigaroBatchVerifier::BatchOperations>(
            &v,
            "FigaroBatchVerifier",
            "BatchOperations",
        );

        let u = tracked("UsageCounter");
        same_call::<IUsageCounter::currentPeriodCall>(&u, "UsageCounter", "currentPeriod");
        same_call::<IUsageCounter::sellerCountedCall>(&u, "UsageCounter", "sellerCounted");
        same_call::<IUsageCounter::seasoningCall>(&u, "UsageCounter", "seasoning");
        same_call::<IUsageCounter::processUseCall>(&u, "UsageCounter", "processUse");
        same_call::<IUsageCounter::processDesignKindCall>(&u, "UsageCounter", "processDesignKind");

        let p = tracked("KeyRegistry");
        same_call::<IKeyRegistry::standingCall>(&p, "KeyRegistry", "standing");
        let m = tracked("MembersRegistry");
        same_call::<IMembersRegistry::liveSinceCall>(&m, "MembersRegistry", "liveSince");
    }
}
