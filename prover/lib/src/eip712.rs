use alloy_primitives::{keccak256, Address, B256, U256};

use crate::types::{Commitment, KernelError, Signature};

// ── ABI helpers ───────────────────────────────────────────────────

/// Left-pad a 20-byte address to a 32-byte ABI word.
fn abi_encode_address(addr: &Address) -> [u8; 32] {
    let mut word = [0u8; 32];
    word[12..].copy_from_slice(addr.as_slice());
    word
}

// ── EIP-712 domain ────────────────────────────────────────────────

/// Compute the EIP-712 domain separator matching
/// `FigaroCore`'s constructor: `EIP712("FigaroCore", "3")`.
pub fn domain_separator(chain_id: u64, verifying_contract: Address) -> B256 {
    let type_hash = keccak256(
        b"EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)",
    );
    let name_hash = keccak256(b"FigaroCore");
    let version_hash = keccak256(b"3");

    let mut data = Vec::with_capacity(160);
    data.extend_from_slice(type_hash.as_slice());
    data.extend_from_slice(name_hash.as_slice());
    data.extend_from_slice(version_hash.as_slice());
    data.extend_from_slice(&U256::from(chain_id).to_be_bytes::<32>());
    data.extend_from_slice(&abi_encode_address(&verifying_contract));
    keccak256(&data)
}

// ── Commitment struct hash ────────────────────────────────────────

/// COMMITMENT_TYPEHASH matching `CommitmentTypes.sol`.
fn commitment_typehash() -> B256 {
    keccak256(
        b"Commitment(bytes32 processId,address buyer,address seller,address token,uint256 payment,uint256 runningTotal,bytes32 checkoutHash,uint256 salt,uint256 commitDeadline)",
    )
}

/// Compute the EIP-712 struct hash for a `Commitment`.
/// Result matches `CommitmentTypes.hashStruct()` in Solidity.
pub fn commitment_struct_hash(c: &Commitment) -> B256 {
    let mut data = Vec::with_capacity(320);
    data.extend_from_slice(commitment_typehash().as_slice());
    data.extend_from_slice(c.process_id.as_slice());
    data.extend_from_slice(&abi_encode_address(&c.buyer));
    data.extend_from_slice(&abi_encode_address(&c.seller));
    data.extend_from_slice(&abi_encode_address(&c.token));
    data.extend_from_slice(&c.payment.to_be_bytes::<32>());
    data.extend_from_slice(&c.running_total.to_be_bytes::<32>());
    data.extend_from_slice(c.checkout_hash.as_slice());
    data.extend_from_slice(&c.salt.to_be_bytes::<32>());
    data.extend_from_slice(&c.commit_deadline.to_be_bytes::<32>());
    keccak256(&data)
}

// ── Resolve authorization ─────────────────────────────────────────
//
// Not in FigaroCore. This is the batched equivalent of
// msg.sender == rootBuyer. The buyer signs an EIP-712 typed message
// authorizing resolution of one process at one cumulative value; the guest
// applies it only while the process holds that value (`StaleResolveAuthorization`),
// and resolves every order the process holds: those it held at the signing,
// or, signed ahead, those the buyer's own later commits bring it to
// (docs/DESIGN_DECISIONS.md § 21). Replay protection: a resolve sets
// activeOrderCount = 0 for good, and a processId is never reused.

/// Compute the struct hash for a `ResolveProcess` authorization.
/// `ResolveProcess(bytes32 processId,uint256 runningTotal)`
pub fn resolve_struct_hash(process_id: &B256, running_total: &U256) -> B256 {
    let type_hash = keccak256(b"ResolveProcess(bytes32 processId,uint256 runningTotal)");
    let mut data = Vec::with_capacity(96);
    data.extend_from_slice(type_hash.as_slice());
    data.extend_from_slice(process_id.as_slice());
    data.extend_from_slice(&running_total.to_be_bytes::<32>());
    keccak256(&data)
}

/// The digest a buyer signs to resolve `process_id` at `running_total` under
/// `domain`: the EIP-712 hash of the `ResolveProcess` struct, the one the
/// guest, the relay and the verifier recover the buyer from.
pub fn resolve_digest(domain: &B256, process_id: &B256, running_total: &U256) -> B256 {
    typed_data_hash(domain, &resolve_struct_hash(process_id, running_total))
}

// ── Attestation authorization ─────────────────────────────────────
//
// Batched equivalent of msg.sender checks in AttestationCoordinator.
// The attester proves its identity over an EIP-712 typed message in one of
// two forms: its ECDSA signature, which the guest recovers, or bytes its own
// account code validates for the same digest (ERC-1271), which
// FigaroBatchVerifier asks that code about (the stream's `0x05` entry).
// Replay protection: attestations are idempotent events, not state
// transitions, so replaying is harmless (same event re-emitted).

/// Struct hash for seller attestation authorization.
/// `AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)`
pub fn attest_seller_struct_hash(
    order_hash: &B256,
    clause_id: &B256,
    stage: u8,
    content_ref: &B256,
) -> B256 {
    let type_hash = keccak256(
        b"AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)",
    );
    let mut data = Vec::with_capacity(160);
    data.extend_from_slice(type_hash.as_slice());
    data.extend_from_slice(order_hash.as_slice());
    data.extend_from_slice(clause_id.as_slice());
    // uint8 is ABI-encoded as uint256 in EIP-712 struct hashing
    data.extend_from_slice(&alloy_primitives::U256::from(stage).to_be_bytes::<32>());
    data.extend_from_slice(content_ref.as_slice());
    keccak256(&data)
}

/// Struct hash for buyer attestation authorization.
/// `AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)`
pub fn attest_buyer_struct_hash(
    process_id: &B256,
    order_hash: &B256,
    clause_id: &B256,
    stage: u8,
    content_ref: &B256,
) -> B256 {
    let type_hash = keccak256(
        b"AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)",
    );
    let mut data = Vec::with_capacity(192);
    data.extend_from_slice(type_hash.as_slice());
    data.extend_from_slice(process_id.as_slice());
    data.extend_from_slice(order_hash.as_slice());
    data.extend_from_slice(clause_id.as_slice());
    data.extend_from_slice(&alloy_primitives::U256::from(stage).to_be_bytes::<32>());
    data.extend_from_slice(content_ref.as_slice());
    keccak256(&data)
}

// Registry mutations (KeyRegistry.register of a clause, an agreement or a
// process design, MembersRegistry.register / updateProfile) are each sent
// by the registering wallet itself, with a stake where the registry asks
// one, and stay on the direct path: the batch covers
// FigaroCore + attestation surface only, so this module defines no EIP-712
// types for them.

// ── Typed data hash ───────────────────────────────────────────────

/// `keccak256("\x19\x01" || domainSeparator || structHash)`
pub fn typed_data_hash(domain_sep: &B256, struct_hash: &B256) -> B256 {
    let mut data = Vec::with_capacity(66);
    data.extend_from_slice(&[0x19, 0x01]);
    data.extend_from_slice(domain_sep.as_slice());
    data.extend_from_slice(struct_hash.as_slice());
    keccak256(&data)
}

// ── Order hash ────────────────────────────────────────────────────

/// `keccak256(abi.encodePacked(processId, structHash))`
/// Both are bytes32, so packed encoding is direct concatenation.
pub fn compute_order_hash(process_id: &B256, struct_hash: &B256) -> B256 {
    let mut data = [0u8; 64];
    data[..32].copy_from_slice(process_id.as_slice());
    data[32..].copy_from_slice(struct_hash.as_slice());
    keccak256(data)
}

// ── ECDSA recovery ────────────────────────────────────────────────

/// Recover the signer address from an EIP-712 digest and ECDSA signature.
/// Matches Solidity's `ECDSA.recover(digest, signature)`.
pub fn recover_signer(digest: &B256, sig: &Signature) -> Result<Address, KernelError> {
    use k256::ecdsa::{RecoveryId, Signature as EcdsaSignature, VerifyingKey};

    // v is 27 or 28 and nothing else: `ECDSA.recover` hands v to `ecrecover`
    // as written, and `ecrecover` answers the zero address for a recovery id
    // written 0/1, which FigaroCore rejects. The mirror rejects it too.
    if sig.v != 27 && sig.v != 28 {
        return Err(KernelError::InvalidSignature);
    }
    let recovery_id =
        RecoveryId::try_from(sig.v - 27).map_err(|_| KernelError::InvalidSignature)?;

    let mut sig_bytes = [0u8; 64];
    sig_bytes[..32].copy_from_slice(sig.r.as_slice());
    sig_bytes[32..].copy_from_slice(sig.s.as_slice());

    let signature =
        EcdsaSignature::from_slice(&sig_bytes).map_err(|_| KernelError::InvalidSignature)?;

    let verifying_key =
        VerifyingKey::recover_from_prehash(digest.as_slice(), &signature, recovery_id)
            .map_err(|_| KernelError::InvalidSignature)?;

    // Uncompressed public key: 0x04 || x[32] || y[32].
    // Ethereum address = keccak256(x || y)[12..].
    let pubkey = verifying_key.to_encoded_point(false);
    let pubkey_hash = keccak256(&pubkey.as_bytes()[1..]);
    Ok(Address::from_slice(&pubkey_hash[12..]))
}
