//! Kani proofs of `TokenTracker`, the private struct of
//! `prover/lib/src/kernel.rs` that adds up what a batch pulls and pays for each
//! (token, user).
//!
//! The file includes the text of `kernel.rs`, so the harnesses reach its
//! private items over the same source the proof program is built from.
//! `prover/` stays as it is.
//!
//! Each operation is a deposit or a payout of any 256-bit amount to one of
//! four keys: two tokens by two users. A sum in a 512-bit integer is the
//! reference that cannot overflow.
//!
//! The limit: the amounts are every 256-bit value, but the order, the kinds
//! and the keys of the operations are the ones each harness writes, so this is
//! no proof for every sequence of operations.
//!
//! Bounds. Each harness fixes `#[kani::unwind(9)]`: the widest loop is over
//! the eight limbs of a 512-bit sum, and a bound of 13 drove CBMC past 4 GB
//! before any harness ended.

include!("../../../prover/lib/src/kernel.rs");

#[cfg(kani)]
mod harnesses {
    use super::*;
    use alloy_primitives::U512;

    /// The four keys, in the order of the keys: (token, user) with the
    /// tokens 0x..10 and 0x..11 and the users 0x..20 and 0x..21.
    fn key(i: usize) -> (Address, Address) {
        let token = Address::with_last_byte(0x10 + (i as u8 >> 1));
        let user = Address::with_last_byte(0x20 + (i as u8 & 1));
        (token, user)
    }

    fn any_amount() -> U256 {
        U256::from_limbs(kani::any())
    }

    fn wide(x: U256) -> U512 {
        U512::from(x)
    }

    const DEPOSIT: bool = false;
    const PAYOUT: bool = true;

    fn apply(t: &mut TokenTracker, kind: bool, k: usize, amount: U256) -> Result<(), KernelError> {
        let (token, user) = key(k);
        if kind == PAYOUT {
            t.payout(token, user, amount)
        } else {
            t.deposit(token, user, amount)
        }
    }

    /// The sum the tracker holds for a kind and a key.
    fn stored(t: &TokenTracker, kind: bool, k: usize) -> U256 {
        let map = if kind == PAYOUT {
            &t.payouts
        } else {
            &t.deposits
        };
        map.get(&key(k)).copied().unwrap_or(U256::ZERO)
    }

    /// Three additions of any amount to one kind of one key. After each, a
    /// sum that fits is stored exactly, and a sum past 2^256 - 1 returns
    /// `Overflow` and leaves the stored sum as it was.
    fn three_additions(t: &mut TokenTracker, kind: bool, k: usize) {
        for _ in 0..3 {
            let amount = any_amount();
            let before = stored(t, kind, k);
            let sum = wide(before) + wide(amount);
            let result = apply(t, kind, k, amount);
            let after = stored(t, kind, k);
            if sum > wide(U256::MAX) {
                kani::cover!(true, "a sum past 2^256 - 1");
                assert!(matches!(result, Err(KernelError::Overflow)));
                assert!(after == before);
            } else {
                kani::cover!(true, "a sum that fits");
                assert!(result.is_ok());
                assert!(wide(after) == sum);
            }
        }
    }

    /// Three deposits to one key, then three payouts to the same key.
    #[kani::proof]
    #[kani::unwind(9)]
    fn tracker_overflow_is_an_error() {
        let mut t = TokenTracker::new();
        three_additions(&mut t, DEPOSIT, 2);
        three_additions(&mut t, PAYOUT, 2);
    }

    /// Six operations over the four keys, out of key order: key 3 has two
    /// deposits, key 0 a deposit and a payout, key 1 a payout only, key 2
    /// a deposit only. When each is Ok, each position holds the exact sum
    /// of its deposits and the exact sum of its payouts.
    #[kani::proof]
    #[kani::unwind(9)]
    fn tracker_positions_are_the_exact_sums() {
        let ops = [
            (DEPOSIT, 3),
            (PAYOUT, 1),
            (DEPOSIT, 0),
            (DEPOSIT, 3),
            (PAYOUT, 0),
            (DEPOSIT, 2),
        ];
        let mut t = TokenTracker::new();
        let mut dep = [U512::ZERO; 4];
        let mut pay = [U512::ZERO; 4];
        for (kind, k) in ops {
            let amount = any_amount();
            kani::assume(apply(&mut t, kind, k, amount).is_ok());
            if kind == PAYOUT {
                pay[k] += wide(amount);
            } else {
                dep[k] += wide(amount);
            }
        }
        let positions = t.net_positions();
        assert!(positions.len() == 4);
        for (i, p) in positions.iter().enumerate() {
            assert!((p.token, p.user) == key(i));
            assert!(wide(p.deposit) == dep[i]);
            assert!(wide(p.payout) == pay[i]);
        }
    }

    /// Four operations over keys 2, 0 and 3, out of key order: three
    /// positions, in the order of the keys, and none for key 1.
    #[kani::proof]
    #[kani::unwind(9)]
    fn tracker_has_one_position_per_touched_key_in_order() {
        let ops = [(DEPOSIT, 2), (PAYOUT, 0), (DEPOSIT, 3), (PAYOUT, 2)];
        let mut t = TokenTracker::new();
        for (kind, k) in ops {
            let _ = apply(&mut t, kind, k, any_amount());
        }
        let positions = t.net_positions();
        assert!(positions.len() == 3);
        for (p, k) in positions.iter().zip([0, 2, 3]) {
            assert!((p.token, p.user) == key(k));
        }
    }
}
