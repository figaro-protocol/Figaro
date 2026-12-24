//! What the relay's unit tests (`src/`, under `cfg(test)`) and its
//! integration tests (`tests/sequencer.rs`) both build. Integration tests
//! cannot reach a `cfg(test)` item of the crate, and the crate's unit tests
//! cannot share types with a crate that depends on it, so both include this
//! one file: `tests/sequencer.rs` as `mod support`, `src/lib.rs` by path
//! under `cfg(test)`. It is compiled into each test binary and into no build
//! of the relay. The crate's own tests name the crate `figaro_sequencer`, as
//! the integration tests do (`src/lib.rs`).

use alloy_primitives::{Address, B256};
use figaro_kernel::types::KernelOp;
use figaro_sequencer::mempool::PendingOp;
use figaro_sequencer::payment::{PaymentGate, DELEGATION_MANAGER, NATIVE_BALANCE_CHANGE_ENFORCER};

/// What a test relay is paid by, on the chain at `rpc_url`.
pub fn test_gate(rpc_url: String) -> PaymentGate {
    PaymentGate {
        rpc_url,
        operator: Address::repeat_byte(0x0f),
        dao: Address::repeat_byte(0xda),
        founder: Address::repeat_byte(0xf0),
        key_registry: Address::repeat_byte(0x6e),
        delegation_manager: DELEGATION_MANAGER,
        balance_enforcer: NATIVE_BALANCE_CHANGE_ENFORCER,
        base_fee_headroom_pct: 100,
        landing_secs: 3_600,
    }
}

/// `op` as the mempool holds it under `id`: its key is `id`'s low byte, it
/// was never deferred, and nothing was handed beside it.
pub fn pending(id: u64, op: KernelOp) -> PendingOp {
    PendingOp {
        id,
        key: B256::with_last_byte(id as u8),
        op,
        deferred_since: None,
        behind: Vec::new(),
        payment: None,
    }
}
