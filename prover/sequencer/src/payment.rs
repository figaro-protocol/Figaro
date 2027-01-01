//! How an order on the batch path pays: its fee (`fee.rs`) and its share of
//! the batch's gas, out of the wallet of the party that sends it, in the
//! transaction that lands its batch.
//!
//! The party grants this relay's operator an allowance in ETH, an ERC-7710
//! delegation from its own account, whose EIP-7702 code honors it. The
//! operator redeems the delegations, pays each order's three shares and calls
//! `settleBatch` in one transaction from its own account to itself, through
//! the `execute` of its own EIP-7702 code. Every order has three transfers
//! there, the designer's, the DAO's and the founder's in that order, and a
//! redemption unless the operator is its buyer or its seller, so the
//! transaction says which order paid what ([`bundle_calldata`]). Never through Multicall3: the
//! delegation names the operator's address, and one that named Multicall3
//! could be redeemed by anyone, since Multicall3 calls for whoever asks.
//!
//! The relay holds no balance for a party and keeps no ledger. It reads
//! nothing of the allowance's kind: a delegation pays when the
//! DelegationManager redeems it, whatever limits the party's wallet put on
//! it, and the simulation of the redemption is the whole check.
//!
//! The interfaces, each verified against its source:
//! - `redeemDelegations`, `Delegation`, `Caveat` and the rule that
//!   `delegations[0].delegate` is the caller: `src/DelegationManager.sol` and
//!   `src/utils/Types.sol` of https://github.com/MetaMask/delegation-framework
//!   at v1.3.0, which is ERC-7710's `redeemDelegations`
//!   (https://eips.ethereum.org/EIPS/eip-7710).
//! - `execute(ModeCode,bytes)`, callable by the account itself
//!   (`onlyEntryPointOrSelf`), and its batch mode:
//!   `src/EIP7702/EIP7702DeleGatorCore.sol` there; the mode and the encodings
//!   of the calls are ERC-7579's (https://eips.ethereum.org/EIPS/eip-7579).
//! - `beforeHook` and `afterHook`: `src/enforcers/NativeBalanceChangeEnforcer.sol`
//!   there.
//! - The addresses: `documents/Deployments.md` there, § v1.3.0.

use alloy::providers::Provider;
use alloy::rpc::types::TransactionRequest;
use alloy::sol;
use alloy::sol_types::{SolCall, SolValue};
use alloy_primitives::{address, b256, Address, Bytes, B256, U256};
use figaro_kernel::types::{Commitment, KernelOp};
use serde::{Deserialize, Serialize};

use crate::api::read_failed;
use crate::fee::{order_fee, order_fee_shares, FeeRecipients, FeeRole, FeeShare, ProvenanceProof};
use crate::gas::ORDER_GAS_SHARE_MAX;
use crate::mempool::PendingOp;
use crate::submitter::{is_evaluated_refusal, latest_header, read_provider};

sol! {
    struct Caveat { address enforcer; bytes terms; bytes args; }

    struct Delegation {
        address delegate;
        address delegator;
        bytes32 authority;
        Caveat[] caveats;
        uint256 salt;
        bytes signature;
    }

    struct Execution { address target; uint256 value; bytes callData; }

    interface IDelegationManager {
        function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas) external;
    }

    interface IERC7579Account {
        function execute(bytes32 mode, bytes executionCalldata) external payable;
    }

    interface INativeBalanceChangeEnforcer {
        function beforeHook(bytes terms, bytes args, bytes32 mode, bytes executionCallData, bytes32 delegationHash, address delegator, address redeemer) external;
        function afterHook(bytes terms, bytes args, bytes32 mode, bytes executionCallData, bytes32 delegationHash, address delegator, address redeemer) external;
    }

    #[sol(rpc)]
    interface IKeyRegistry {
        function standing(bytes32 kind, bytes32 key) external view returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn);
    }
}

/// `DelegationManager`, v1.3.0, the same address on every chain.
pub const DELEGATION_MANAGER: Address = address!("db9B1e94B5b69Df7e401DDbedE43491141047dB3");
/// `NativeBalanceChangeEnforcer`, v1.3.0, the same address on every chain.
pub const NATIVE_BALANCE_CHANGE_ENFORCER: Address =
    address!("bD7B277507723490Cd50b12EaaFe87C616be6880");

/// ERC-7579's mode for a batch that reverts whole when one call fails.
const MODE_BATCH: B256 = b256!("0100000000000000000000000000000000000000000000000000000000000000");
/// ERC-7579's mode for one call that must succeed: the only one the ETH
/// allowances take (`onlySingleCallTypeMode`, `onlyDefaultExecutionMode`).
const MODE_SINGLE: B256 = B256::ZERO;

/// `keccak256("figaro:process-design")`: the kind a process design is
/// registered under (`PROCESS_DESIGN_KIND`, `sdk/src/registries/abis.ts`).
pub const PROCESS_DESIGN_KIND: B256 =
    b256!("e1e691c201cae3f35548b0c75c754b477c10410859b8ac3e7aba2cb16327d617");

/// The longest delegation this relay takes, in bytes: a fixed ETH allowance
/// signed by a key is 672, and each further caveat a few hundred.
pub const MAX_DELEGATION_BYTES: usize = 4_096;

/// The gas limit of the trial transfer that asks a recipient whether it takes
/// its share: the transfer's own 21,000 and the state gas of an account it
/// creates (EIP-8037) included, so about 279,000 is left for the recipient's
/// account. A recipient that needs more refuses its share, which goes to the
/// DAO. The SDK holds the same figure (`ORDER_FEE_RECIPIENT_GAS`,
/// `sdk/src/orderFee.ts`).
const RECIPIENT_GAS: u64 = 300_000;

/// What a commit's sender hands the relay beside the operation.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrderPayment {
    /// The agreement's provenance leaf, opened against the signed
    /// `checkout_hash`: it names the process design whose designer is paid.
    /// Absent, the designer's share goes to the DAO.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provenance: Option<ProvenanceProof>,
    /// The delegation to this relay's operator, as the wallet returned it: the
    /// `context` of ERC-7715's answer. Not needed, and not redeemed, where
    /// the operator is itself a party of the order and pays from its own
    /// account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delegation: Option<Bytes>,
}

/// What this relay needs to be paid, and what it pays.
#[derive(Clone, Debug)]
pub struct PaymentGate {
    pub rpc_url: String,
    /// The account of `SEQUENCER_PRIVATE_KEY`: it redeems, pays and settles.
    pub operator: Address,
    pub dao: Address,
    pub founder: Address,
    /// The list of keys a design's designer is read from.
    pub key_registry: Address,
    pub delegation_manager: Address,
    pub balance_enforcer: Address,
    /// How far over the latest base fee a quote reaches, in percent.
    pub base_fee_headroom_pct: u64,
    /// How long the operator asks an allowance to stand, in seconds.
    pub landing_secs: u64,
}

/// `BASE_FEE_HEADROOM_PCT` when the operator sets none.
pub const DEFAULT_BASE_FEE_HEADROOM_PCT: u64 = 100;

/// `LANDING_SECS` when the operator sets none.
pub const DEFAULT_LANDING_SECS: u64 = 3_600;

/// The operator's terms, served on `GET /quote`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Quote {
    /// The account the allowance is granted to.
    pub operator: Address,
    /// The DelegationManager this relay redeems at.
    pub delegation_manager: Address,
    /// The recipients of the DAO's and the founder's shares.
    pub dao: Address,
    pub founder: Address,
    /// The latest block's base fee.
    pub base_fee_per_gas: U256,
    /// The highest base fee the quote holds for.
    pub max_base_fee_per_gas: U256,
    /// The most gas an order is charged as its share of a batch: what a batch
    /// of that order alone is planned at.
    pub max_gas_share: u64,
    /// How long the allowance has to stand for the order to land, in seconds.
    pub landing_secs: u64,
}

/// One order's payment, as a batch carries it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Charge {
    /// The party's delegation; `None` where the operator is a party of the
    /// order, whatever came beside it.
    pub delegation: Option<Bytes>,
    /// The order's share of the batch's gas, in wei.
    pub gas_share: U256,
    pub shares: Vec<FeeShare>,
}

impl Charge {
    /// What the party pays: the order's fee and its share of the gas.
    pub fn amount(&self) -> U256 {
        self.shares
            .iter()
            .fold(self.gas_share, |sum, share| sum + share.value)
    }
}

/// Whether the operator is itself the buyer or the seller of `c`. It then
/// pays for the order from its own account, and no delegation is redeemed for
/// it, whether or not one came beside the order: an order has a redemption in
/// the landing transaction exactly when its operator is no party of it.
fn operator_is_party(gate: &PaymentGate, c: &Commitment) -> bool {
    gate.operator == c.buyer || gate.operator == c.seller
}

/// The delegation `c`'s charge redeems: the one beside the order, and none
/// where the operator pays for it itself.
fn delegation_of(
    gate: &PaymentGate,
    c: &Commitment,
    payment: Option<&OrderPayment>,
) -> Option<Bytes> {
    if operator_is_party(gate, c) {
        return None;
    }
    payment.and_then(|p| p.delegation.clone())
}

/// Who pays for `c` under `payment`, or why nobody this relay takes does.
/// An operator that is a party of the order pays. Otherwise the payer is the
/// root delegator, whose ETH the redemption moves, and it is the order's
/// buyer or its seller: an order somebody else pays for costs its sender
/// nothing, and a fake one then pays the designer who sent it
/// (`docs/DESIGN_DECISIONS.md` § 62). The delegation is to the operator's own
/// address: one to any delegate could be redeemed by anyone.
pub fn payer_of(
    gate: &PaymentGate,
    c: &Commitment,
    payment: Option<&OrderPayment>,
) -> Result<Address, String> {
    if operator_is_party(gate, c) {
        return Ok(gate.operator);
    }
    let Some(context) = payment.and_then(|p| p.delegation.as_ref()) else {
        return Err(format!(
            "the order carries no payment: grant {} the allowance GET /quote states, or send the order on the direct path",
            gate.operator
        ));
    };
    if context.len() > MAX_DELEGATION_BYTES {
        return Err(format!(
            "the delegation is {} bytes, and this relay takes at most {MAX_DELEGATION_BYTES}",
            context.len()
        ));
    }
    let chain = Vec::<Delegation>::abi_decode(context)
        .map_err(|_| "the delegation is not an encoded list of delegations".to_string())?;
    let (Some(leaf), Some(root)) = (chain.first(), chain.last()) else {
        return Err("the delegation holds no delegation".to_string());
    };
    if leaf.delegate != gate.operator {
        return Err(format!(
            "the delegation is to {}, and this relay redeems as {}",
            leaf.delegate, gate.operator
        ));
    }
    if root.delegator != c.buyer && root.delegator != c.seller {
        return Err(format!(
            "the delegation is from {}, which is neither the order's buyer nor its seller: a party of the order pays for it",
            root.delegator
        ));
    }
    Ok(root.delegator)
}

/// The calls that pull what the parties of `charges` pay and, when `settle`
/// is given, pay each order's shares and land it, as the calldata of the
/// operator account's own `execute`. Any call that fails reverts them all.
/// With no `settle` they are the redemptions alone, as a check before the
/// batch is formed simulates them.
///
/// Each order has three transfers, the designer's, the DAO's and the
/// founder's in that order, so a reader of the transaction takes the shares
/// of the batch's commits three by three. A share paid to the DAO for want
/// of its recipient is there at its own value, as the fee's rule gives it
/// (`fee::order_fee_shares`). A share of zero wei, which that rule leaves
/// out, is a transfer of zero wei to the DAO in its place.
///
/// The redemptions stand between the two hooks of the balance enforcer, which
/// reverts unless the operator's balance grew by their sum. A delegation says
/// what the operator may pull, and the party's own account code does the
/// paying: code that answers and pays nothing would otherwise have the
/// operator pay the order's fee, and a designer sending itself fake orders
/// would be paid for each.
pub fn bundle_calldata(
    gate: &PaymentGate,
    charges: &[Charge],
    settle: Option<(Address, Bytes)>,
) -> Bytes {
    let call = |target: Address, value: U256, call_data: Bytes| Execution {
        target,
        value,
        callData: call_data,
    };
    let mut calls = Vec::new();
    let pulled: Vec<(&Bytes, U256)> = charges
        .iter()
        .filter_map(|c| c.delegation.as_ref().map(|d| (d, c.amount())))
        .collect();
    if !pulled.is_empty() {
        let total = pulled.iter().fold(U256::ZERO, |sum, (_, v)| sum + *v);
        // 53 packed bytes: zero for an increase, the account, the amount.
        let terms = Bytes::from((false, gate.operator, total).abi_encode_packed());
        // The enforcer's two hooks take the same arguments, each in the type
        // the interface generates for it.
        let before = INativeBalanceChangeEnforcer::beforeHookCall {
            terms: terms.clone(),
            args: Bytes::new(),
            mode: MODE_SINGLE,
            executionCallData: Bytes::new(),
            delegationHash: B256::ZERO,
            delegator: gate.operator,
            redeemer: gate.operator,
        };
        let after = INativeBalanceChangeEnforcer::afterHookCall {
            terms,
            args: Bytes::new(),
            mode: MODE_SINGLE,
            executionCallData: Bytes::new(),
            delegationHash: B256::ZERO,
            delegator: gate.operator,
            redeemer: gate.operator,
        };
        let redeem = IDelegationManager::redeemDelegationsCall {
            permissionContexts: pulled.iter().map(|(d, _)| (*d).clone()).collect(),
            modes: vec![MODE_SINGLE; pulled.len()],
            // One transfer to the operator, with no calldata.
            executionCallDatas: pulled
                .iter()
                .map(|(_, v)| Bytes::from((gate.operator, *v).abi_encode_packed()))
                .collect(),
        };
        calls.push(call(
            gate.balance_enforcer,
            U256::ZERO,
            before.abi_encode().into(),
        ));
        calls.push(call(
            gate.delegation_manager,
            U256::ZERO,
            redeem.abi_encode().into(),
        ));
        calls.push(call(
            gate.balance_enforcer,
            U256::ZERO,
            after.abi_encode().into(),
        ));
    }
    if let Some((target, call_data)) = settle {
        for charge in charges {
            for role in [FeeRole::Designer, FeeRole::Dao, FeeRole::Founder] {
                let (to, value) = charge
                    .shares
                    .iter()
                    .find(|share| share.role == role)
                    .map_or((gate.dao, U256::ZERO), |share| (share.to, share.value));
                calls.push(call(to, value, Bytes::new()));
            }
        }
        calls.push(call(target, U256::ZERO, call_data));
    }
    IERC7579Account::executeCall {
        mode: MODE_BATCH,
        executionCalldata: calls.abi_encode().into(),
    }
    .abi_encode()
    .into()
}

/// Ask the latest block whether `call` succeeds. The outer `Err` is a read
/// failure; the inner one the chain's refusal.
async fn ask(
    provider: &impl Provider,
    what: &str,
    call: TransactionRequest,
) -> Result<Result<(), String>, String> {
    match provider.call(call).await {
        Ok(_) => Ok(Ok(())),
        Err(e) if is_evaluated_refusal(&e.to_string()) => {
            Ok(Err(crate::api::without_urls(&e.to_string())))
        }
        Err(e) => Err(read_failed(what, &e)),
    }
}

/// Simulate the redemptions of `charges` together, as the landing makes them.
async fn simulate(
    gate: &PaymentGate,
    provider: &impl Provider,
    charges: &[Charge],
) -> Result<Result<(), String>, String> {
    if charges.iter().all(|c| c.delegation.is_none()) {
        return Ok(Ok(()));
    }
    let call = TransactionRequest::default()
        .from(gate.operator)
        .to(gate.operator)
        .input(bundle_calldata(gate, charges, None).into());
    ask(provider, "the payment's simulation", call).await
}

/// The contracts the landing calls that hold no code, each by its role.
pub async fn missing_code(gate: &PaymentGate) -> Result<Vec<(&'static str, Address)>, String> {
    let provider = read_provider(&gate.rpc_url)?;
    let mut missing = Vec::new();
    for (role, address) in [
        ("operator", gate.operator),
        ("DelegationManager", gate.delegation_manager),
        ("NativeBalanceChangeEnforcer", gate.balance_enforcer),
        ("KeyRegistry", gate.key_registry),
        // The DAO's address must hold code (`docs/DESIGN_DECISIONS.md` § 62):
        // it takes its own share and every share nobody else can take.
        ("DAO", gate.dao),
    ] {
        let code = provider
            .get_code_at(address)
            .await
            .map_err(|e| read_failed(role, &e))?;
        if code.is_empty() {
            missing.push((role, address));
        }
    }
    Ok(missing)
}

/// The latest block's base fee, which the order fee is defined by.
pub async fn read_base_fee(rpc_url: &str) -> Result<u64, String> {
    latest_header(rpc_url)
        .await?
        .base_fee_per_gas
        .ok_or_else(|| {
            "the latest block has no base fee: the order fee is defined by it".to_string()
        })
}

/// The operator's terms at the latest base fee.
pub async fn quote(gate: &PaymentGate) -> Result<Quote, String> {
    let base_fee = U256::from(read_base_fee(&gate.rpc_url).await?);
    Ok(Quote {
        operator: gate.operator,
        delegation_manager: gate.delegation_manager,
        dao: gate.dao,
        founder: gate.founder,
        base_fee_per_gas: base_fee,
        max_base_fee_per_gas: base_fee * U256::from(100 + gate.base_fee_headroom_pct)
            / U256::from(100u64),
        max_gas_share: ORDER_GAS_SHARE_MAX,
        landing_secs: gate.landing_secs,
    })
}

/// The commit `op` is, with what pays for it.
fn commit_of(op: &PendingOp) -> Option<&Commitment> {
    match &op.op {
        KernelOp::Commit { commitment, .. } => Some(commitment),
        _ => None,
    }
}

/// The most `op`'s order can be charged at `base_fee`: its fee, whole, and
/// the largest share of the gas. What a check before the batch is formed asks
/// the party's allowance for.
fn most(
    gate: &PaymentGate,
    c: &Commitment,
    payment: Option<&OrderPayment>,
    base_fee: u64,
) -> Charge {
    Charge {
        delegation: delegation_of(gate, c, payment),
        gas_share: U256::from(ORDER_GAS_SHARE_MAX) * U256::from(base_fee),
        // The recipients are read once the batch is proved; until then only
        // the sum counts, and the check transfers nothing.
        shares: fee_shares(gate, c, base_fee, None, &[]),
    }
}

/// The shares of `c`'s order fee at `base_fee`, the designer's to
/// `designer`: what `refuses` names goes to the DAO (`order_fee_shares`).
fn fee_shares(
    gate: &PaymentGate,
    c: &Commitment,
    base_fee: u64,
    designer: Option<Address>,
    refuses: &[Address],
) -> Vec<FeeShare> {
    let recipients = FeeRecipients {
        designer,
        dao: gate.dao,
        founder: gate.founder,
    };
    let fee = order_fee(c.process_id == B256::ZERO, base_fee);
    order_fee_shares(fee, &recipients, refuses)
}

/// The latest base fee and a provider of the gate's chain, the fee read
/// first: what every judgement of a payment starts from.
async fn base_fee_and_provider(gate: &PaymentGate) -> Result<(u64, impl Provider + Clone), String> {
    Ok((
        read_base_fee(&gate.rpc_url).await?,
        read_provider(&gate.rpc_url)?,
    ))
}

/// [`most`], as the simulation of the redemption alone carries it: the whole
/// amount to the operator and no share paid on.
fn pull_of(charge: Charge) -> Charge {
    Charge {
        gas_share: charge.amount(),
        shares: Vec::new(),
        delegation: charge.delegation,
    }
}

/// Why the door refuses a commit's payment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refused {
    /// The provenance leaf is false.
    Provenance(String),
    /// Nobody pays, or the allowance does not cover the order.
    Unpaid(String),
}

/// Check at the door that `c` is paid for: its provenance leaf opens against
/// the signed `checkout_hash`, a party of the order pays, and the allowance
/// covers the most the order can cost at the latest base fee. The outer `Err`
/// is a read failure, the inner one the refusal.
pub async fn check_payment(
    gate: &PaymentGate,
    c: &Commitment,
    payment: Option<&OrderPayment>,
) -> Result<Result<(), Refused>, String> {
    if let Some(proof) = payment.and_then(|p| p.provenance.as_ref()) {
        if !proof.opens(&c.checkout_hash) {
            return Ok(Err(Refused::Provenance(
                "the provenance leaf is not in the agreement the order's checkoutHash signs"
                    .to_string(),
            )));
        }
    }
    if let Err(refused) = payer_of(gate, c, payment) {
        return Ok(Err(Refused::Unpaid(refused)));
    }
    let (base_fee, provider) = base_fee_and_provider(gate).await?;
    let charge = pull_of(most(gate, c, payment, base_fee));
    let amount = charge.amount();
    Ok(simulate(gate, &provider, &[charge])
        .await?
        .map_err(|why| {
            Refused::Unpaid(format!(
                "the allowance does not pay the {amount} wei the order can cost at the latest base fee: {why}"
            ))
        }))
}

/// What [`filter_paid_commits`] makes of a batch's operations.
#[derive(Debug, Default)]
pub struct Paid {
    /// The operations to batch, in their order.
    pub kept: Vec<PendingOp>,
    /// The commits whose payment fails, each with the reason and its payer
    /// (the order's buyer where nobody pays).
    pub unpaid: Vec<(PendingOp, String, Address)>,
    /// The commits whose payment could not be asked of the chain.
    pub unread: Vec<(PendingOp, String)>,
}

/// Leave out of `ops` every commit whose payment fails, against the latest
/// block. The redemptions are simulated together, in the batch's order, since
/// two orders may draw on one allowance or one balance; when they do not all
/// pass, each is judged after the ones kept before it. Every other operation
/// passes. `None` (a relay that takes no commit, or the prove-only dry run)
/// passes everything.
pub async fn filter_paid_commits(gate: Option<&PaymentGate>, ops: Vec<PendingOp>) -> Paid {
    let mut paid = Paid::default();
    let Some(gate) = gate else {
        paid.kept = ops;
        return paid;
    };
    let mut payable = Vec::with_capacity(ops.len());
    for op in ops {
        match commit_of(&op).map(|c| (c.buyer, payer_of(gate, c, op.payment.as_ref()))) {
            Some((buyer, Err(why))) => paid.unpaid.push((op, why, buyer)),
            Some((_, Ok(payer))) => payable.push((op, Some(payer))),
            None => payable.push((op, None)),
        }
    }
    if payable.iter().all(|(_, payer)| payer.is_none()) {
        paid.kept = payable.into_iter().map(|(op, _)| op).collect();
        return paid;
    }
    let (base_fee, provider) = match base_fee_and_provider(gate).await {
        Ok(read) => read,
        Err(why) => {
            for (op, payer) in payable {
                match payer {
                    Some(_) => paid.unread.push((op, why.clone())),
                    None => paid.kept.push(op),
                }
            }
            return paid;
        }
    };
    let pull = |op: &PendingOp| {
        commit_of(op).map(|c| pull_of(most(gate, c, op.payment.as_ref(), base_fee)))
    };
    let all: Vec<Charge> = payable.iter().filter_map(|(op, _)| pull(op)).collect();
    if simulate(gate, &provider, &all).await == Ok(Ok(())) {
        paid.kept = payable.into_iter().map(|(op, _)| op).collect();
        return paid;
    }
    let mut charges: Vec<Charge> = Vec::with_capacity(all.len());
    for (op, payer) in payable {
        let (Some(payer), Some(charge)) = (payer, pull(&op)) else {
            paid.kept.push(op);
            continue;
        };
        charges.push(charge);
        match simulate(gate, &provider, &charges).await {
            Ok(Ok(())) => paid.kept.push(op),
            Ok(Err(why)) => {
                charges.pop();
                paid.unpaid
                    .push((op, format!("the order's payment fails: {why}"), payer));
            }
            Err(why) => {
                charges.pop();
                paid.unread.push((op, why));
            }
        }
    }
    paid
}

/// Each commit's payment in a proved batch, at the latest base fee, with the
/// most gas it can be charged (`submitter::submit_batch` sets the share of
/// the batch's own). The designer is whoever registered the design the
/// provenance leaf names, while the deposit stands; a designer or a founder
/// whose account refuses its share has it paid to the DAO, and a DAO that
/// refuses is an error, on which nothing is sent: the rule of `planOrderFee`
/// (`sdk/src/orderFee.ts`). The DAO is asked for a transfer of zero wei too:
/// the landing sends it one in the place of each share of zero wei
/// ([`bundle_calldata`]).
pub async fn plan_charges(
    gate: &PaymentGate,
    ops: &[PendingOp],
) -> Result<(Vec<Charge>, u64), String> {
    let (base_fee, provider) = base_fee_and_provider(gate).await?;
    let registry = IKeyRegistry::new(gate.key_registry, &provider);
    // An account is asked once for a transfer that carries ETH and once for
    // one of zero wei: it may take one and refuse the other.
    let mut judged: std::collections::HashMap<(Address, bool), bool> =
        std::collections::HashMap::new();
    let mut charges = Vec::new();
    for op in ops {
        let Some(c) = commit_of(op) else { continue };
        let payment = op.payment.as_ref();
        let designer = match payment.and_then(|p| p.provenance.as_ref()) {
            Some(proof) if proof.opens(&c.checkout_hash) => {
                let standing = registry
                    .standing(PROCESS_DESIGN_KIND, proof.process_design_hash)
                    .call()
                    .await
                    .map_err(|e| read_failed("the design's registration", &e))?;
                (standing.registeredAt != 0 && !standing.depositWithdrawn)
                    .then_some(standing.registeredBy)
            }
            _ => None,
        };
        let mut refuses = Vec::new();
        let offered = fee_shares(gate, c, base_fee, designer, &[]);
        let asked = offered
            .iter()
            .map(|share| (share.to, share.value))
            .chain([(gate.dao, U256::ZERO)]);
        for (to, value) in asked {
            let accepts = match judged.get(&(to, value.is_zero())) {
                Some(accepts) => *accepts,
                None => {
                    let call = TransactionRequest::default()
                        .from(gate.operator)
                        .to(to)
                        .value(value)
                        .gas_limit(RECIPIENT_GAS);
                    let accepts = ask(&provider, "a share's simulation", call).await?.is_ok();
                    judged.insert((to, value.is_zero()), accepts);
                    accepts
                }
            };
            if !accepts && !refuses.contains(&to) {
                refuses.push(to);
            }
        }
        if refuses.contains(&gate.dao) {
            return Err(format!(
                "the DAO's address {} refused its share of the order fee: nothing was sent",
                gate.dao
            ));
        }
        charges.push(Charge {
            shares: fee_shares(gate, c, base_fee, designer, &refuses),
            ..most(gate, c, payment, base_fee)
        });
    }
    Ok((charges, base_fee))
}

/// The calls of a landing bundle, read back from the operator account's
/// `execute`.
#[cfg(test)]
pub(crate) fn calls_of(input: &[u8]) -> Vec<Execution> {
    let call = IERC7579Account::executeCall::abi_decode(input).expect("the operator's execute");
    assert_eq!(call.mode, MODE_BATCH, "a batch that reverts whole");
    Vec::<Execution>::abi_decode(&call.executionCalldata).expect("the batch's calls")
}

/// The delegations a bundle redeems, each with what it pays the redeemer.
#[cfg(test)]
pub(crate) fn redemptions_of(calls: &[Execution]) -> Vec<(Bytes, U256)> {
    calls
        .iter()
        .filter(|c| c.target == DELEGATION_MANAGER)
        .flat_map(|c| {
            let redeem = IDelegationManager::redeemDelegationsCall::abi_decode(&c.callData)
                .expect("a redemption");
            assert!(redeem.modes.iter().all(|m| *m == MODE_SINGLE));
            redeem
                .permissionContexts
                .into_iter()
                .zip(redeem.executionCallDatas)
                .map(|(context, execution)| {
                    assert_eq!(execution.len(), 52, "a transfer with no calldata");
                    (context, U256::from_be_slice(&execution[20..52]))
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

/// A delegation from `delegator` to `delegate`, told apart by `mark`.
#[cfg(test)]
pub(crate) fn test_delegation(delegate: Address, delegator: Address, mark: u8) -> Bytes {
    vec![Delegation {
        delegate,
        delegator,
        authority: B256::repeat_byte(0xff),
        caveats: Vec::new(),
        salt: U256::from(mark),
        signature: Bytes::from(vec![mark; 65]),
    }]
    .abi_encode()
    .into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc_double::{
        block_at, call_of, callee_of, code_answer, hex_value, reverted, serve, unserved, RpcDouble,
        BASE_FEE,
    };
    use crate::test_support::{
        commitment_of, ids_of, signed_canonical_commit, test_gate, MULTICALL3, UNREACHABLE_RPC,
    };
    use alloy_primitives::keccak256;
    use figaro_kernel::kernel::format_leaf;

    const DESIGNER: Address = Address::repeat_byte(0xde);

    fn commit(salt: u64, checkout_hash: B256) -> KernelOp {
        signed_canonical_commit(|c| {
            c.salt = U256::from(salt);
            c.checkout_hash = checkout_hash;
        })
    }

    fn pending(id: u64, op: KernelOp, payment: Option<OrderPayment>) -> PendingOp {
        PendingOp {
            payment,
            ..crate::test_support::pending(id, op)
        }
    }

    fn paid_by(delegation: Bytes) -> Option<OrderPayment> {
        Some(OrderPayment {
            provenance: None,
            delegation: Some(delegation),
        })
    }

    /// A one-leaf agreement that names `design`: its root is the leaf.
    fn provenance(design: B256) -> (ProvenanceProof, B256) {
        let agreement = B256::repeat_byte(0xa9);
        let bytes = figaro_test_support::provenance_leaf_bytes(&agreement, &design);
        let proof = ProvenanceProof {
            agreement_hash: agreement,
            process_design_hash: design,
            inclusion_proof: Vec::new(),
        };
        (
            proof,
            format_leaf(&crate::fee::PROVENANCE_LEAF_KEY, &keccak256(&bytes)),
        )
    }

    /// A chain where each delegation pays up to its limit in one transaction,
    /// the designs in `standing` answer as they are given, and the accounts
    /// in `refuse` take no ETH.
    async fn chain(
        limits: Vec<(Bytes, U256)>,
        standing: Vec<(B256, bool)>,
        refuse: Vec<Address>,
    ) -> RpcDouble {
        let gate = test_gate(String::new());
        serve(move |method, params| match method {
            "eth_getBlockByNumber" => Ok(block_at(1)),
            "eth_call" => {
                let to = callee_of(params);
                if to == gate.key_registry {
                    let (_, input) = call_of(params);
                    let ask = IKeyRegistry::standingCall::abi_decode(&input).unwrap();
                    assert_eq!(ask.kind, PROCESS_DESIGN_KIND);
                    let found = standing.iter().find(|(design, _)| *design == ask.key);
                    let answer = match found {
                        Some((_, withdrawn)) => (DESIGNER, 7u64, *withdrawn),
                        None => (Address::ZERO, 0u64, false),
                    };
                    return Ok(hex_value(&answer.abi_encode()));
                }
                if to != gate.operator {
                    // A share's own transfer.
                    return if refuse.contains(&to) {
                        reverted()
                    } else {
                        Ok(serde_json::json!("0x"))
                    };
                }
                let (_, input) = call_of(params);
                let mut drawn: Vec<(Bytes, U256)> = Vec::new();
                for (context, value) in redemptions_of(&calls_of(&input)) {
                    match drawn.iter_mut().find(|(c, _)| *c == context) {
                        Some((_, sum)) => *sum += value,
                        None => drawn.push((context, value)),
                    }
                }
                let pays = drawn
                    .iter()
                    .all(|(c, sum)| limits.iter().any(|(l, limit)| l == c && sum <= limit));
                if pays {
                    Ok(serde_json::json!("0x"))
                } else {
                    reverted()
                }
            }
            other => unserved(other),
        })
        .await
    }

    /// What the most one root commit costs at the double's base fee.
    fn most_of_a_root() -> U256 {
        order_fee(true, BASE_FEE) + U256::from(ORDER_GAS_SHARE_MAX) * U256::from(BASE_FEE)
    }

    /// A party of the order pays, by a delegation to this operator's own
    /// address, or the operator does where it is the party, with no
    /// redemption even when a delegation came beside the order. Anyone else's
    /// delegation, one to another account or to whoever redeems it, and bytes
    /// that are no delegation are refused.
    #[test]
    fn only_a_party_of_the_order_pays_and_only_this_operator_redeems() {
        let op = commit(1, B256::ZERO);
        let c = commitment_of(&op);
        let gate = test_gate(String::new());
        for party in [c.buyer, c.seller] {
            assert_eq!(
                payer_of(
                    &gate,
                    c,
                    paid_by(test_delegation(gate.operator, party, 1)).as_ref()
                ),
                Ok(party)
            );
            let party_operates = PaymentGate {
                operator: party,
                ..gate.clone()
            };
            // The operator pays for its own order, and redeems nothing for
            // it, whether or not a delegation came beside it.
            let other = if party == c.buyer { c.seller } else { c.buyer };
            for payment in [
                None,
                paid_by(test_delegation(party, other, 1)),
                paid_by(Bytes::from_static(b"\x01\x02")),
            ] {
                assert_eq!(payer_of(&party_operates, c, payment.as_ref()), Ok(party));
                assert_eq!(
                    most(&party_operates, c, payment.as_ref(), BASE_FEE).delegation,
                    None
                );
            }
            assert!(most(
                &gate,
                c,
                paid_by(test_delegation(gate.operator, party, 1)).as_ref(),
                BASE_FEE
            )
            .delegation
            .is_some());
        }
        // ANY_DELEGATE of the framework's Constants.sol, and Multicall3.
        let anyone = address!("0000000000000000000000000000000000000a11");
        for (delegation, why) in [
            (
                test_delegation(gate.operator, Address::repeat_byte(0x99), 1),
                "neither the order's buyer nor its seller",
            ),
            (test_delegation(anyone, c.buyer, 1), "redeems as"),
            (test_delegation(MULTICALL3, c.buyer, 1), "redeems as"),
            (
                Vec::<Delegation>::new().abi_encode().into(),
                "holds no delegation",
            ),
            (Bytes::from_static(b"\x01\x02"), "not an encoded list"),
            (vec![0; MAX_DELEGATION_BYTES + 1].into(), "takes at most"),
        ] {
            let refused = payer_of(&gate, c, paid_by(delegation).as_ref()).unwrap_err();
            assert!(refused.contains(why), "{refused}");
        }
        // At the limit itself the size is taken: these bytes are refused for
        // what they hold, never for their length.
        let at_limit = payer_of(
            &gate,
            c,
            paid_by(vec![0; MAX_DELEGATION_BYTES].into()).as_ref(),
        )
        .unwrap_err();
        assert!(!at_limit.contains("takes at most"), "{at_limit}");
        assert!(payer_of(&gate, c, None)
            .unwrap_err()
            .contains("carries no payment"));
    }

    /// The door refuses a false provenance leaf before it asks the chain
    /// anything, and takes the true one whose allowance pays; one wei short
    /// of the most the order can cost is unpaid.
    #[tokio::test]
    async fn the_door_refuses_a_false_provenance_leaf_and_a_short_allowance() {
        let (proof, root) = provenance(B256::repeat_byte(0x01));
        let op = commit(1, root);
        let c = commitment_of(&op);
        let delegation = test_delegation(test_gate(String::new()).operator, c.buyer, 1);
        let pays = |provenance| OrderPayment {
            provenance: Some(provenance),
            delegation: Some(delegation.clone()),
        };

        let unreachable = test_gate(UNREACHABLE_RPC.to_string());
        let false_proof = ProvenanceProof {
            process_design_hash: B256::repeat_byte(0x02),
            ..proof.clone()
        };
        let refused = check_payment(&unreachable, c, Some(&pays(false_proof)))
            .await
            .expect("judged with no read of the chain");
        assert!(
            matches!(refused, Err(Refused::Provenance(_))),
            "{refused:?}"
        );

        let enough = chain(vec![(delegation.clone(), most_of_a_root())], vec![], vec![]).await;
        assert_eq!(
            check_payment(
                &test_gate(enough.url.clone()),
                c,
                Some(&pays(proof.clone()))
            )
            .await,
            Ok(Ok(()))
        );
        let short = most_of_a_root() - U256::from(1u64);
        let short = chain(vec![(delegation.clone(), short)], vec![], vec![]).await;
        let refused = check_payment(&test_gate(short.url.clone()), c, Some(&pays(proof)))
            .await
            .unwrap();
        assert!(matches!(refused, Err(Refused::Unpaid(_))), "{refused:?}");
    }

    /// A commit whose payment fails is left out of the batch, alone and with
    /// its reason: one that carries no payment, one whose allowance does not
    /// pay, and the second to draw on an allowance that covers one order. A
    /// chain that cannot be asked defers the commits, and says nothing
    /// against them.
    #[tokio::test]
    async fn an_unpaid_commit_is_left_out_of_the_batch() {
        let party = commitment_of(&commit(1, B256::ZERO)).buyer;
        let operator = test_gate(String::new()).operator;
        let (good, bad, once) = (
            test_delegation(operator, party, 1),
            test_delegation(operator, party, 2),
            test_delegation(operator, party, 3),
        );
        let resolve = figaro_prove_test::build_canonical_batch_input()
            .operations
            .into_iter()
            .find(|op| !matches!(op, KernelOp::Commit { .. }))
            .unwrap();
        let ops = vec![
            pending(1, commit(1, B256::ZERO), None),
            pending(2, commit(2, B256::ZERO), paid_by(good.clone())),
            pending(3, commit(3, B256::ZERO), paid_by(bad)),
            pending(4, commit(4, B256::ZERO), paid_by(once.clone())),
            pending(5, commit(5, B256::ZERO), paid_by(once.clone())),
            pending(6, resolve, None),
        ];
        let double = chain(
            vec![(good, most_of_a_root()), (once, most_of_a_root())],
            vec![],
            vec![],
        )
        .await;
        let paid = filter_paid_commits(Some(&test_gate(double.url.clone())), ops.clone()).await;
        assert_eq!(ids_of(&paid.kept), vec![2, 4, 6]);
        assert_eq!(
            paid.unpaid
                .iter()
                .map(|(p, _, who)| (p.id, *who))
                .collect::<Vec<_>>(),
            vec![(1, party), (3, party), (5, party)]
        );
        assert!(paid.unread.is_empty());

        let down = test_gate(UNREACHABLE_RPC.to_string());
        let paid = filter_paid_commits(Some(&down), ops[1..].to_vec()).await;
        assert_eq!(ids_of(&paid.kept), vec![6]);
        assert!(paid.unpaid.is_empty());
        assert_eq!(paid.unread.len(), 4);
    }

    /// The designer of a standing design is paid; one whose deposit is
    /// withdrawn, one nobody registered, an order that names none and a
    /// designer or a founder whose account refuses ETH have their share paid
    /// to the DAO, at its own value and in its own place beside the DAO's
    /// own, and the fee is the same every time. A DAO that refuses sends
    /// nothing.
    #[tokio::test]
    async fn a_share_nobody_can_take_goes_to_the_dao_and_the_fee_stays_whole() {
        let (standing, standing_root) = provenance(B256::repeat_byte(0x01));
        let (withdrawn, withdrawn_root) = provenance(B256::repeat_byte(0x02));
        let (unknown, unknown_root) = provenance(B256::repeat_byte(0x03));
        let gate = test_gate(String::new());
        let designs = vec![
            (standing.process_design_hash, false),
            (withdrawn.process_design_hash, true),
        ];
        let fee = order_fee(true, BASE_FEE);
        let part = |pct: u64| fee * U256::from(pct) / U256::from(100u64);
        let (d, a) = (part(60), part(30));
        let f = fee - d - a;
        let whole = vec![(DESIGNER, d), (gate.dao, a), (gate.founder, f)];
        let no_designer = vec![(gate.dao, d), (gate.dao, a), (gate.founder, f)];
        for (root, proof, refuse, expected) in [
            (standing_root, Some(standing.clone()), vec![], whole),
            (withdrawn_root, Some(withdrawn), vec![], no_designer.clone()),
            (unknown_root, Some(unknown), vec![], no_designer.clone()),
            (B256::ZERO, None, vec![], no_designer.clone()),
            (
                standing_root,
                Some(standing.clone()),
                vec![DESIGNER],
                no_designer,
            ),
            (
                standing_root,
                Some(standing.clone()),
                vec![gate.founder],
                vec![(DESIGNER, d), (gate.dao, a), (gate.dao, f)],
            ),
        ] {
            let double = chain(vec![], designs.clone(), refuse).await;
            let payment = OrderPayment {
                provenance: proof,
                delegation: None,
            };
            let ops = [pending(1, commit(1, root), Some(payment))];
            let (charges, base_fee) = plan_charges(&test_gate(double.url.clone()), &ops)
                .await
                .unwrap();
            assert_eq!(base_fee, BASE_FEE);
            let paid: Vec<(Address, U256)> =
                charges[0].shares.iter().map(|s| (s.to, s.value)).collect();
            assert_eq!(paid, expected);
            assert_eq!(paid.iter().fold(U256::ZERO, |sum, (_, v)| sum + *v), fee);
        }
        let double = chain(vec![], designs, vec![gate.dao]).await;
        let ops = [pending(1, commit(1, B256::ZERO), None)];
        let refused = plan_charges(&test_gate(double.url.clone()), &ops)
            .await
            .unwrap_err();
        assert!(refused.contains("refused its share"), "{refused}");
    }

    /// At a base fee of zero the fee is nothing and the DAO has no share, yet
    /// the landing sends it the order's three transfers of zero wei: it is
    /// asked, and one that refuses sends nothing.
    #[tokio::test]
    async fn the_dao_is_asked_where_the_fee_gives_it_no_share() {
        let dao = test_gate(String::new()).dao;
        for refuses in [false, true] {
            let double = serve(move |method, params| match method {
                "eth_getBlockByNumber" => {
                    let mut block = block_at(1);
                    block["baseFeePerGas"] = serde_json::json!("0x0");
                    Ok(block)
                }
                "eth_call" => {
                    assert_eq!(callee_of(params), dao, "the one account asked");
                    if refuses {
                        reverted()
                    } else {
                        Ok(serde_json::json!("0x"))
                    }
                }
                other => unserved(other),
            })
            .await;
            let ops = [pending(1, commit(1, B256::ZERO), None)];
            let planned = plan_charges(&test_gate(double.url.clone()), &ops).await;
            if refuses {
                assert!(planned.unwrap_err().contains("refused its share"));
            } else {
                let (charges, base_fee) = planned.unwrap();
                assert_eq!(base_fee, 0);
                assert!(charges[0].shares.is_empty());
                assert_eq!(double.calls_to("eth_call").len(), 1);
            }
        }
    }

    /// A node that fails while a share's recipient is asked has refused
    /// nothing: the plan is a failed read, on which nothing is sent, and the
    /// share does not go to the DAO.
    #[tokio::test]
    async fn a_recipient_the_node_could_not_ask_is_not_one_that_refused() {
        let (proof, root) = provenance(B256::repeat_byte(0x01));
        let gate = test_gate(String::new());
        for unanswered in [DESIGNER, gate.founder] {
            let registry = gate.key_registry;
            let double = serve(move |method, params| match method {
                "eth_getBlockByNumber" => Ok(block_at(1)),
                "eth_call" if callee_of(params) == registry => {
                    Ok(hex_value(&(DESIGNER, 7u64, false).abi_encode()))
                }
                "eth_call" if callee_of(params) == unanswered => {
                    Err((-32000, "header not found".to_string()))
                }
                "eth_call" => Ok(serde_json::json!("0x")),
                other => unserved(other),
            })
            .await;
            let named = OrderPayment {
                provenance: Some(proof.clone()),
                delegation: None,
            };
            let planned = plan_charges(
                &test_gate(double.url.clone()),
                &[pending(
                    1,
                    signed_canonical_commit(|c| c.checkout_hash = root),
                    Some(named),
                )],
            )
            .await;
            let why = planned.expect_err("a recipient nobody could ask is a failed read");
            assert!(
                why.starts_with("a share's simulation read failed: "),
                "{why}"
            );
        }
    }

    /// Each contract the landing calls that holds no code is named by its
    /// role, and one that holds code is not.
    #[tokio::test]
    async fn the_landings_contracts_without_code_are_named_by_role() {
        let gate = test_gate(String::new());
        let codeless = [gate.operator, gate.key_registry, gate.dao];
        let double = serve(move |method, params| match method {
            "eth_getCode" => code_answer(params, &codeless),
            other => unserved(other),
        })
        .await;
        assert_eq!(
            missing_code(&test_gate(double.url.clone())).await,
            Ok(vec![
                ("operator", gate.operator),
                ("KeyRegistry", gate.key_registry),
                ("DAO", gate.dao)
            ])
        );
    }

    /// The bundle draws each delegation for exactly its order's charge,
    /// between the two hooks that hold the operator's balance to their sum,
    /// pays three transfers for every order, the designer's, the DAO's and
    /// the founder's in that order, a share paid to the DAO for want of its
    /// recipient at its own value, a share of zero wei as zero wei to the
    /// DAO, and settles last. With nothing to settle it is the
    /// redemptions alone.
    #[test]
    fn the_bundle_pulls_what_it_pays_and_settles_last() {
        use crate::fee::FeeRole::{Dao, Designer, Founder};
        let gate = test_gate(String::new());
        let share = |role, to, value: u64| FeeShare {
            role,
            to,
            value: U256::from(value),
        };
        let delegation = test_delegation(gate.operator, Address::repeat_byte(0x01), 1);
        let charges = [
            Charge {
                delegation: Some(delegation.clone()),
                gas_share: U256::from(40u64),
                shares: vec![
                    share(Designer, DESIGNER, 6),
                    share(Dao, gate.dao, 3),
                    share(Founder, gate.founder, 1),
                ],
            },
            // The operator is this order's party: it pays the shares itself.
            // No designer takes a share of it: the designer's is paid to the
            // DAO.
            Charge {
                delegation: None,
                gas_share: U256::from(40u64),
                shares: vec![
                    share(Designer, gate.dao, 6),
                    share(Dao, gate.dao, 3),
                    share(Founder, gate.founder, 1),
                ],
            },
            // The founder's account refuses its share, paid to the DAO.
            Charge {
                delegation: None,
                gas_share: U256::from(40u64),
                shares: vec![
                    share(Designer, DESIGNER, 6),
                    share(Dao, gate.dao, 3),
                    share(Founder, gate.dao, 1),
                ],
            },
            // A fee so small the founder's share is zero wei.
            Charge {
                delegation: None,
                gas_share: U256::from(40u64),
                shares: vec![share(Designer, DESIGNER, 1), share(Dao, gate.dao, 1)],
            },
            // A fee of zero, at a base fee of zero.
            Charge {
                delegation: None,
                gas_share: U256::ZERO,
                shares: Vec::new(),
            },
        ];
        let verifier = Address::repeat_byte(0x0b);
        let settle = Bytes::from_static(b"settle");
        let calls = calls_of(&bundle_calldata(
            &gate,
            &charges,
            Some((verifier, settle.clone())),
        ));
        assert_eq!(
            calls
                .iter()
                .map(|c| (c.target, c.value))
                .collect::<Vec<_>>(),
            vec![
                (gate.balance_enforcer, U256::ZERO),
                (gate.delegation_manager, U256::ZERO),
                (gate.balance_enforcer, U256::ZERO),
                (DESIGNER, U256::from(6u64)),
                (gate.dao, U256::from(3u64)),
                (gate.founder, U256::from(1u64)),
                (gate.dao, U256::from(6u64)),
                (gate.dao, U256::from(3u64)),
                (gate.founder, U256::from(1u64)),
                (DESIGNER, U256::from(6u64)),
                (gate.dao, U256::from(3u64)),
                (gate.dao, U256::from(1u64)),
                (DESIGNER, U256::from(1u64)),
                (gate.dao, U256::from(1u64)),
                (gate.dao, U256::ZERO),
                (gate.dao, U256::ZERO),
                (gate.dao, U256::ZERO),
                (gate.dao, U256::ZERO),
                (verifier, U256::ZERO),
            ]
        );
        assert!(calls[3..18].iter().all(|c| c.callData.is_empty()));
        assert_eq!(
            redemptions_of(&calls),
            vec![(delegation.clone(), U256::from(50u64))]
        );
        assert_eq!(calls.last().unwrap().callData, settle);
        let hook =
            INativeBalanceChangeEnforcer::afterHookCall::abi_decode(&calls[2].callData).unwrap();
        assert_eq!(hook.terms.len(), 53);
        assert_eq!(hook.terms[0], 0, "an increase");
        assert_eq!(Address::from_slice(&hook.terms[1..21]), gate.operator);
        assert_eq!(U256::from_be_slice(&hook.terms[21..]), U256::from(50u64));

        // The check before a batch is formed: the redemptions, and no transfer.
        let pulls = calls_of(&bundle_calldata(&gate, &charges, None));
        assert_eq!(
            pulls.iter().map(|c| c.target).collect::<Vec<_>>(),
            vec![
                gate.balance_enforcer,
                gate.delegation_manager,
                gate.balance_enforcer
            ]
        );
        assert_eq!(
            redemptions_of(&pulls),
            vec![(delegation, U256::from(50u64))]
        );
    }

    /// The most an order is charged for gas is the plan of a batch that
    /// commits it alone, and what the operator quotes covers the fee at the
    /// quoted base fee.
    #[tokio::test]
    async fn the_quote_is_the_operators_terms_at_the_latest_base_fee() {
        let double = chain(vec![], vec![], vec![]).await;
        let gate = test_gate(double.url.clone());
        let quote = quote(&gate).await.unwrap();
        assert_eq!(quote.operator, gate.operator);
        assert_eq!(quote.base_fee_per_gas, U256::from(BASE_FEE));
        assert_eq!(quote.max_base_fee_per_gas, U256::from(2 * BASE_FEE));
        assert_eq!(quote.max_gas_share, ORDER_GAS_SHARE_MAX);
        assert_eq!(quote.landing_secs, 3_600);
    }

    /// The base fee is read from the latest block's header, by the one reader
    /// of that header (`submitter::latest_header`): a node with no latest
    /// block is reported as that, a block with no base fee as that, and a
    /// read that fails as a failed read of the latest block.
    #[tokio::test]
    async fn the_base_fee_read_tells_no_block_from_no_base_fee_from_a_failed_read() {
        let blockless = serve(|method, _| match method {
            "eth_getBlockByNumber" => Ok(serde_json::Value::Null),
            other => unserved(other),
        })
        .await;
        assert_eq!(
            read_base_fee(&blockless.url).await,
            Err("the node returned no latest block".to_string())
        );

        let before_london = serve(|method, _| match method {
            "eth_getBlockByNumber" => {
                let mut block = block_at(1);
                block.as_object_mut().unwrap().remove("baseFeePerGas");
                Ok(block)
            }
            other => unserved(other),
        })
        .await;
        assert_eq!(
            read_base_fee(&before_london.url).await,
            Err("the latest block has no base fee: the order fee is defined by it".to_string())
        );

        let failing = serve(|method, _| unserved(method)).await;
        let why = read_base_fee(&failing.url).await.unwrap_err();
        assert!(why.starts_with("latest block read failed: "), "{why}");

        let served = serve(|method, _| match method {
            "eth_getBlockByNumber" => Ok(block_at(1)),
            other => unserved(other),
        })
        .await;
        assert_eq!(read_base_fee(&served.url).await, Ok(BASE_FEE));
    }
}
