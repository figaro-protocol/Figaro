//! The high-s twin of a signature.
//!
//! For every ECDSA signature `(r, s, v)` over secp256k1, `(r, n − s, v')`, with
//! `v'` the other recovery id (27 for 28, 28 for 27),
//! recovers the same public key. FigaroCore recovers through OpenZeppelin's
//! `ECDSA.recover`, which refuses any `s` above `n / 2`
//! (`ECDSAInvalidSignatureS`), so the mirror must refuse the twin as well:
//! a mirror that accepted it would apply a commit the Core refuses.
use alloy_primitives::{B256, U256};
use k256::ecdsa::{signature::hazmat::PrehashSigner, RecoveryId, SigningKey};

use figaro_kernel::eip712::recover_signer;
use figaro_kernel::types::{KernelError, Signature};

/// The order of secp256k1's group.
const SECP256K1_N: U256 = U256::from_be_slice(&[
    0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE,
    0xBA, 0xAE, 0xDC, 0xE6, 0xAF, 0x48, 0xA0, 0x3B, 0xBF, 0xD2, 0x5E, 0x8C, 0xD0, 0x36, 0x41, 0x41,
]);

#[test]
fn recover_signer_refuses_the_high_s_twin_of_a_valid_signature() {
    let key = SigningKey::from_slice(&B256::repeat_byte(0x2a)[..]).expect("a valid secret");
    let digest = B256::repeat_byte(0x5c);
    let (sig, recid): (k256::ecdsa::Signature, RecoveryId) =
        key.sign_prehash(digest.as_slice()).expect("signing");
    let bytes = sig.to_bytes();
    let low = Signature {
        v: recid.to_byte() + 27,
        r: B256::from_slice(&bytes[..32]),
        s: B256::from_slice(&bytes[32..]),
    };

    // k256 signs low-s; the valid signature recovers its signer.
    let signer = recover_signer(&digest, &low).expect("the low-s signature recovers");
    let s = U256::from_be_bytes(low.s.0);
    assert!(s <= SECP256K1_N >> 1, "k256 signs low-s");

    let high = Signature {
        v: 55 - low.v,
        r: low.r,
        s: B256::from((SECP256K1_N - s).to_be_bytes::<32>()),
    };
    assert!(
        U256::from_be_bytes(high.s.0) > SECP256K1_N >> 1,
        "the twin is high-s"
    );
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
    let key = SigningKey::from_slice(&B256::repeat_byte(0x2a)[..]).expect("a valid secret");
    let digest = B256::repeat_byte(0x5c);
    let (sig, recid): (k256::ecdsa::Signature, RecoveryId) =
        key.sign_prehash(digest.as_slice()).expect("signing");
    let bytes = sig.to_bytes();
    let valid = Signature {
        v: recid.to_byte() + 27,
        r: B256::from_slice(&bytes[..32]),
        s: B256::from_slice(&bytes[32..]),
    };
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
    let digest = B256::repeat_byte(0x5c);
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
