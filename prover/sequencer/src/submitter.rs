use crate::api::failed;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use alloy::network::EthereumWallet;
/// On-chain submitter — sends `settleBatch` transactions to the
/// FigaroBatchVerifier contract via alloy.
use alloy::primitives::{Address, Bytes, B256};
use alloy::providers::{Provider, ProviderBuilder};
use alloy::rpc::types::TransactionRequest;
use alloy::signers::local::PrivateKeySigner;
use alloy::sol;
use alloy::sol_types::SolCall;
use tracing::info;

use alloy::primitives::U256;
use figaro_kernel::types::{BatchEvents, Commitment, KernelOp, NetPosition};

use crate::mempool::PendingOp;
use crate::payment::{self, Charge, PaymentGate};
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
/// rejection. The send path's rule alone: a batch judged deterministic is
/// never sent again, so only that phrase counts. A simulation's answer is
/// read by `is_evaluated_refusal`.
pub fn is_deterministic_send_error(message: &str) -> bool {
    message.contains("execution reverted")
}

/// Whether a node's error to a simulation (an `eth_call` this relay makes
/// under a gas limit of its own: a payment, a share, a party's wallet code)
/// is the chain's own refusal of the call, not trouble in asking: every
/// client words an evaluated failure as one of these. Running out of the
/// gas the relay gave the call is such a refusal, as a revert is: asking
/// again gets the same answer. The one reading of a simulation's error.
pub fn is_evaluated_refusal(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    ["revert", "out of gas", "outofgas", "opcode"]
        .iter()
        .any(|phrase| message.contains(phrase))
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
pub(crate) async fn latest_header(rpc_url: &str) -> Result<alloy::rpc::types::Header, String> {
    let block = read_provider(rpc_url)?
        .get_block_by_number(alloy::eips::BlockNumberOrTag::Latest)
        .await
        .map_err(|e| crate::api::read_failed("latest block", &e))?
        .ok_or_else(|| "the node returned no latest block".to_string())?;
    Ok(block.header)
}

/// The chain id, read from the RPC: the one source the relay takes it from, read once at startup.
pub async fn read_chain_id(rpc_url: &str) -> Result<u64, String> {
    read_provider(rpc_url)?
        .get_chain_id()
        .await
        .map_err(|e| crate::api::read_failed("chain id", &e))
}

/// A bond is funded when the wallet holds it AND has approved it to the
/// verifier — both, or the pull reverts.
pub fn commit_funded(balance: U256, allowance: U256, need: U256) -> bool {
    balance >= need && allowance >= need
}

/// Whether a funding drop is the conservative no-read kind rather than a
/// verified shortfall, read from the reason [`allocate_funding`] writes
/// ([`FUNDING_UNREAD`]) — the revert arm must not log a wallet whose
/// balance merely could not be read as a revoker.
pub fn is_unverifiable_drop(reason: &str) -> bool {
    reason.starts_with(FUNDING_UNREAD)
}

/// The prefix of a drop whose party's balance and allowance could not be
/// read: a read failure, never a verdict.
pub const FUNDING_UNREAD: &str = "funding unverifiable";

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

/// What a commit draws, one entry per wallet: the party's label, its wallet
/// and the bond it must cover. The buyer's and the seller's bonds draw on one
/// balance and one allowance when the two are one wallet, so they are then
/// one entry, their sum. `Err` is why no wallet can fund the commit, and the
/// party that fails it.
fn bond_draws(c: &Commitment) -> Result<Vec<(&'static str, Address, U256)>, (String, Address)> {
    let Some((buyer_need, seller_need)) = bonds_of(c) else {
        // The party whose own bond overflows: the buyer's is 2 × payment.
        let party = if c.payment.checked_mul(U256::from(2u64)).is_none() {
            c.buyer
        } else {
            c.seller
        };
        return Err((BOND_OVERFLOW.to_string(), party));
    };
    if c.seller != c.buyer {
        return Ok(vec![
            ("buyer", c.buyer, buyer_need),
            ("seller", c.seller, seller_need),
        ]);
    }
    // Checked: U256 addition wraps, and a wrapped sum would read as funded a
    // draw no wallet can cover.
    match buyer_need.checked_add(seller_need) {
        Some(both) => Ok(vec![("buyer", c.buyer, both)]),
        None => Err((
            format!(
                "unfunded commitment: buyer and seller {} are one wallet, and its two bonds together pass 2^256",
                c.buyer
            ),
            c.buyer,
        )),
    }
}

/// Read both parties' funding for one commit. The outer `Err` is a read
/// failure (the chain could not be asked); the inner `Err` is a verdict:
/// the named party does not fund its bond.
pub async fn check_commit_funding(
    gate: &FundingGate,
    c: &Commitment,
) -> Result<Result<(), String>, String> {
    let provider = read_provider(&gate.rpc_url)?;
    let draws = match bond_draws(c) {
        Ok(draws) => draws,
        Err((reason, _)) => return Ok(Err(reason)),
    };
    for (label, who, need) in draws {
        let (balance, allowance) = read_funds(&provider, c.token, who, gate.verifier).await?;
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

/// Read what `who` holds of `bond_token` and allows `verifier` to pull, the
/// balance first: the one pair of reads behind the door's funding check and
/// batch formation's. `Err` is the read that failed.
async fn read_funds(
    provider: &impl Provider,
    bond_token: Address,
    who: Address,
    verifier: Address,
) -> Result<Funds, String> {
    let token = IERC20Funding::new(bond_token, provider);
    let balance = token
        .balanceOf(who)
        .call()
        .await
        .map_err(|e| crate::api::read_failed(&format!("balanceOf({who})"), &e))?;
    let allowance = token
        .allowance(who, verifier)
        .call()
        .await
        .map_err(|e| crate::api::read_failed(&format!("allowance({who})"), &e))?;
    Ok((balance, allowance))
}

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
        let need = match bond_draws(c) {
            Ok(need) => need,
            Err((reason, party)) => {
                dropped.push((op, reason, party));
                continue;
            }
        };
        // Every sum here is checked: U256 addition wraps, and a wrapped sum
        // would read as funded a draw no wallet can cover — figaro-kernel
        // then refuses the batch on its own checked sum.
        let mut verdict = Ok(());
        let mut totals: Vec<(Address, U256)> = Vec::with_capacity(2);
        for (label, who, bond) in &need {
            let Some(&(balance, allowance)) = funds.get(&(c.token, *who)) else {
                verdict = Err((format!("{FUNDING_UNREAD}, dropped conservatively: {label} {who}'s balance and allowance could not be read"), *who));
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

/// Commits taken out of a batch, each with the reason and the party it names.
pub type Dropped = Vec<(PendingOp, String, Address)>;

/// Batch-formation funding filter over the ops that passed the mirror's
/// trial-apply: each wallet's balance and allowance are read once, at the
/// latest block, and allocated across the batch's commits
/// ([`allocate_funding`]). Returns the operations kept, the commits a
/// verified shortfall drops, re-submittable once funded, and those whose
/// funding could not be read ([`is_unverifiable_drop`]), which formation
/// defers — never proved against unverified funding. `None` (no verifier configured — a prove-only dry run) passes
/// everything through untouched.
pub async fn filter_funded_commits(
    gate: Option<&FundingGate>,
    pending: Vec<PendingOp>,
) -> (Vec<PendingOp>, Dropped, Dropped) {
    let Some(gate) = gate else {
        return (pending, Vec::new(), Vec::new());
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
            if let Ok(f) = read_funds(&provider, bond_token, who, gate.verifier).await {
                funds.insert((bond_token, who), f);
            }
        }
    }
    let (kept, dropped) = allocate_funding(pending, &funds);
    let (unread, unfunded) = dropped
        .into_iter()
        .partition(|(_, why, _)| is_unverifiable_drop(why));
    (kept, unfunded, unread)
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
pub(crate) const ERC1271_MAGIC_VALUE: [u8; 4] = [0x16, 0x26, 0xba, 0x7e];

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
    use figaro_kernel::eip712::{domain_separator, resolve_digest};
    let domain = domain_separator(chain_id, verifier);
    let party = wallet_code_party(op)?;
    match op {
        KernelOp::ResolveByWalletCode {
            process_id,
            commitments,
            authorization,
            ..
        } => {
            // The value the verifier derives: the listed payments' sum.
            let value = figaro_kernel::operation_stream::resolved_running_total(commitments)?;
            let digest = resolve_digest(&domain, process_id, &value);
            Some((party, digest, authorization.clone()))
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
            Some((party, digest, authorization.clone()))
        }
        _ => None,
    }
}

/// How a report names a wallet-code operation's party, and the two errors
/// the verifier reverts the batch with when the party's account has no code
/// and when its code refuses the operation.
fn wallet_code_terms(op: &KernelOp) -> (&'static str, &'static str, &'static str) {
    match op {
        KernelOp::AttestByWalletCode { role, .. } => {
            let party = match role {
                figaro_kernel::types::AttesterRole::Seller => "seller",
                figaro_kernel::types::AttesterRole::Buyer => "buyer",
            };
            (party, "AttesterHasNoCode", "WalletCodeAttestationRefused")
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
    let code = provider
        .get_code_at(buyer)
        .await
        .map_err(|e| failed(&format!("code read of {buyer}"), &e))?;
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
        Err(e) if is_evaluated_refusal(&e.to_string()) => Ok(Err(format!(
            "{party} {buyer}'s code reverted, or ran out of gas, for digest {digest} under {} gas — the verifier would revert the batch ({refused})",
            crate::gas::WALLET_CODE_EXECUTION_GAS
        ))),
        Err(e) => Err(failed(&format!("isValidSignature read of {buyer}"), &e)),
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

        function settleBatch(
            bytes calldata proof,
            bytes calldata publicValues,
            NetPositionCall[] calldata positions,
            BatchEventDataCall calldata events,
            bytes calldata operations
        ) external;

        event BatchSettled(
            uint64 indexed batchId, bytes32 indexed prevStateRoot, bytes32 indexed newStateRoot, uint256 positionCount
        );

        event BatchOperations(
            uint64 indexed batchId, uint64 blockTimestamp, bytes operations
        );

        function stateRoot() external view returns (bytes32);
        function programVKey() external view returns (bytes32);
    }
}

/// The relay's key, parsed: the one parse of `SEQUENCER_PRIVATE_KEY` and its
/// one error text.
fn relay_signer(private_key: &str) -> Result<PrivateKeySigner, String> {
    private_key
        .parse()
        .map_err(|e| format!("SEQUENCER_PRIVATE_KEY is not a private key: {e}"))
}

/// The account of the relay's key: what it sends from, and what a party
/// grants its allowance to.
pub fn operator_of(private_key: &str) -> Result<Address, String> {
    relay_signer(private_key).map(|signer| signer.address())
}

/// Configuration for the on-chain submitter.
#[derive(Clone, Debug)]
pub struct SubmitterConfig {
    pub rpc_url: String,
    /// The chain id the RPC answered at startup (`read_chain_id`).
    pub chain_id: u64,
    pub verifier_address: Address,
    pub private_key: String,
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
    let (operations, wallet_code_attestations) =
        figaro_kernel::operation_stream::decode_operation_stream(stream)?;
    let mut items =
        crate::gas::SettleItems::of(positions, events).with_stream(stream.len(), &operations);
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

/// The gas the payments of these operations are planned at: their commits',
/// where the relay is paid for them.
pub fn planned_payments_gas(payments: Option<&PaymentGate>, operations: &[KernelOp]) -> u64 {
    if payments.is_none() {
        return 0;
    }
    let commits = operations
        .iter()
        .filter(|op| matches!(op, KernelOp::Commit { .. }))
        .count();
    crate::gas::payments_gas(commits as u64)
}

/// The transaction that lands `settle` with the payments of `charges`: with
/// none, the `settleBatch` call itself; with any, the operator account's call
/// to its own `execute`, which draws the allowances, pays the shares and
/// makes that call, all or nothing (`payment::bundle_calldata`).
pub fn landing_call(
    payments: Option<&PaymentGate>,
    charges: &[Charge],
    verifier: Address,
    settle: Bytes,
) -> (Address, Bytes) {
    match payments {
        Some(gate) if !charges.is_empty() => (
            gate.operator,
            payment::bundle_calldata(gate, charges, Some((verifier, settle))),
        ),
        _ => (verifier, settle),
    }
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
///
/// `payments` is what the relay is paid by, with the operations the batch
/// proves, in its order. The commits among them pay in this transaction
/// (`landing_call`), planned at the latest block's base fee: each its fee,
/// and as its share of the gas the node's estimate over the batch's commits,
/// never past what the operator quotes (`gas::ORDER_GAS_SHARE_MAX`). A batch
/// that commits nothing carries no payment: an order pays once, at its
/// commit, for its resolve too.
pub async fn submit_batch(
    config: &SubmitterConfig,
    result: &ProveResult,
    budget: u64,
    payments: Option<(&PaymentGate, &[PendingOp])>,
) -> Result<alloy::primitives::B256, SettleError> {
    let transient = |message: String| SettleError {
        message,
        deterministic: false,
    };
    let deterministic = |message: String| SettleError {
        message,
        deterministic: true,
    };
    // The same bytes fail the same way: a plan that cannot be read is a
    // deterministic refusal, never re-proved as transient trouble.
    let planned = planned_settle_gas(result).map_err(|e| {
        deterministic(format!(
            "tx submission refused: the batch's plan could not be read: {e}"
        ))
    })?;
    let gate = payments.map(|(gate, _)| gate);
    let (mut charges, base_fee) = match payments {
        Some((gate, ops)) if ops.iter().any(|p| matches!(p.op, KernelOp::Commit { .. })) => {
            payment::plan_charges(gate, ops).await.map_err(transient)?
        }
        _ => (Vec::new(), 0),
    };
    let planned = planned + crate::gas::payments_gas(charges.len() as u64);
    let gas_ceiling = crate::gas::settle_ceiling(planned, result.positions.len(), budget);
    // Build provider with signer
    let signer = relay_signer(&config.private_key).map_err(transient)?;
    let from = signer.address();
    let wallet = EthereumWallet::from(signer);

    // alloy 1.x: the recommended fillers (nonce, gas, chain id) are the
    // builder's default; only the wallet is added.
    let provider = ProviderBuilder::new()
        .wallet(wallet)
        .connect_http(rpc_endpoint(&config.rpc_url).map_err(transient)?);

    let settle: Bytes = settle_call(
        &result.positions,
        &result.events,
        &result.public_values_bytes,
        Bytes::from(result.proof_bytes.clone()),
        &result.operations_bytes,
    )
    .into();
    let landing = |charges: &[Charge]| {
        let (to, input) = landing_call(gate, charges, config.verifier_address, settle.clone());
        TransactionRequest::default()
            .from(from)
            .to(to)
            .input(input.into())
    };

    // A send-path revert is the chain's evaluated refusal (the node
    // simulates before accepting) — deterministic, never retried.
    let refused = |e: String| {
        let msg = failed("tx submission", &e);
        eprintln!("SUBMIT_ERROR: {msg}");
        SettleError {
            deterministic: is_deterministic_send_error(&msg),
            message: msg,
        }
    };
    // Estimated with each order charged the most its share can be: the
    // amounts change a transfer's value, not what it costs.
    let estimate = provider
        .estimate_gas(landing(&charges))
        .await
        .map_err(|e| refused(e.to_string()))?;
    if estimate > gas_ceiling {
        let msg = format!(
            "tx submission refused: the node's estimate of {estimate} gas exceeds the planned ceiling of {gas_ceiling} (the batch is planned at {planned} gas with {} positions, under a budget of {budget})",
            result.positions.len()
        );
        eprintln!("SUBMIT_ERROR: {msg}");
        return Err(deterministic(msg));
    }
    if !charges.is_empty() {
        let share = (estimate / charges.len() as u64).min(crate::gas::ORDER_GAS_SHARE_MAX);
        for charge in &mut charges {
            charge.gas_share = U256::from(share) * U256::from(base_fee);
        }
    }
    let tx = landing(&charges).gas_limit(crate::gas::settle_gas_limit(estimate, gas_ceiling));

    info!(verifier = ?config.verifier_address, %estimate, %planned, %gas_ceiling, paid_orders = charges.len(), "Submitting settleBatch transaction");

    let pending = match provider.send_transaction(tx).await {
        Ok(p) => p,
        Err(e) => return Err(refused(e.to_string())),
    };

    let receipt = match pending.get_receipt().await {
        Ok(r) => r,
        Err(e) => {
            let msg = failed("tx confirmation", &e);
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
        return Err(deterministic(msg));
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
    (positions, events_call)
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
    settle_call(
        positions,
        events,
        public_values,
        Bytes::from(vec![0xffu8; proof_len]),
        operations,
    )
}

/// The verifier's `settleBatch` call over these positions and events, with
/// `proof`: the one encoding of what the relay sends and of what it plans.
fn settle_call(
    positions: &[NetPosition],
    events: &BatchEvents,
    public_values: &[u8],
    proof: Bytes,
    operations: &[u8],
) -> Vec<u8> {
    let (positions, events) = settle_call_args(positions, events);
    IFigaroBatchVerifier::settleBatchCall {
        proof,
        publicValues: Bytes::copy_from_slice(public_values),
        positions,
        events,
        operations: Bytes::copy_from_slice(operations),
    }
    .abi_encode()
}

/// The latest block's gas limit: what a batch's settle must fit, with the
/// headroom `gas::settle_gas_budget` keeps.
pub async fn read_block_gas_limit(rpc_url: &str) -> Result<u64, String> {
    Ok(latest_header(rpc_url).await?.gas_limit)
}

/// The batch verifier at `verifier_address`, over a read-only provider of the
/// relay's RPC.
fn verifier_at(
    rpc_url: &str,
    verifier_address: Address,
) -> Result<IFigaroBatchVerifier::IFigaroBatchVerifierInstance<impl Provider + Clone>, String> {
    Ok(IFigaroBatchVerifier::new(
        verifier_address,
        read_provider(rpc_url)?,
    ))
}

/// Read the current on-chain state root.
pub async fn read_state_root(
    rpc_url: &str,
    verifier_address: Address,
) -> Result<alloy::primitives::B256, String> {
    verifier_at(rpc_url, verifier_address)?
        .stateRoot()
        .call()
        .await
        .map_err(|e| crate::api::call_failed("stateRoot()", &e))
}

/// The guest fingerprint the deployed verifier pins — `programVKey`, an
/// immutable. A relay whose embedded guest hashes to anything else makes
/// proofs that verifier refuses, so the relay compares this at startup
/// against `prover::embedded_vkey()` and refuses to run on a mismatch.
pub async fn read_program_vkey(
    rpc_url: &str,
    verifier_address: Address,
) -> Result<alloy::primitives::B256, String> {
    verifier_at(rpc_url, verifier_address)?
        .programVKey()
        .call()
        .await
        .map_err(|e| crate::api::call_failed("programVKey()", &e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::without_urls;
    use crate::test_support::{
        commitment_of, never_applying_resolve, pending, test_funding_gate, unsigned_commit,
        UNREACHABLE_RPC,
    };
    use alloy::primitives::{B256, U256};
    use figaro_kernel::types::Commitment;
    use figaro_test_support::CHAIN_ID;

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

    /// A simulation's error is a verdict when the chain evaluated the call:
    /// a revert in any client's wording, or the call running out of the gas
    /// it was given. Trouble in asking is not.
    #[test]
    fn simulation_error_classification() {
        for evaluated in [
            "server returned an error response: error code 3: execution reverted",
            "error code -32000: out of gas",
            "EVM error OutOfGas",
            "error code -32015: VM execution error: Reverted",
            "invalid opcode: opcode 0xfe not defined",
        ] {
            assert!(is_evaluated_refusal(evaluated), "{evaluated}");
        }
        for unread in [
            "error sending request",
            "connection refused",
            "error code -32000: header not found",
            "timed out",
        ] {
            assert!(!is_evaluated_refusal(unread), "{unread}");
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

        // One wallet on both sides covers both bonds at once; two wallets
        // each cover their own.
        let (buyer, seller) = (c.buyer, c.seller);
        assert_eq!(
            bond_draws(&c),
            Ok(vec![
                ("buyer", buyer, U256::from(200u64)),
                ("seller", seller, U256::from(300u64))
            ])
        );
        c.seller = buyer;
        assert_eq!(
            bond_draws(&c),
            Ok(vec![("buyer", buyer, U256::from(500u64))])
        );
        c.seller = seller;

        c.running_total = U256::from(1u8) << 255;
        assert_eq!(bonds_of(&c), None, "the seller's bond passes 2^256");
        let op = pending(7, unsigned_commit(c.clone()));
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
        let ops = vec![pending(1, never_applying_resolve(B256::ZERO))];
        let (valid, unfunded, unread) = filter_funded_commits(None, ops).await;
        assert_eq!(valid.len(), 1);
        assert!(unfunded.is_empty() && unread.is_empty());
    }

    /// The chain id has one source, the RPC: an unreachable RPC is an error (the relay refuses to
    /// start), never a default chain.
    #[tokio::test]
    async fn the_chain_id_is_read_from_the_rpc_and_never_defaulted() {
        let err = read_chain_id(UNREACHABLE_RPC).await.unwrap_err();
        assert!(err.starts_with("chain id read failed"), "{err}");
        let err = read_chain_id("not a url").await.unwrap_err();
        assert!(err.starts_with("invalid RPC_URL"), "{err}");
    }

    /// With a verifier configured but the chain unreachable, a commit is
    /// dropped conservatively — never proved against unverified funding —
    /// and the reason says so; a non-commit op is not a funding question.
    #[tokio::test]
    async fn funding_filter_drops_a_commit_it_cannot_verify() {
        let gate = test_funding_gate(UNREACHABLE_RPC.to_string(), Address::repeat_byte(0x02));
        let ops = vec![
            pending(
                1,
                unsigned_commit(order_of(Address::repeat_byte(0x11), B256::ZERO, 1)),
            ),
            pending(2, never_applying_resolve(B256::ZERO)),
        ];
        let (valid, unfunded, dropped) = filter_funded_commits(Some(&gate), ops).await;
        assert_eq!(valid.len(), 1, "the resolve passes");
        assert!(unfunded.is_empty(), "no shortfall was verified");
        assert_eq!(dropped.len(), 1, "the commit is dropped");
        assert!(is_unverifiable_drop(&dropped[0].1), "{}", dropped[0].1);
        let KernelOp::Commit { commitment, .. } = &dropped[0].0.op else {
            panic!("the dropped op is the commit");
        };
        assert_eq!(
            dropped[0].2, commitment.buyer,
            "the drop names the party that fails funding"
        );
    }

    /// The batch loop keeps a wallet whose balance could not be read out of the
    /// revocation log (`is_unverifiable_drop`, read by `filter_funded_commits`). Held here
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
        let op = |id: u64, commitment: Commitment| pending(id, unsigned_commit(commitment));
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
        assert_eq!(
            log.record_at(other, now + window),
            1,
            "one window old is out of the window"
        );
        let third = Address::repeat_byte(0x0c);
        assert_eq!([log.record(third), log.record(third)], [1, 2], "by now");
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
            chain_id: CHAIN_ID,
            rpc_url: UNREACHABLE_RPC.to_string(),
            verifier_address: Address::ZERO,
            private_key: String::new(),
        }
    }

    /// An order of the seller `seller`: the first order of its process when
    /// `process_id` is zero, an order of that process otherwise.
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

    // ── Wallet-code resolves, against a chain double ──────────────────

    const VERIFIER: Address = Address::repeat_byte(0x77);

    /// What a buyer's account answers in the wallet-code double.
    #[derive(Clone, Copy)]
    enum WalletCode {
        Absent,
        Magic,
        Other,
        Reverts,
        OutOfGas,
    }

    /// A JSON-RPC double holding each listed buyer's account: its code
    /// (`eth_getCode`) and what that code answers to `isValidSignature`.
    async fn wallet_code_double(
        accounts: Vec<(Address, WalletCode)>,
    ) -> crate::rpc_double::RpcDouble {
        use crate::rpc_double::{
            bytes4_answer, call_of, chain_id_answer, reverted, serve, unserved,
        };
        use alloy::sol_types::SolCall;
        let held = move |who: Address| {
            accounts
                .iter()
                .find(|(a, _)| *a == who)
                .map(|(_, c)| *c)
                .unwrap_or(WalletCode::Absent)
        };
        serve(move |method, params| match method {
            "eth_chainId" => chain_id_answer(figaro_test_support::CHAIN_ID),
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
                match held(to) {
                    WalletCode::Magic => bytes4_answer(ERC1271_MAGIC_VALUE),
                    WalletCode::Other => bytes4_answer([0xff; 4]),
                    WalletCode::Reverts | WalletCode::Absent => reverted(),
                    WalletCode::OutOfGas => Err((-32000, "out of gas".to_string())),
                }
            }
            other => unserved(other),
        })
        .await
    }

    /// A wallet-code resolve of the canonical order, its buyer set to `buyer`.
    fn wallet_code_resolve(buyer: Address) -> KernelOp {
        let order = Commitment {
            buyer,
            ..figaro_prove_test::canonical_commitment()
        };
        KernelOp::ResolveByWalletCode {
            process_id: order.process_id,
            running_total: order.payment,
            commitments: vec![order],
            authorization: Bytes::from_static(b"guardian-approval"),
        }
    }

    fn gate(rpc_url: String) -> FundingGate {
        test_funding_gate(rpc_url, VERIFIER)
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
        let (_, digest, bytes) = wallet_code_question(CHAIN_ID, VERIFIER, &op).unwrap();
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

    // Code that runs out of the gas the relay plans is the chain's verdict on
    // the question, as a revert is: the verifier would revert the batch, and
    // asking again gets the same answer. It is never a failed read.
    #[tokio::test]
    async fn wallet_code_that_runs_out_of_the_planned_gas_is_a_verdict_not_a_failed_read() {
        let starved = Address::repeat_byte(0xA5);
        let double = wallet_code_double(vec![(starved, WalletCode::OutOfGas)]).await;
        let gate = gate(double.url.clone());
        let refused = check_wallet_code(&gate, &wallet_code_resolve(starved))
            .await
            .expect("a verdict, not a failed read")
            .unwrap_err();
        assert!(
            refused.contains(&format!(
                "under {} gas",
                crate::gas::WALLET_CODE_EXECUTION_GAS
            )) && refused.contains("WalletCodeAuthorizationRefused"),
            "{refused}"
        );
    }

    // An op of any other form is no wallet-code question: it passes without
    // a read (the RPC here is unreachable). A chain that cannot be asked is a
    // read failure, never a verdict, and its text carries no URL.
    #[tokio::test]
    async fn a_wallet_code_check_reads_only_for_its_form_and_its_errors_carry_no_url() {
        let gate = gate("http://127.0.0.1:1/v2/SECRETKEY".to_string());
        let commit = figaro_prove_test::canonical_commit();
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
        let commit = figaro_prove_test::canonical_commit();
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
            filter_wallet_code_ops(Some(&gate(UNREACHABLE_RPC.to_string())), ops()).await;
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
        let (_, digest, _) = wallet_code_question(CHAIN_ID, VERIFIER, &op).unwrap();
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
            "eth_estimateGas" => match chain {
                Chain::RefusesAtEstimate => reverted(),
                _ => crate::rpc_double::gas_estimate_answer(),
            },
            "eth_getTransactionReceipt" => Ok(landed_receipt(
                &params[0],
                !matches!(chain, Chain::MinedReverted),
            )),
            other => send_answers(other, params).unwrap_or_else(|| unserved(other)),
        })
        .await
    }

    fn submit_config(rpc_url: String) -> SubmitterConfig {
        SubmitterConfig {
            verifier_address: VERIFIER,
            private_key: SIGNING_KEY.to_string(),
            rpc_url,
            ..dummy_config()
        }
    }

    /// `batch` executed, as the mirror runs it, as the prover hands it to
    /// the submitter: with a proof the doubles' verifier takes as it is.
    fn executed_batch(batch: &figaro_kernel::types::BatchInput) -> Result<ProveResult, String> {
        Ok(ProveResult {
            proof_bytes: vec![0xAB; 7],
            ..crate::prover::execute(batch)?
        })
    }

    /// The canonical batch, executed, as the prover hands it to the submitter.
    fn proved_canonical_batch() -> ProveResult {
        executed_batch(&figaro_prove_test::build_canonical_batch_input())
            .expect("the canonical batch applies")
    }

    // The relay's one chain write: a transaction signed by the relay's key,
    // to the verifier, on the RPC's chain, carrying `settleBatch` with the
    // proof, the public values, the positions and the operation
    // stream the prover handed over; its hash is the one returned.
    #[tokio::test]
    async fn the_batch_is_sent_signed_to_the_verifier_with_the_proved_arguments() {
        use alloy::consensus::transaction::SignerRecoverable;
        use alloy::consensus::Transaction;
        use alloy::sol_types::SolCall;

        let double = submit_double(Chain::Lands).await;
        let result = proved_canonical_batch();
        let hash = submit_batch(&submit_config(double.url.clone()), &result, u64::MAX, None)
            .await
            .expect("the batch lands");

        let sent = double.calls_to("eth_sendRawTransaction");
        assert_eq!(sent.len(), 1, "one transaction is sent");
        let (raw, tx) = sent_transaction(&sent[0]);
        assert_eq!(
            hash,
            alloy::primitives::keccak256(&raw),
            "the returned hash is the sent transaction's"
        );
        let relay: PrivateKeySigner = SIGNING_KEY.parse().unwrap();
        assert_eq!(
            tx.recover_signer().unwrap(),
            relay.address(),
            "signed by the relay's key"
        );
        assert_eq!(tx.to(), Some(VERIFIER), "sent to the verifier");
        assert_eq!(tx.chain_id(), Some(CHAIN_ID), "on the RPC's chain");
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
            None,
        )
        .await
        .unwrap_err();
        assert!(err.deterministic, "{}", err.message);
        assert!(err.message.contains("REVERTED"), "{}", err.message);
        assert_eq!(err.to_string(), err.message, "the log prints the reason");
    }

    // A paid relay's batch that commits nothing carries no payment: it goes
    // straight to the verifier, and no base fee is read for it (this double
    // serves no block).
    #[tokio::test]
    async fn a_paid_relays_batch_that_commits_nothing_is_sent_to_the_verifier_itself() {
        use alloy::consensus::Transaction;
        let double = submit_double(Chain::Lands).await;
        let resolve = figaro_prove_test::build_canonical_batch_input()
            .operations
            .swap_remove(3);
        submit_batch(
            &submit_config(double.url.clone()),
            &proved_canonical_batch(),
            u64::MAX,
            Some((
                &paid_gate(double.url.clone()),
                &[crate::test_support::pending(1, resolve)],
            )),
        )
        .await
        .expect("the batch lands");
        let (_, tx) = sent_transaction(&double.calls_to("eth_sendRawTransaction")[0]);
        assert_eq!(tx.to(), Some(VERIFIER));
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
            None,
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
            None,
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
        crate::test_support::signed_canonical_commit(|c| c.salt = U256::from(salt))
    }

    fn salt_of(op: &KernelOp) -> u64 {
        commitment_of(op).salt.to::<u64>()
    }

    use crate::rpc_double::{block_at, sent_transaction, BASE_FEE, GAS_ESTIMATE};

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
            "eth_chainId" => Some(crate::rpc_double::chain_id_answer(
                figaro_test_support::CHAIN_ID,
            )),
            "eth_getTransactionCount" => Some(Ok(serde_json::json!("0x0"))),
            "eth_feeHistory" => Some(Ok(serde_json::json!({
                "oldestBlock": "0x1",
                "baseFeePerGas": [format!("0x{BASE_FEE:x}"), format!("0x{BASE_FEE:x}")],
                "gasUsedRatio": [0.5],
                "reward": [["0x1"]],
            }))),
            "eth_sendRawTransaction" => {
                let (raw, _) = sent_transaction(params);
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
        /// The next send lands and its answer is lost on the way back.
        lose_next_answer: bool,
    }

    fn relay_account() -> Address {
        operator_of(SIGNING_KEY).unwrap()
    }

    /// The `settleBatch` call a landing makes: the transaction itself, or the
    /// last call of the operator account's own `execute`.
    fn settle_of(input: &[u8]) -> IFigaroBatchVerifier::settleBatchCall {
        if let Ok(call) = IFigaroBatchVerifier::settleBatchCall::abi_decode(input) {
            return call;
        }
        let calls = payment::calls_of(input);
        let last = calls.last().unwrap();
        assert_eq!(last.target, VERIFIER);
        IFigaroBatchVerifier::settleBatchCall::abi_decode(&last.callData).unwrap()
    }

    /// What the tick double's relay is paid by, on the chain at `rpc_url`.
    fn paid_gate(rpc_url: String) -> PaymentGate {
        PaymentGate {
            operator: relay_account(),
            ..crate::test_support::test_gate(rpc_url)
        }
    }

    fn payer() -> Address {
        commitment_of(&signed_root_commit(1)).buyer
    }

    /// The allowance of the tick double's chain that pays nothing.
    fn unpaying_delegation() -> Bytes {
        payment::test_delegation(relay_account(), payer(), 0xba)
    }

    /// A chain double for `batch_loop::tick`, the relay's batch loop: the
    /// verifier's root, the latest block and the `settleBatch` send. A refused
    /// `settleBatch` call is refused at the estimate, naming nobody: a
    /// reason no re-read names. Every other lands, and moves the root to the
    /// new root its public values carry.
    async fn tick_double(
        chain: std::sync::Arc<std::sync::Mutex<TickChain>>,
    ) -> crate::rpc_double::RpcDouble {
        tick_double_with(chain, |_, _| None).await
    }

    /// `tick_double`, with `first` answering ahead of it whatever it answers
    /// at all.
    async fn tick_double_with(
        chain: std::sync::Arc<std::sync::Mutex<TickChain>>,
        first: impl Fn(&str, &serde_json::Value) -> Option<crate::rpc_double::Answer>
            + Send
            + Sync
            + 'static,
    ) -> crate::rpc_double::RpcDouble {
        use crate::rpc_double::{call_of, hex_value, reverted, serve, unserved};
        use alloy::sol_types::{SolCall, SolValue};
        let usual = move |method: &str, params: &serde_json::Value| match method {
            "eth_call" => {
                let to = crate::rpc_double::callee_of(params);
                if to == relay_account() {
                    // The payments' simulation: an allowance marked 0xbad pays nothing.
                    let (_, input) = call_of(params);
                    let calls = payment::calls_of(&input);
                    let unpaid = payment::redemptions_of(&calls)
                        .iter()
                        .any(|(context, _)| *context == unpaying_delegation());
                    return if unpaid {
                        reverted()
                    } else {
                        Ok(serde_json::json!("0x"))
                    };
                }
                if params[0]["value"].is_string() {
                    // A share's transfer to a recipient that takes it.
                    return Ok(serde_json::json!("0x"));
                }
                let (_, input) = call_of(params);
                let selector: [u8; 4] = input[..4].try_into().unwrap();
                if selector == IFigaroBatchVerifier::stateRootCall::SELECTOR {
                    Ok(hex_value(&chain.lock().unwrap().root.abi_encode()))
                } else {
                    panic!("unexpected eth_call {selector:?}")
                }
            }
            "eth_getBlockByNumber" => Ok(block_at(chain.lock().unwrap().timestamp)),
            "eth_estimateGas" => {
                let (_, input) = call_of(params);
                let call = settle_of(&input);
                let (ops, _) =
                    figaro_kernel::operation_stream::decode_operation_stream(&call.operations)
                        .unwrap();
                let mut chain = chain.lock().unwrap();
                if chain.refuse_next > 0 {
                    chain.refuse_next -= 1;
                    reverted()
                } else if ops.iter().any(|op| chain.offenders.contains(&salt_of(op))) {
                    reverted()
                } else {
                    crate::rpc_double::gas_estimate_answer()
                }
            }
            "eth_sendRawTransaction" => {
                use alloy::consensus::Transaction;
                let (raw, tx) = sent_transaction(params);
                let call = settle_of(tx.input());
                let pv = figaro_kernel::types::PublicValues::abi_decode(&call.publicValues)
                    .expect("public values");
                let mut chain = chain.lock().unwrap();
                chain.root = pv.new_state_root;
                if std::mem::take(&mut chain.lose_next_answer) {
                    Err((-32000, "connection reset by peer".to_string()))
                } else {
                    Ok(serde_json::json!(alloy::primitives::keccak256(&raw)))
                }
            }
            "eth_getTransactionReceipt" => Ok(landed_receipt(&params[0], true)),
            other => send_answers(other, params).unwrap_or_else(|| unserved(other)),
        };
        serve(move |method, params| first(method, params).unwrap_or_else(|| usual(method, params)))
            .await
    }

    /// The prover a test's tick runs: `executed_batch`.
    fn executed(
        batch: &figaro_kernel::types::BatchInput,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<ProveResult, String>> + Send + '_>>
    {
        Box::pin(async move { executed_batch(batch) })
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
            payments: None,
            chain_id: figaro_test_support::CHAIN_ID,
            verifying_contract: figaro_test_support::CORE,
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
            lose_next_answer: false,
        }))
    }

    /// The salts of every commit the double's verifier took, sorted.
    fn landed_salts(double: &crate::rpc_double::RpcDouble) -> Vec<u64> {
        use alloy::consensus::Transaction;
        let mut landed: Vec<u64> = double
            .calls_to("eth_sendRawTransaction")
            .iter()
            .flat_map(|p| {
                let (_, tx) = sent_transaction(p);
                let call = settle_of(tx.input());
                let (ops, _) =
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
            crate::mempool::Mempool::new(figaro_test_support::CHAIN_ID, figaro_test_support::CORE);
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

    /// The paid landing is the relay's transaction to its own account, whose
    /// own code draws the party's allowance, pays three transfers for each
    /// order and calls `settleBatch`, in that order: never a call to Multicall3, which would
    /// draw the allowances of whoever named it for anyone. Each order pays
    /// its fee and the estimate over the batch's commits.
    #[tokio::test]
    async fn a_paid_batch_lands_through_the_operators_own_account_and_never_multicall3() {
        use alloy::consensus::Transaction;
        let double = tick_double(tick_chain(1_000, vec![], 0)).await;
        let gate = paid_gate(double.url.clone());
        let mempool = queued([]).await;
        let delegation = payment::test_delegation(relay_account(), payer(), 0x01);
        for salt in [1, 2] {
            mempool
                .submit_with(
                    signed_root_commit(salt),
                    Some(payment::OrderPayment {
                        provenance: None,
                        delegation: Some(delegation.clone()),
                    }),
                )
                .await
                .unwrap();
        }
        let relay = crate::batch_loop::Relay {
            payments: Some(gate.clone()),
            ..relay_on(&mempool, double.url.clone()).await
        };
        let mut memory = crate::batch_loop::TickMemory::new(&relay.config);
        crate::batch_loop::tick(&relay, &mut memory).await.unwrap();

        assert_eq!(landed_salts(&double), vec![1, 2]);
        let sent = double.calls_to("eth_sendRawTransaction");
        assert_eq!(sent.len(), 1, "one transaction pays and settles");
        let (_, tx) = sent_transaction(&sent[0]);
        assert_eq!(
            tx.to(),
            Some(relay_account()),
            "to the operator's own account"
        );
        assert_eq!(tx.value(), U256::ZERO);
        let calls = payment::calls_of(tx.input());
        assert!(calls
            .iter()
            .all(|c| c.target != crate::test_support::MULTICALL3));
        let base_fee = U256::from(BASE_FEE);
        let fee = crate::fee::order_fee(true, BASE_FEE);
        // The double's estimate over the two commits.
        let gas_share = U256::from(GAS_ESTIMATE / 2) * base_fee;
        assert_eq!(
            payment::redemptions_of(&calls),
            vec![
                (delegation.clone(), fee + gas_share),
                (delegation, fee + gas_share)
            ]
        );
        let paid = |to: Address| {
            calls
                .iter()
                .filter(|c| c.target == to)
                .fold(U256::ZERO, |sum, c| sum + c.value)
        };
        assert_eq!(paid(gate.dao) + paid(gate.founder), fee * U256::from(2u64));
        // Three transfers for each order, in the order designer, DAO,
        // founder: these name no designer, whose share is paid to the DAO
        // at its own value, beside the DAO's own.
        let recipients = crate::fee::FeeRecipients {
            designer: None,
            dao: gate.dao,
            founder: gate.founder,
        };
        let order: Vec<(Address, U256)> = crate::fee::order_fee_shares(fee, &recipients, &[])
            .iter()
            .map(|share| (share.to, share.value))
            .collect();
        assert_eq!(
            calls[3..calls.len() - 1]
                .iter()
                .map(|c| (c.target, c.value))
                .collect::<Vec<_>>(),
            [order.clone(), order].concat()
        );
        assert_eq!(
            calls.last().unwrap().target,
            VERIFIER,
            "the batch settles last"
        );
    }

    /// A commit whose allowance pays nothing never reaches the prover or the
    /// chain: it is dead-lettered with the reason, and the others land.
    #[tokio::test]
    async fn an_unpaid_commit_is_never_batched() {
        let double = tick_double(tick_chain(1_000, vec![], 0)).await;
        let mempool = queued([]).await;
        let good = payment::test_delegation(relay_account(), payer(), 0x01);
        for (salt, delegation) in [(1, Some(good)), (2, Some(unpaying_delegation())), (3, None)] {
            mempool
                .submit_with(
                    signed_root_commit(salt),
                    Some(payment::OrderPayment {
                        provenance: None,
                        delegation,
                    }),
                )
                .await
                .unwrap();
        }
        let relay = crate::batch_loop::Relay {
            payments: Some(paid_gate(double.url.clone())),
            ..relay_on(&mempool, double.url.clone()).await
        };
        let mut memory = crate::batch_loop::TickMemory::new(&relay.config);
        crate::batch_loop::tick(&relay, &mut memory).await.unwrap();
        assert_eq!(landed_salts(&double), vec![1]);
        assert_eq!(mempool.len().await, 0);
        let dropped = relay.failures.dropped_ops().await;
        assert_eq!(
            dropped.iter().map(|(id, _)| *id).collect::<Vec<_>>(),
            vec![3, 2]
        );
        assert!(
            dropped[0].1.contains("carries no payment"),
            "{}",
            dropped[0].1
        );
        assert!(dropped[1].1.contains("payment fails"), "{}", dropped[1].1);
    }

    /// A cap that startup could not hold to the block's limit is held to it on
    /// the first tick that reads the block: past the headroom the relay stops,
    /// with nothing sent.
    #[tokio::test]
    async fn the_first_tick_stops_a_relay_whose_cap_startup_could_not_check() {
        let double = tick_double(tick_chain(1_000, vec![], 0)).await;
        let mempool = queued([]).await;
        mempool
            .submit(crate::test_support::signed_canonical_commit(|_| {}))
            .await
            .expect("admitted");
        let mut relay = relay_on(&mempool, double.url.clone()).await;
        // Past 95 percent of the double's 30,000,000.
        relay.config.settle_gas_cap = 29_000_000;
        let mut memory = crate::batch_loop::TickMemory::new(&relay.config);
        let why = crate::batch_loop::tick(&relay, &mut memory)
            .await
            .expect_err("the relay stops");
        assert!(why.contains("SETTLE_GAS_CAP"), "{why}");
        assert!(landed_salts(&double).is_empty(), "nothing is sent");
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
        let commitment = figaro_prove_test::canonical_commitment();
        // Four root commits, each opening a process of its own. Commit 3's
        // deadline is 1200; the others' is 5000.
        let mempool =
            crate::mempool::Mempool::new(figaro_test_support::CHAIN_ID, figaro_test_support::CORE);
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
            crate::mempool::Mempool::new(figaro_test_support::CHAIN_ID, figaro_test_support::CORE);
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

    // ── What a tick does with what it does not send ───────────────────

    /// The canonical order's commit and the seller's attestation on it, in a
    /// mempool, the commit with `payment` beside it: the two ids.
    async fn commit_and_attestation(
        payment: Option<payment::OrderPayment>,
    ) -> (crate::mempool::Mempool, u64, u64) {
        let ops = figaro_prove_test::build_canonical_batch_input().operations;
        let mempool = queued([]).await;
        let commit = mempool.submit_with(ops[0].clone(), payment).await.unwrap();
        let attestation = mempool.submit(ops[1].clone()).await.unwrap();
        (mempool, commit.id, attestation.id)
    }

    /// The canonical order's commit and the seller's attestation on it in the
    /// wallet-code form, in a mempool: the two ids.
    async fn commit_and_wallet_code_attestation() -> (crate::mempool::Mempool, u64, u64) {
        let mempool = queued([]).await;
        let commit = figaro_prove_test::canonical_commit();
        let attestation = figaro_prove_test::wallet_code_attestation_of(
            figaro_kernel::types::AttesterRole::Seller,
            b"approval",
        );
        let commit = mempool.submit(commit).await.unwrap();
        let attestation = mempool.submit(attestation).await.unwrap();
        (mempool, commit.id, attestation.id)
    }

    /// One tick of `relay`, with nothing carried in from an earlier one.
    async fn one_tick(relay: &crate::batch_loop::Relay) {
        let mut memory = crate::batch_loop::TickMemory::new(&relay.config);
        crate::batch_loop::tick(relay, &mut memory)
            .await
            .expect("the relay runs");
    }

    /// The answer to a bond's funding read, `balanceOf` or `allowance`:
    /// what `held` gives for the token, a failed read for `None`.
    fn funding_read(
        method: &str,
        params: &serde_json::Value,
        held: impl Fn(Address) -> Option<U256>,
    ) -> Option<crate::rpc_double::Answer> {
        use alloy::sol_types::{SolCall, SolValue};
        if method != "eth_call" {
            return None;
        }
        let (token, input) = crate::rpc_double::call_of(params);
        let reads = [
            IERC20Funding::balanceOfCall::SELECTOR,
            IERC20Funding::allowanceCall::SELECTOR,
        ];
        if !reads.iter().any(|selector| input.starts_with(selector)) {
            return None;
        }
        Some(match held(token) {
            Some(amount) => Ok(crate::rpc_double::hex_value(&amount.abi_encode())),
            None => crate::rpc_double::reverted(),
        })
    }

    /// The answer to a read of a party's wallet code: code that validates
    /// whatever it is asked, or a failed read of it where `readable` is false.
    fn code_read(
        method: &str,
        params: &serde_json::Value,
        readable: bool,
    ) -> Option<crate::rpc_double::Answer> {
        use alloy::sol_types::SolCall;
        if method == "eth_getCode" {
            return Some(if readable {
                Ok(serde_json::json!("0x6001600055"))
            } else {
                Err((-32000, "connection reset by peer".to_string()))
            });
        }
        let asked = method == "eth_call"
            && crate::rpc_double::call_of(params)
                .1
                .starts_with(&IERC1271WalletCode::isValidSignatureCall::SELECTOR);
        asked.then(|| crate::rpc_double::bytes4_answer(ERC1271_MAGIC_VALUE))
    }

    /// The failure log's entry for operation `id`.
    async fn reason_of(relay: &crate::batch_loop::Relay, id: u64) -> String {
        let dropped = relay.failures.dropped_ops().await;
        let found = dropped.iter().find(|(named, _)| *named == id);
        found
            .unwrap_or_else(|| panic!("{id} is not on the log: {dropped:?}"))
            .1
            .clone()
    }

    // A commit dropped at formation, unfunded or unpaid, each the only kind
    // of drop in its tick: the attestation on its order is dead-lettered
    // with it, and says what it was built on.
    #[tokio::test]
    async fn an_attestation_on_a_commit_dropped_unfunded_or_unpaid_is_dead_lettered_with_it() {
        for (dropped_as, said) in [("unfunded", "unfunded"), ("unpaid", "payment fails")] {
            let double = tick_double_with(tick_chain(1_000, vec![], 0), |method, params| {
                funding_read(method, params, |_| Some(U256::ZERO))
            })
            .await;
            let delegation = (dropped_as == "unpaid").then(unpaying_delegation);
            let (mempool, commit, attestation) =
                commit_and_attestation(Some(payment::OrderPayment {
                    provenance: None,
                    delegation,
                }))
                .await;
            let mut relay = relay_on(&mempool, double.url.clone()).await;
            if dropped_as == "unpaid" {
                relay.payments = Some(paid_gate(double.url.clone()));
            } else {
                relay.funding = Some(gate(double.url.clone()));
            }
            one_tick(&relay).await;
            let why = reason_of(&relay, commit).await;
            assert!(
                why.starts_with("dropped at batch formation: ") && why.contains(said),
                "{dropped_as}: {why}"
            );
            let why = reason_of(&relay, attestation).await;
            assert!(
                why.starts_with("built on an operation dropped at batch formation"),
                "{dropped_as}: {why}"
            );
            assert_eq!(mempool.len().await, 0, "{dropped_as}");
        }
    }

    // A wallet-code attestation whose party's code cannot be read at formation
    // is dropped alone, its reason worded as every drop at formation is, and
    // the commit beside it lands.
    #[tokio::test]
    async fn a_wallet_code_operation_dropped_at_formation_says_so_and_the_commit_lands() {
        let double = tick_double_with(tick_chain(1_000, vec![], 0), |method, params| {
            code_read(method, params, false)
                .or_else(|| funding_read(method, params, |_| Some(U256::MAX)))
        })
        .await;
        let (mempool, _, attestation) = commit_and_wallet_code_attestation().await;
        let mut relay = relay_on(&mempool, double.url.clone()).await;
        relay.funding = Some(gate(double.url.clone()));
        one_tick(&relay).await;
        let why = reason_of(&relay, attestation).await;
        let said = format!("dropped at batch formation: {WALLET_CODE_UNREAD}");
        assert!(why.starts_with(&said), "{why}");
        assert_eq!(relay.failures.snapshot().await.0, 1);
        assert_eq!(double.calls_to("eth_sendRawTransaction").len(), 1);
        assert_eq!(mempool.len().await, 0);
    }

    // A funding read that fails is the only thing set aside in the tick: the
    // commit and the attestation on its order both wait, and nothing is
    // recorded against either.
    #[tokio::test]
    async fn a_commit_whose_funding_cannot_be_read_waits_with_what_is_built_on_it() {
        let double = tick_double_with(tick_chain(1_000, vec![], 0), |method, params| {
            funding_read(method, params, |_| None)
        })
        .await;
        let (mempool, ..) = commit_and_attestation(None).await;
        let mut relay = relay_on(&mempool, double.url.clone()).await;
        relay.funding = Some(gate(double.url.clone()));
        one_tick(&relay).await;
        assert_eq!(mempool.len().await, 2, "both are deferred");
        assert_eq!(relay.failures.snapshot().await.0, 0);
        assert!(landed_salts(&double).is_empty());
    }

    // Under a cap no resolve fits, the commit is set aside as too large and
    // the attestation on its order goes with it.
    #[tokio::test]
    async fn an_attestation_on_a_commit_past_the_resolve_capacity_is_dead_lettered_with_it() {
        let double = tick_double(tick_chain(1_000, vec![], 0)).await;
        let (mempool, commit, attestation) = commit_and_attestation(None).await;
        let mut relay = relay_on(&mempool, double.url.clone()).await;
        relay.config.settle_gas_cap = 100_000;
        one_tick(&relay).await;
        let why = reason_of(&relay, commit).await;
        assert!(
            why.starts_with("dropped at batch formation: would grow"),
            "{why}"
        );
        let why = reason_of(&relay, attestation).await;
        assert!(
            why.starts_with("built on a commit that would grow"),
            "{why}"
        );
        assert_eq!(mempool.len().await, 0);
    }

    /// The gas one tick plans the settle of the first `n` root commits at,
    /// their payments apart.
    fn planned_commits(n: u64) -> u64 {
        let input = crate::assembler::assemble_batch(
            figaro_test_support::CHAIN_ID,
            figaro_test_support::CORE,
            1_000,
            (1..=n).map(signed_root_commit).collect(),
            figaro_kernel::state::KernelState::default().to_snapshot(),
        );
        let run = crate::prover::execute(&input).expect("the commits apply");
        settle_plan(
            &run.positions,
            &run.events,
            &run.public_values_bytes,
            crate::prover::proof_calldata_len(),
            &run.operations_bytes,
        )
        .expect("a plan")
    }

    /// Commits `1..=waiting` in a relay whose chain's block leaves a tick the
    /// budget `budget`, after one tick: the salts it landed, and the relay.
    async fn ticked_under(
        budget: u64,
        waiting: u64,
        paid: bool,
    ) -> (Vec<u64>, crate::batch_loop::Relay) {
        // A tick plans under 95 percent of the block's limit.
        let limit = (budget / 95 + 1) * 100;
        let double = tick_double_with(
            tick_chain(1_000, vec![], 0),
            move |method, _| match method {
                "eth_getBlockByNumber" => {
                    let mut block = block_at(1_000);
                    block["gasLimit"] = serde_json::json!(format!("0x{limit:x}"));
                    Some(Ok(block))
                }
                // Under the batch's ceiling, however small the budget.
                "eth_estimateGas" => Some(Ok(serde_json::json!("0x186a0"))),
                _ => None,
            },
        )
        .await;
        let mempool = queued([]).await;
        let delegation = payment::test_delegation(relay_account(), payer(), 0x01);
        for salt in 1..=waiting {
            let beside = paid.then(|| payment::OrderPayment {
                provenance: None,
                delegation: Some(delegation.clone()),
            });
            mempool
                .submit_with(signed_root_commit(salt), beside)
                .await
                .unwrap();
        }
        let mut relay = relay_on(&mempool, double.url.clone()).await;
        relay.config.settle_gas_cap_checked = true;
        relay.payments = paid.then(|| paid_gate(double.url.clone()));
        one_tick(&relay).await;
        (landed_salts(&double), relay)
    }

    // A budget that holds two of three commits: the two land, the third goes
    // back to the queue, nothing is recorded against it, and the next tick's
    // drain holds it.
    #[tokio::test]
    async fn a_batch_cut_to_the_budget_lands_its_prefix_and_the_rest_wait() {
        let (landed, relay) = ticked_under(planned_commits(2), 3, false).await;
        assert_eq!(landed, vec![1, 2]);
        assert_eq!(relay.failures.snapshot().await.0, 0);
        let waiting = relay.mempool.drain().await;
        assert_eq!(
            waiting.iter().map(|p| salt_of(&p.op)).collect::<Vec<_>>(),
            vec![3]
        );
    }

    // A budget that holds one paid commit, though it would hold both commits'
    // settle without their payments: one lands and one waits.
    #[tokio::test]
    async fn a_paid_batch_is_cut_to_the_budget_with_its_payments_gas_counted() {
        let budget = planned_commits(1) + crate::gas::payments_gas(1);
        assert!(planned_commits(2) < budget, "the settle alone fits");
        let (landed, relay) = ticked_under(budget, 2, true).await;
        assert_eq!(landed, vec![1]);
        assert_eq!(relay.mempool.len().await, 1);
    }

    // A send that never reached the chain is the node's trouble, not the
    // chain's refusal: the batch is queued again whole, nothing is recorded,
    // and the next tick sends it whole.
    #[tokio::test]
    async fn a_batch_whose_send_fails_in_transport_is_queued_again_and_lands_whole() {
        let failed = std::sync::atomic::AtomicBool::new(false);
        let double = tick_double_with(tick_chain(1_000, vec![], 0), move |method, _| {
            (method == "eth_estimateGas" && !failed.swap(true, std::sync::atomic::Ordering::SeqCst))
                .then(|| Err((-32000, "connection reset by peer".to_string())))
        })
        .await;
        let mempool = queued(1..=2).await;
        let relay = relay_on(&mempool, double.url.clone()).await;
        one_tick(&relay).await;
        assert_eq!(mempool.len().await, 2);
        assert_eq!(relay.failures.snapshot().await.0, 0);
        one_tick(&relay).await;
        assert_eq!(landed_salts(&double), vec![1, 2]);
        assert_eq!(double.calls_to("eth_sendRawTransaction").len(), 1);
    }

    // The batch's state is held before it is sent: a send that lands with its
    // answer lost is recognised by the verifier's root and adopted.
    #[tokio::test]
    async fn a_batch_that_lands_with_its_answer_lost_is_adopted_from_the_held_state() {
        let chain = tick_chain(1_000, vec![], 0);
        chain.lock().unwrap().lose_next_answer = true;
        let double = tick_double(chain.clone()).await;
        let mempool = queued(1..=1).await;
        let relay = relay_on(&mempool, double.url.clone()).await;
        one_tick(&relay).await;
        assert_eq!(*relay.batch_count.read().await, 1);
        assert_eq!(mempool.len().await, 0, "nothing is queued again");
        let root = chain.lock().unwrap().root;
        assert_eq!(relay.state_mirror.state_root().await, root);
    }

    // The verifier's root is read before anything is built: on a root the
    // relay holds no state for, nothing is sent and the queue is left alone.
    #[tokio::test]
    async fn no_batch_is_built_on_a_verifier_root_the_relay_does_not_hold() {
        let chain = tick_chain(1_000, vec![], 0);
        chain.lock().unwrap().root = B256::repeat_byte(0x77);
        let double = tick_double(chain).await;
        let mempool = queued(1..=1).await;
        let relay = relay_on(&mempool, double.url.clone()).await;
        one_tick(&relay).await;
        assert!(double.calls_to("eth_estimateGas").is_empty());
        assert!(landed_salts(&double).is_empty());
        assert_eq!(mempool.len().await, 1);
        let why = relay.failures.snapshot().await.1.unwrap();
        assert!(why.contains("not a state this relay holds"), "{why}");
    }

    // A refusal that names one operation of two: the named one is recorded
    // and the other is queued again, and lands.
    #[tokio::test]
    async fn after_a_refusal_that_names_one_operation_the_other_is_queued_again_and_lands() {
        let double = tick_double(tick_chain(1_000, vec![], 1)).await;
        let (mempool, _, named) = commit_and_wallet_code_attestation().await;
        let relay = relay_on(&mempool, double.url.clone()).await;
        one_tick(&relay).await;
        assert!(reason_of(&relay, named).await.contains("wallet-code"));
        assert_eq!(mempool.len().await, 1, "the commit is queued again");
        one_tick(&relay).await;
        assert_eq!(double.calls_to("eth_sendRawTransaction").len(), 1);
        assert_eq!(relay.state_mirror.snapshot().await.processes.len(), 1);
    }

    // A batch that fails to prove is dead-lettered whole, each operation under
    // the id its sender was given.
    #[tokio::test]
    async fn a_batch_that_fails_to_prove_is_recorded_under_its_operations_ids() {
        let double = tick_double(tick_chain(1_000, vec![], 0)).await;
        let mempool = queued([]).await;
        let mut ids = Vec::new();
        for salt in 1..=2 {
            let admitted = mempool.submit(signed_root_commit(salt)).await.unwrap();
            ids.push(admitted.id);
        }
        let mut relay = relay_on(&mempool, double.url.clone()).await;
        relay.prove = |_| Box::pin(async { Err("no proof".to_string()) });
        one_tick(&relay).await;
        for id in ids {
            assert_eq!(reason_of(&relay, id).await, "prove failed: no proof");
        }
        assert_eq!(relay.failures.snapshot().await.0, 2);
        assert_eq!(mempool.len().await, 0);
    }

    // The operator's log raises the adversarial signal at an address's second
    // refusal within the window: two operations of one refused batch are one
    // refusal.
    #[tokio::test]
    async fn the_log_signals_an_address_that_revokes_twice_and_not_one_that_revokes_once() {
        use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
        let (sink, _guard) = crate::test_support::logged();
        let revoked = std::sync::Arc::new(AtomicBool::new(false));
        let seen = revoked.clone();
        let double = tick_double_with(tick_chain(1_000, vec![], 0), move |method, params| {
            if method == "eth_estimateGas" {
                seen.store(true, SeqCst);
                return Some(crate::rpc_double::reverted());
            }
            let held = if seen.load(SeqCst) {
                U256::ZERO
            } else {
                U256::MAX
            };
            funding_read(method, params, |_| Some(held))
        })
        .await;
        let mempool = queued([]).await;
        let mut relay = relay_on(&mempool, double.url.clone()).await;
        relay.funding = Some(gate(double.url.clone()));
        let mut memory = crate::batch_loop::TickMemory::new(&relay.config);
        for (salts, signals) in [(1..=2, 0), (3..=3, 1)] {
            revoked.store(false, SeqCst);
            for salt in salts {
                mempool.submit(signed_root_commit(salt)).await.unwrap();
            }
            crate::batch_loop::tick(&relay, &mut memory).await.unwrap();
            let logs = sink.text();
            let named: Vec<&str> = logs
                .lines()
                .filter(|line| line.contains("Named by the refused batch"))
                .collect();
            assert!(!named.is_empty(), "{logs}");
            let wallet = format!("{:?}", payer());
            assert!(
                named.iter().all(|line| line.contains(&wallet)),
                "each names the wallet: {named:?}"
            );
            assert_eq!(
                logs.matches("ADVERSARIAL SIGNAL").count(),
                signals,
                "{logs}"
            );
        }
        assert_eq!(relay.failures.snapshot().await.0, 3, "each is dropped");
    }

    // The re-read after a refusal finds one commit's funding withdrawn and
    // cannot read the other's: the first is the revoker's and dead-lettered,
    // the second is queued again.
    #[tokio::test]
    async fn after_a_refusal_the_wallet_that_revoked_is_dropped_and_the_unread_one_queued_again() {
        use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
        let (revokes, unread) = (Address::repeat_byte(0x71), Address::repeat_byte(0x72));
        let refused = AtomicBool::new(false);
        let double = tick_double_with(tick_chain(1_000, vec![], 0), move |method, params| {
            if method == "eth_estimateGas" && !refused.swap(true, SeqCst) {
                return Some(crate::rpc_double::reverted());
            }
            funding_read(method, params, |token| {
                if !refused.load(SeqCst) {
                    Some(U256::MAX)
                } else {
                    (token != unread).then_some(U256::ZERO)
                }
            })
        })
        .await;
        let mempool = queued([]).await;
        let mut ids = Vec::new();
        for token in [revokes, unread] {
            let op = crate::test_support::signed_canonical_commit(|c| c.token = token);
            ids.push(mempool.submit(op).await.unwrap().id);
        }
        let mut relay = relay_on(&mempool, double.url.clone()).await;
        relay.funding = Some(gate(double.url.clone()));
        one_tick(&relay).await;
        let why = reason_of(&relay, ids[0]).await;
        assert!(why.starts_with("revoked after the funding check"), "{why}");
        assert_eq!(relay.failures.snapshot().await.0, 1);
        assert_eq!(mempool.len().await, 1, "the unread wallet's waits");
    }

    // The re-read after a refusal cannot read the code behind a wallet-code
    // attestation. Where the refusal names nobody, the attestation is
    // dead-lettered, as one whose code answers yes is, and the commit beside it
    // is queued again. Where it names a wallet that revoked, the attestation is
    // queued again with the rest.
    #[tokio::test]
    async fn an_unread_wallet_code_operation_is_dropped_only_by_a_refusal_that_names_nobody() {
        use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
        for revokes in [false, true] {
            let refused = AtomicBool::new(false);
            let double = tick_double_with(tick_chain(1_000, vec![], 0), move |method, params| {
                if method == "eth_estimateGas" && !refused.swap(true, SeqCst) {
                    return Some(crate::rpc_double::reverted());
                }
                let after = refused.load(SeqCst);
                let held = if revokes && after {
                    U256::ZERO
                } else {
                    U256::MAX
                };
                code_read(method, params, !after)
                    .or_else(|| funding_read(method, params, |_| Some(held)))
            })
            .await;
            let (mempool, commit, attestation) = commit_and_wallet_code_attestation().await;
            let mut relay = relay_on(&mempool, double.url.clone()).await;
            relay.funding = Some(gate(double.url.clone()));
            one_tick(&relay).await;
            let (dropped, said, waits) = if revokes {
                (commit, "revoked after the funding check", attestation)
            } else {
                (attestation, "nobody was named", commit)
            };
            let why = reason_of(&relay, dropped).await;
            assert!(why.contains(said), "{why}");
            assert_eq!(relay.failures.snapshot().await.0, 1, "one is dropped");
            let queued = mempool.drain().await;
            assert_eq!(crate::test_support::ids_of(&queued), vec![waits]);
        }
    }

    // A verdict is named when it dead-letters anyone or queues anyone again,
    // either alone, and a revoker or a refusing wallet's code is named with
    // no other kind beside it.
    #[test]
    fn a_refusal_that_names_anyone_leaves_the_rest_queued_and_the_named_recorded() {
        let attestation = || pending(1, wallet_code_attestation(Address::repeat_byte(0xA1)));
        let commit = || pending(2, crate::test_support::signed_canonical_commit(|_| {}));
        let order = [attestation().key, commit().key];

        assert!(!RevertVerdict::default().named());
        let only_queued = RevertVerdict {
            requeue: vec![commit()],
            ..Default::default()
        };
        assert!(only_queued.named());
        let only_dead =
            classify_deterministic_revert(&order, vec![attestation()], vec![], vec![], vec![]);
        assert!(only_dead.requeue.is_empty() && only_dead.named());

        let revoked = (attestation(), "short".to_string(), payer());
        let code = (attestation(), "no magic value".to_string());
        for (revoked, code) in [(vec![revoked], vec![]), (vec![], vec![code])] {
            let verdict =
                classify_deterministic_revert(&order, vec![commit()], revoked, vec![], code);
            let dead: Vec<u64> = verdict.dead.iter().map(|(p, ..)| p.id).collect();
            assert_eq!(dead, vec![1]);
            assert_eq!(crate::test_support::ids_of(&verdict.requeue), vec![2]);
            assert!(verdict.isolate.is_empty());
        }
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
                use alloy::consensus::Transaction;
                let (raw, tx) = sent_transaction(params);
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
            None,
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
        for ceiling in [estimate + 1_000, estimate] {
            let (double, limit) = rising_cost_double(estimate, estimate).await;
            submit_batch(
                &submit_config(double.url.clone()),
                &proved_canonical_batch(),
                ceiling,
                None,
            )
            .await
            .unwrap();
            assert_eq!(*limit.lock().unwrap(), ceiling, "capped at the ceiling");
        }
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
            None,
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
            let outcome =
                submit_batch(&submit_config(double.url.clone()), &result, budget, None).await;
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

    // A batch is sent at the node's estimate with its
    // headroom, capped at the ceiling.
    #[tokio::test]
    async fn a_batch_is_sent_at_its_estimate_with_headroom() {
        let result = proved_canonical_batch();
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
        submit_batch(&submit_config(double.url.clone()), &result, budget, None)
            .await
            .unwrap();
        assert_eq!(
            *limit.lock().unwrap(),
            500_000,
            "the estimate with its headroom"
        );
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
            None,
        )
        .await;
        assert!(landed.is_ok(), "{:?}", landed.err());
        // The canonical batch's plan, 728,268, is pinned as the relay
        // reads it (the sum worked in the integration test
        // `the_canonical_batch_is_planned_from_its_own_execution_and_fits_a_block`,
        // here with a 7-byte proof and the stream's entries counted). Worked
        // by hand from it: one more planned transfer for each of its two
        // positions, 2 × 120,000, makes the estimate 968,268; a quarter
        // over it, 968,268 / 100 × 25 = 242,050 in whole hundredths, gives
        // the limit 1,210,318.
        assert_eq!(planned, 728_268, "the canonical batch's plan");
        assert_eq!(estimate, 968_268);
        assert_eq!(
            *limit.lock().unwrap(),
            1_210_318,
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
        let items = crate::gas::SettleItems::of(&result.positions, &result.events)
            .with_stream(result.operations_bytes.len(), &input.operations);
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
        let path = figaro_test_support::repo_root()
            .join("abi")
            .join(format!("{contract}.json"));
        serde_json::from_value(figaro_test_support::read_json(&path))
            .unwrap_or_else(|e| panic!("{contract}'s ABI: {e}"))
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
    }
}
