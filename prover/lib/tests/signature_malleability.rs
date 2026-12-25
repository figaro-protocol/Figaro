//! The high-s twin of a signature.
//!
//! For every ECDSA signature `(r, s, v)` over secp256k1, `(r, n − s, v')`, with
//! `v'` the other recovery id (27 for 28, 28 for 27),
//! recovers the same public key. FigaroCore recovers through OpenZeppelin's
//! `ECDSA.recover`, which refuses any `s` above `n / 2`
//! (`ECDSAInvalidSignatureS`), so the mirror must refuse the twin as well:
//! a mirror that accepted it would apply a commit the Core refuses.
use alloy_primitives::{B256, U256};
use k256::ecdsa::{RecoveryId, SigningKey};

use figaro_kernel::eip712::recover_signer;
use figaro_kernel::types::{KernelError, Signature};
use figaro_test_support::{high_s_twin, sign_digest};

/// A signing key of no party, and a digest of nothing: the signer's recovery
/// is held on any key and any digest.
fn a_key() -> SigningKey {
    SigningKey::from_slice(&B256::repeat_byte(0x2a)[..]).expect("a valid secret")
}

const DIGEST: B256 = B256::repeat_byte(0x5c);

#[test]
fn recover_signer_refuses_the_high_s_twin_of_a_valid_signature() {
    let digest = DIGEST;
    // k256 signs low-s; the valid signature recovers its signer.
    let low = sign_digest(&a_key(), &digest);
    let signer = recover_signer(&digest, &low).expect("the low-s signature recovers");

    // `high_s_twin` holds that `low` is low-s and the twin high-s.
    let high = high_s_twin(&low);
    let twin = recover_signer(&digest, &high);
    assert!(
        matches!(twin, Err(KernelError::InvalidSignature)),
        "the high-s twin of {signer}'s signature must be refused, as ECDSA.recover refuses it; got {twin:?}"
    );
}

/// A recovery byte other than 27 or 28 is refused, as `ECDSA.recover` hands
/// `v` to `ecrecover` as written and `ecrecover` answers the zero address for
/// any other value, which FigaroCore refuses. The bytes below 27 include the
/// recovery ids 0 and 1 written raw; 29 and 30 are the recovery ids 2 and 3
/// shifted by 27, which secp256k1 defines for an `r` at or above the group
/// order and which k256 accepts.
#[test]
fn recover_signer_refuses_every_recovery_byte_but_27_and_28() {
    let digest = DIGEST;
    let valid = sign_digest(&a_key(), &digest);
    recover_signer(&digest, &valid).expect("the valid signature recovers");

    for v in [0u8, 1, 2, 3, 26, 29, 30, 31, 255] {
        let changed = Signature { v, ..valid.clone() };
        let got = recover_signer(&digest, &changed);
        assert!(
            matches!(got, Err(KernelError::InvalidSignature)),
            "v = {v} must be refused; got {got:?}"
        );
    }
}

/// The recovery bytes 29 and 30 with an `r` small enough that `r + n` is a
/// field element: k256 recovers a key for such a signature under the
/// recovery ids 2 and 3, so only the refusal of every byte but 27 and 28
/// keeps the mirror from answering a wallet where `ecrecover` answers the
/// zero address. Each `r` from 1 to 64 is tried with a low `s`; the test
/// asserts that at least one of them is a signature k256 accepts under
/// recovery id 2 or 3, so the refusal is exercised where it alone decides.
#[test]
fn recover_signer_refuses_29_and_30_where_k256_would_recover_a_key() {
    use k256::ecdsa::{Signature as EcdsaSignature, VerifyingKey};
    let digest = DIGEST;
    let s = B256::from(U256::from(1u64).to_be_bytes::<32>());
    let mut recoverable = 0;
    for r in 1u64..=64 {
        let r = B256::from(U256::from(r).to_be_bytes::<32>());
        for v in [29u8, 30] {
            let mut raw = [0u8; 64];
            raw[..32].copy_from_slice(r.as_slice());
            raw[32..].copy_from_slice(s.as_slice());
            let ecdsa = EcdsaSignature::from_slice(&raw).expect("r and s in range");
            let id = RecoveryId::from_byte(v - 27).expect("ids 2 and 3 exist");
            if VerifyingKey::recover_from_prehash(digest.as_slice(), &ecdsa, id).is_ok() {
                recoverable += 1;
            }
            let got = recover_signer(&digest, &Signature { r, s, v });
            assert!(
                matches!(got, Err(KernelError::InvalidSignature)),
                "v = {v}, r = {r}: must be refused; got {got:?}"
            );
        }
    }
    assert!(
        recoverable > 0,
        "some r in 1..=64 is a signature k256 recovers under id 2 or 3"
    );
}
