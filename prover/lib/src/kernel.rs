use alloy_primitives::{keccak256, Address, B256, U256};
use std::collections::{BTreeMap, BTreeSet};

use crate::eip712::{
    attest_buyer_struct_hash, attest_seller_struct_hash, commitment_struct_hash,
    compute_order_hash, domain_separator, recover_signer, resolve_digest, typed_data_hash,
};
use crate::state::KernelState;
use crate::types::*;

// ── Token flow tracker ────────────────────────────────────────────

/// Accumulates deposit and payout amounts per (token, user) across
/// all operations in a batch.
struct TokenTracker {
    deposits: BTreeMap<(Address, Address), U256>,
    payouts: BTreeMap<(Address, Address), U256>,
}

impl TokenTracker {
    fn new() -> Self {
        Self {
            deposits: BTreeMap::new(),
            payouts: BTreeMap::new(),
        }
    }

    // Accumulation overflow is a rejectable input, not a crash: a batch whose
    // bonds sum past U256 (a self-dealing commit with a huge payment reaches it)
    // must fail as `KernelError::Overflow` — the same way `apply_commit`'s bond
    // math already does — so the sequencer's batch loop rejects the op instead
    // of panicking on `.expect()` and taking the relay down for free.
    fn deposit(&mut self, token: Address, user: Address, amount: U256) -> Result<(), KernelError> {
        let entry = self.deposits.entry((token, user)).or_insert(U256::ZERO);
        *entry = entry.checked_add(amount).ok_or(KernelError::Overflow)?;
        Ok(())
    }

    fn payout(&mut self, token: Address, user: Address, amount: U256) -> Result<(), KernelError> {
        let entry = self.payouts.entry((token, user)).or_insert(U256::ZERO);
        *entry = entry.checked_add(amount).ok_or(KernelError::Overflow)?;
        Ok(())
    }

    fn net_positions(&self) -> Vec<NetPosition> {
        let mut keys = BTreeSet::new();
        for k in self.deposits.keys() {
            keys.insert(*k);
        }
        for k in self.payouts.keys() {
            keys.insert(*k);
        }
        keys.into_iter()
            .map(|(token, user)| NetPosition {
                token,
                user,
                deposit: self
                    .deposits
                    .get(&(token, user))
                    .copied()
                    .unwrap_or(U256::ZERO),
                payout: self
                    .payouts
                    .get(&(token, user))
                    .copied()
                    .unwrap_or(U256::ZERO),
            })
            .collect()
    }
}

/// Deterministic hash of net positions for inclusion in public values.
pub fn compute_positions_hash(positions: &[NetPosition]) -> B256 {
    let mut data = Vec::new();
    for p in positions {
        data.extend_from_slice(p.token.as_slice());
        data.extend_from_slice(p.user.as_slice());
        data.extend_from_slice(&p.deposit.to_be_bytes::<32>());
        data.extend_from_slice(&p.payout.to_be_bytes::<32>());
    }
    keccak256(&data)
}

// ── commit ────────────────────────────────────────────────────────

/// Apply a single commit operation. Matches `FigaroCore.commit()` exactly.
///
/// Returns `(processId, orderHash)`.
fn apply_commit(
    state: &mut KernelState,
    domain: &B256,
    c: &Commitment,
    buyer_sig: &Signature,
    seller_sig: &Signature,
    timestamp: u64,
    tracker: &mut TokenTracker,
) -> Result<(B256, B256), KernelError> {
    // ── Pre-checks ──
    if c.commit_deadline < U256::from(timestamp) {
        return Err(KernelError::DeadlineExpired);
    }
    if c.payment.is_zero() {
        return Err(KernelError::ZeroPayment);
    }

    // ── EIP-712 digest and dual-signature verification ──
    let (struct_hash, digest) = verify_commit_signatures(domain, c, buyer_sig, seller_sig)?;

    // ── Process ID and order hash derivation ──
    // Root: processId IS the EIP-712 digest (matches Solidity).
    let (order_hash, process_id) = ids_from_struct_hash(c, &struct_hash, || digest);

    // ── Root vs sub-order ──
    if c.process_id == B256::ZERO {
        // Root order: create new process.
        if state.process(&process_id)?.is_some() {
            return Err(KernelError::ProcessAlreadyExists);
        }
        if c.running_total != c.payment {
            return Err(KernelError::InvalidRootRunningTotal);
        }
        state.insert_process(
            process_id,
            ProcessState {
                root_buyer: c.buyer,
                token: c.token,
                running_total: c.payment,
                active_order_count: 1,
            },
        )?;
    } else {
        // Sub-order: extend existing process.
        let ps = state
            .process_mut(&process_id)?
            .ok_or(KernelError::UnknownProcess)?;
        if ps.active_order_count == 0 {
            return Err(KernelError::ProcessAlreadyResolved);
        }
        if c.buyer != ps.root_buyer {
            return Err(KernelError::NotProcessBuyer);
        }
        if c.token != ps.token {
            return Err(KernelError::TokenMismatch);
        }
        let actual = ps
            .running_total
            .checked_add(c.payment)
            .ok_or(KernelError::Overflow)?;
        if c.running_total != actual {
            return Err(KernelError::RunningTotalMismatch {
                expected: c.running_total,
                actual,
            });
        }
        ps.running_total = actual;
        ps.active_order_count += 1;
    }

    // ── Order nullifier ──
    if state.order_status_of(&order_hash)? != 0 {
        return Err(KernelError::DuplicateCommitment);
    }
    state.set_order_status(order_hash, 1)?;

    // ── Token flows ──
    let (buyer_bond, seller_bond) = commit_bonds(c)?;
    tracker.deposit(c.token, c.buyer, buyer_bond)?;
    tracker.deposit(c.token, c.seller, seller_bond)?;

    Ok((process_id, order_hash))
}

/// The commit's stateless gate, exactly `FigaroCore.commit`'s signature
/// checks: the buyer's and then the seller's EIP-712 signature over the
/// commitment's digest under `domain` must recover the commitment's buyer
/// and seller. Returns the commitment's struct hash and digest.
///
/// Public so the relay's mempool pre-check runs the gate the guest runs —
/// advisory there, enforced in `apply_commit`; one implementation.
pub fn verify_commit_signatures(
    domain: &B256,
    c: &Commitment,
    buyer_sig: &Signature,
    seller_sig: &Signature,
) -> Result<(B256, B256), KernelError> {
    let struct_hash = commitment_struct_hash(c);
    let digest = typed_data_hash(domain, &struct_hash);
    if recover_signer(&digest, buyer_sig)? != c.buyer {
        return Err(KernelError::InvalidBuyerSignature);
    }
    if recover_signer(&digest, seller_sig)? != c.seller {
        return Err(KernelError::InvalidSellerSignature);
    }
    Ok((struct_hash, digest))
}

/// The two bonds a commit locks, `FigaroCore.commit`'s arithmetic: the
/// buyer's `2 × payment` and the seller's `2 × runningTotal`, each refused
/// as `Overflow` past U256 (FigaroCore's checked arithmetic reverts there).
///
/// The one home of the bond formula: `apply_commit` deposits these, the
/// relay's funding check reads the same two amounts, and the Kani harnesses
/// (`formal/kani`) prove conservation over this function.
pub fn commit_bonds(c: &Commitment) -> Result<(U256, U256), KernelError> {
    let two = U256::from(2);
    let buyer_bond = c.payment.checked_mul(two).ok_or(KernelError::Overflow)?;
    let seller_bond = c
        .running_total
        .checked_mul(two)
        .ok_or(KernelError::Overflow)?;
    Ok((buyer_bond, seller_bond))
}

// ── resolveProcess ────────────────────────────────────────────────

/// Apply a single resolve operation. Matches `FigaroCore.resolveProcess()`
/// except buyer authorization, the batched equivalent of
/// `msg.sender == rootBuyer` over the process id and the cumulative value
/// the buyer accepts, refused unless the process holds that value now. It
/// comes in one of two forms: `Some(sig)`, the buyer's EIP-712 signature,
/// recovered here; `None`, bytes the buyer's wallet code validates, which
/// the guest cannot check and `FigaroBatchVerifier` checks against the
/// buyer's code at resolution (`KernelOp::ResolveByWalletCode`).
fn apply_resolve(
    state: &mut KernelState,
    domain: &B256,
    process_id: &B256,
    running_total: &U256,
    commitments: &[Commitment],
    buyer_sig: Option<&Signature>,
    tracker: &mut TokenTracker,
) -> Result<(), KernelError> {
    let ps = state
        .process(process_id)?
        .ok_or(KernelError::UnknownProcess)?;

    // ── Buyer authorization via EIP-712 signature ──
    if let Some(buyer_sig) = buyer_sig {
        let digest = resolve_digest(domain, process_id, running_total);
        let recovered = recover_signer(&digest, buyer_sig)?;
        if recovered != ps.root_buyer {
            return Err(KernelError::NotProcessBuyer);
        }
    }

    // ── Pre-checks ──
    // A resolved process first: its value is frozen, so a stale check
    // against it would read a value it never reaches as one still to come.
    if ps.active_order_count == 0 {
        return Err(KernelError::NoActiveOrders);
    }
    // ── The authorization binds the state it was given for ──
    // The cumulative value rises at every commit, so the signed value names
    // one prefix of the process: the one the buyer signed for, or, signed
    // ahead, the one its own later commits bring the process to.
    if *running_total != ps.running_total {
        return Err(KernelError::StaleResolveAuthorization {
            signed: *running_total,
            current: ps.running_total,
        });
    }
    if commitments.len() as u64 != ps.active_order_count {
        return Err(KernelError::IncompleteOrderList {
            required: ps.active_order_count,
            provided: commitments.len() as u64,
        });
    }

    let token = ps.token;
    let buyer = ps.root_buyer;

    // ── Per-order resolution ──
    for c in commitments {
        // The verifier reads the buyer whose code it asks from the listed
        // orders: an order committed under this process (status 1 below,
        // its hash covering `buyer`) was committed by the root buyer.
        let order_hash = order_hash_in(process_id, c);

        if state.order_status_of(&order_hash)? != 1 {
            return Err(KernelError::OrderNotCommitted(order_hash));
        }

        let (seller_payout, buyer_payout) = resolution_payouts(c)?;

        tracker.payout(token, c.seller, seller_payout)?;
        tracker.payout(token, buyer, buyer_payout)?;

        state.set_order_status(order_hash, 2)?;
    }

    // ── Finalize process ──
    let ps = state
        .process_mut(process_id)?
        .ok_or(KernelError::UnknownProcess)?;
    ps.active_order_count = 0;

    Ok(())
}

/// The two payout legs one order releases at resolution — the batch-path
/// equivalent of `FigaroCore.OrderResolved(sellerPayout, buyerPayout)`.
///
/// Seller payout = `runningTotal × 2 + payment` (the seller's
/// own 2× bond back, plus what the buyer pays). Buyer payout = `payment`
/// (the remainder of the buyer's 2× bond).
///
/// `apply_resolve` is its one caller in the guest and the relay, so a payout's
/// arithmetic lives here alone; it is public so a test or a stranger's reader
/// computes the two legs with the guest's own code (the Kani harnesses of
/// `formal/kani` prove over it).
pub fn resolution_payouts(c: &Commitment) -> Result<(U256, U256), KernelError> {
    let seller_payout = c
        .running_total
        .checked_mul(U256::from(2))
        .ok_or(KernelError::Overflow)?
        .checked_add(c.payment)
        .ok_or(KernelError::Overflow)?;
    Ok((seller_payout, c.payment))
}

// ── Attestation helpers ───────────────────────────────────────────

/// Derive a commitment's (orderHash, processId) pair from its struct
/// alone — the same derivation the coordinator and FigaroCore apply. Public
/// so the sequencer's stateless mempool pre-checks share it (one
/// derivation, no drift).
pub fn derive_commitment_ids(domain: &B256, c: &Commitment) -> (B256, B256) {
    let struct_hash = commitment_struct_hash(c);
    ids_from_struct_hash(c, &struct_hash, || typed_data_hash(domain, &struct_hash))
}

/// The (orderHash, processId) pair of `c` from its struct hash: a root
/// order's process id is its EIP-712 digest (`root_digest`, computed only
/// for a root order), a sub-order's the one it names. `apply_commit`, which
/// has the digest already from the signature check, and
/// `derive_commitment_ids` share it.
fn ids_from_struct_hash(
    c: &Commitment,
    struct_hash: &B256,
    root_digest: impl FnOnce() -> B256,
) -> (B256, B256) {
    let process_id = if c.process_id == B256::ZERO {
        root_digest()
    } else {
        c.process_id
    };
    (compute_order_hash(&process_id, struct_hash), process_id)
}

/// The hash of order `c` listed under `process_id`, as a resolve's list
/// names it: `keccak256(processId ‖ structHash(c))`. Public so the relay's
/// resolve pre-checks and its assembler read an order's hash from the same
/// derivation the guest's `apply_resolve` uses.
pub fn order_hash_in(process_id: &B256, c: &Commitment) -> B256 {
    compute_order_hash(process_id, &commitment_struct_hash(c))
}

/// Mirror of `AttestationCoordinator._requireKnownCommitment`: derive the
/// (orderHash, processId) pair from a commitment and require the order to
/// be ACTIVE (committed, unresolved). Attestation is runtime evidence
/// within an open process — the evidence window closes at resolution.
fn require_known_active_commitment(
    state: &KernelState,
    domain: &B256,
    c: &Commitment,
) -> Result<(B256, B256), KernelError> {
    let (order_hash, process_id) = derive_commitment_ids(domain, c);
    match state.order_status_of(&order_hash)? {
        0 => Err(KernelError::UnknownOrder),
        1 => Ok((order_hash, process_id)),
        _ => Err(KernelError::OrderAlreadyResolved),
    }
}

// ── The attestation gate ──────────────────────────────────────────

/// The gate of one batched attestation's witness, exactly
/// `AttestationCoordinator._verifyInclusion`: the leaf
/// `keccak256(keccak256(clause_id ++ clause_data_hash))` opens against the
/// target's signed `checkout_hash`. `content_ref` is re-emitted as signed and
/// is not read here. The reserved provenance leaf is accepted on inclusion
/// alone, as the coordinator accepts it.
///
/// Public so the sequencer's mempool pre-checks run the EXACT gate the
/// guest will run — advisory there, enforced here; one implementation,
/// no drift.
pub fn validate_attestation_witness(
    witness: &AttestationWitness,
    clause_id: &B256,
    checkout_hash: &B256,
) -> Result<(), KernelError> {
    let leaf = format_leaf(clause_id, &witness.clause_data_hash);
    if !crate::merkle::verify_inclusion(&witness.inclusion_proof, *checkout_hash, leaf) {
        return Err(KernelError::InvalidInclusionProof);
    }
    Ok(())
}

// ── attestAsSeller / attestAsBuyer ─────────────────────────────────

/// The EIP-712 digest an attestation's party approves under `domain`: the
/// `AttestSeller` struct over the target's order hash for the seller's role,
/// the `AttestBuyer` struct over the target's process id and order hash for
/// the buyer's. The signed form's signature recovers over it here, and
/// `FigaroBatchVerifier` asks a wallet-code attestation's party's code about
/// it (`isValidSignature`) under its own domain; the relay asks that code the
/// same question with this function.
pub fn attest_digest(
    domain: &B256,
    role: AttesterRole,
    process_id: &B256,
    order_hash: &B256,
    clause_id: &B256,
    stage: u8,
    content_ref: &B256,
) -> B256 {
    let struct_hash = match role {
        AttesterRole::Seller => {
            attest_seller_struct_hash(order_hash, clause_id, stage, content_ref)
        }
        AttesterRole::Buyer => {
            attest_buyer_struct_hash(process_id, order_hash, clause_id, stage, content_ref)
        }
    };
    typed_data_hash(domain, &struct_hash)
}

/// The signed attestation's stateless signer gate: `signature` over
/// `digest` (`attest_digest`) must recover `attester`, the role's party of
/// the target, or the attestation is `NotAuthorized` — the coordinator's
/// `msg.sender` check. Public so the relay's mempool pre-check runs the gate
/// the guest runs.
pub fn verify_attestation_signer(
    digest: &B256,
    attester: Address,
    signature: &Signature,
) -> Result<(), KernelError> {
    if recover_signer(digest, signature)? != attester {
        return Err(KernelError::NotAuthorized);
    }
    Ok(())
}

/// Apply an attestation. Matches the authorization logic of
/// `AttestationCoordinator.attestAsSeller()` (the attester must be
/// `target.seller`) and `attestAsBuyer()` (`target.buyer`, the process's
/// root buyer by commit invariant), and its inclusion gate: the leaf opens
/// against the target's signed checkoutHash, mandatory as on the direct path.
///
/// `signature` is the signed form's ECDSA signature over the role's digest
/// (`AttestSeller` or `AttestBuyer`), recovered here in place of the direct
/// path's `msg.sender`; the attestation's event is committed in public value
/// 5. `None` is the wallet-code form (`KernelOp::AttestByWalletCode`): every
/// gate but the recovery runs, the attester is the role's party, and no event
/// is committed here: `FigaroBatchVerifier` asks the party's code about the
/// stream's `0x05` entry and emits the event only on the magic value.
#[allow(clippy::too_many_arguments)]
fn apply_attestation(
    state: &KernelState,
    domain: &B256,
    role: AttesterRole,
    target: &Commitment,
    clause_id: &B256,
    stage: u8,
    content_ref: &B256,
    signature: Option<&Signature>,
    proof: &AttestationWitness,
    events: &mut Vec<AttestationEventData>,
) -> Result<(), KernelError> {
    // ── Target must be committed and active ──
    let (target_order_hash, target_process_id) =
        require_known_active_commitment(state, domain, target)?;
    let attester = role.party(target);

    // ── The signed form: recover the signer (replaces msg.sender); it must
    //    be the role's party ──
    if let Some(sig) = signature {
        let digest = attest_digest(
            domain,
            role,
            &target_process_id,
            &target_order_hash,
            clause_id,
            stage,
            content_ref,
        );
        verify_attestation_signer(&digest, attester, sig)?;
    }

    // ── Witness gate: the leaf is one of the signed agreement's ──
    validate_attestation_witness(proof, clause_id, &target.checkout_hash)?;

    if signature.is_some() {
        events.push(AttestationEventData {
            order_hash: target_order_hash,
            process_id: target_process_id,
            attester,
            clause_id: *clause_id,
            stage,
            content_ref: *content_ref,
        });
    }

    Ok(())
}

// ── Event hashing ─────────────────────────────────────────────────

/// Deterministic hash of attestation events for inclusion in public values.
pub fn compute_attestation_events_hash(events: &[AttestationEventData]) -> B256 {
    let mut data = Vec::new();
    for e in events {
        data.extend_from_slice(e.order_hash.as_slice());
        data.extend_from_slice(e.process_id.as_slice());
        data.extend_from_slice(e.attester.as_slice());
        data.extend_from_slice(e.clause_id.as_slice());
        data.push(e.stage);
        data.extend_from_slice(e.content_ref.as_slice());
    }
    keccak256(&data)
}

/// A leaf of the agreement format, `keccak256(keccak256(key ‖ content_hash))`
/// — the convention for a clause of an agreement, the provenance leaf among
/// them. The guest rebuilds each leaf it opens with it, and the tests and the
/// prove-test harness build their agreements with it.
pub fn format_leaf(key: &B256, content_hash: &B256) -> B256 {
    let mut preimage = [0u8; 64];
    preimage[..32].copy_from_slice(key.as_slice());
    preimage[32..].copy_from_slice(content_hash.as_slice());
    keccak256(keccak256(preimage))
}

// ── Batch execution ───────────────────────────────────────────────

/// Execute a full batch of FigaroCore operations on the whole previous
/// state — the relay's native run — and return the public values for
/// on-chain verification, the net token positions, the side-effect events
/// and the post-batch state the relay advances its mirror to. The guest runs
/// the same rules on a witness (`apply_guest`).
pub fn apply_batch_with_state(
    input: &BatchInput,
) -> Result<(PublicValues, Vec<NetPosition>, BatchEvents, KernelState), KernelError> {
    apply_batch_inner(input)
}

/// What a run of operations produced beside the state it moved: the net
/// token positions and the attestation events. The proof
/// path hashes them into the public values; a trial discards them.
pub struct OperationEffects {
    pub positions: Vec<NetPosition>,
    pub attestations: Vec<AttestationEventData>,
}

/// Apply `operations` to `state`, in order, under the Core's rules, with no
/// root computed before or after. The one home of the rules: the guest
/// (`apply_guest`) and the relay's native run (`apply_batch_with_state`) run their
/// operations through it (`execute`) and then compute the roots, and
/// the relay's trials run through it on a CLONE of their running state — a
/// trial that fails leaves the clone to be dropped, a trial that passes
/// replaces the running state with it — so a trial costs one operation,
/// never the whole state's keccak and a snapshot rebuild. On `Err` the
/// state is left as the failing operation found it.
pub fn apply_operations(
    state: &mut KernelState,
    chain_id: u64,
    verifying_contract: Address,
    block_timestamp: u64,
    operations: &[KernelOp],
) -> Result<OperationEffects, KernelError> {
    let domain = domain_separator(chain_id, verifying_contract);
    let mut tracker = TokenTracker::new();
    let mut attestations = Vec::new();

    for op in operations {
        match op {
            KernelOp::Commit {
                commitment,
                buyer_sig,
                seller_sig,
            } => {
                apply_commit(
                    state,
                    &domain,
                    commitment,
                    buyer_sig,
                    seller_sig,
                    block_timestamp,
                    &mut tracker,
                )?;
            }
            KernelOp::Resolve {
                process_id,
                running_total,
                commitments,
                buyer_sig,
            } => {
                apply_resolve(
                    state,
                    &domain,
                    process_id,
                    running_total,
                    commitments,
                    Some(buyer_sig),
                    &mut tracker,
                )?;
            }
            KernelOp::ResolveByWalletCode {
                process_id,
                running_total,
                commitments,
                ..
            } => {
                apply_resolve(
                    state,
                    &domain,
                    process_id,
                    running_total,
                    commitments,
                    None,
                    &mut tracker,
                )?;
            }
            KernelOp::AttestAsSeller {
                target,
                clause_id,
                stage,
                content_ref,
                seller_sig,
                proof,
            } => {
                apply_attestation(
                    state,
                    &domain,
                    AttesterRole::Seller,
                    target,
                    clause_id,
                    *stage,
                    content_ref,
                    Some(seller_sig),
                    proof,
                    &mut attestations,
                )?;
            }
            KernelOp::AttestAsBuyer {
                target,
                clause_id,
                stage,
                content_ref,
                buyer_sig,
                proof,
            } => {
                apply_attestation(
                    state,
                    &domain,
                    AttesterRole::Buyer,
                    target,
                    clause_id,
                    *stage,
                    content_ref,
                    Some(buyer_sig),
                    proof,
                    &mut attestations,
                )?;
            }
            KernelOp::AttestByWalletCode {
                role,
                target,
                clause_id,
                stage,
                content_ref,
                proof,
                ..
            } => {
                apply_attestation(
                    state,
                    &domain,
                    *role,
                    target,
                    clause_id,
                    *stage,
                    content_ref,
                    None,
                    proof,
                    &mut attestations,
                )?;
            }
        }
    }

    Ok(OperationEffects {
        positions: tracker.net_positions(),
        attestations,
    })
}

/// What a batch's execution leaves, before any root.
struct Executed {
    positions: Vec<NetPosition>,
    events: BatchEvents,
    positions_hash: B256,
    attestation_events_hash: B256,
    operations_hash: B256,
}

/// Run a batch's operations on `state` — full (the relay) or witnessed (the
/// guest).
fn execute(
    state: &mut KernelState,
    chain_id: u64,
    verifying_contract: Address,
    block_timestamp: u64,
    operations: &[KernelOp],
) -> Result<Executed, KernelError> {
    let effects = apply_operations(
        state,
        chain_id,
        verifying_contract,
        block_timestamp,
        operations,
    )?;

    let positions = effects.positions;
    let attestation_events = effects.attestations;
    let positions_hash = compute_positions_hash(&positions);
    let operations_hash = crate::operation_stream::compute_operations_hash(
        &crate::operation_stream::encode_operation_stream(operations),
    );
    let attestation_events_hash = compute_attestation_events_hash(&attestation_events);
    Ok(Executed {
        positions,
        events: BatchEvents {
            attestations: attestation_events,
        },
        positions_hash,
        attestation_events_hash,
        operations_hash,
    })
}

fn public_values(
    prev_state_root: B256,
    new_state_root: B256,
    chain_id: u64,
    verifying_contract: Address,
    block_timestamp: u64,
    ex: &Executed,
) -> PublicValues {
    PublicValues {
        prev_state_root,
        new_state_root,
        chain_id,
        verifying_contract,
        token_ops_hash: ex.positions_hash,
        attestation_events_hash: ex.attestation_events_hash,
        block_timestamp,
        operations_hash: ex.operations_hash,
    }
}

/// Internal batch execution on the whole previous state, returning
/// (PublicValues, positions, events, post-state). The relay's native run.
fn apply_batch_inner(
    input: &BatchInput,
) -> Result<(PublicValues, Vec<NetPosition>, BatchEvents, KernelState), KernelError> {
    let mut state = KernelState::from_snapshot(&input.prev_state);
    let prev_root = state.compute_root();
    let ex = execute(
        &mut state,
        input.chain_id,
        input.verifying_contract,
        input.block_timestamp,
        &input.operations,
    )?;
    let new_root = state.compute_root();
    let pv = public_values(
        prev_root,
        new_root,
        input.chain_id,
        input.verifying_contract,
        input.block_timestamp,
        &ex,
    );
    Ok((pv, ex.positions, ex.events, state))
}

/// The guest's batch: run on the witnessed entries only, and both roots
/// computed from the witness by one descent (`state_tree::roots`). An entry
/// the batch touches outside the witness is refused; the previous root is
/// committed, and the chain holds it to the root it keeps.
pub fn apply_guest(
    input: &GuestInput,
) -> Result<(PublicValues, Vec<NetPosition>, BatchEvents), KernelError> {
    let mut state = KernelState::from_witness(&input.prev_witness)?;
    let keys: Vec<(u8, B256)> = input
        .prev_witness
        .processes
        .iter()
        .map(|(k, _)| (crate::state::PROCESS_TAG, *k))
        .chain(
            input
                .prev_witness
                .orders
                .iter()
                .map(|(k, _)| (crate::state::ORDER_TAG, *k)),
        )
        .collect();
    let before: Vec<Option<B256>> = keys
        .iter()
        .map(|(t, k)| state.leaf_value_hash(*t, k))
        .collect();
    let ex = execute(
        &mut state,
        input.chain_id,
        input.verifying_contract,
        input.block_timestamp,
        &input.operations,
    )?;
    let mut leaves: Vec<crate::state_tree::WitnessedLeaf> = keys
        .iter()
        .zip(before)
        .map(|((t, k), before)| crate::state_tree::WitnessedLeaf {
            path: crate::state::leaf_path(*t, k),
            before,
            after: state.leaf_value_hash(*t, k),
        })
        .collect();
    leaves.sort_by(|a, b| a.path.cmp(&b.path));
    let (prev_root, new_root) = crate::state_tree::roots(&leaves, &input.prev_witness.proof)
        .map_err(KernelError::Witness)?;
    let pv = public_values(
        prev_root,
        new_root,
        input.chain_id,
        input.verifying_contract,
        input.block_timestamp,
        &ex,
    );
    Ok((pv, ex.positions, ex.events))
}

/// The guest's input for a batch: the batch run natively on the whole
/// previous state to learn the entries it touches, then the witness of those
/// entries against the previous state. Refuses what the native run refuses.
pub fn guest_input(input: &BatchInput) -> Result<GuestInput, KernelError> {
    let prev = KernelState::from_snapshot(&input.prev_state);
    let mut state = prev.clone();
    execute(
        &mut state,
        input.chain_id,
        input.verifying_contract,
        input.block_timestamp,
        &input.operations,
    )?;
    Ok(GuestInput {
        chain_id: input.chain_id,
        verifying_contract: input.verifying_contract,
        block_timestamp: input.block_timestamp,
        operations: input.operations.clone(),
        prev_witness: prev.witness_for(&state.touched()),
    })
}
