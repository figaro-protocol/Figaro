//! What the relay's unit tests (`src/`, under `cfg(test)`) and its
//! integration tests (`tests/sequencer.rs`) both build. Integration tests
//! cannot reach a `cfg(test)` item of the crate, and the crate's unit tests
//! cannot share types with a crate that depends on it, so both include this
//! one file: `tests/sequencer.rs` as `mod support`, `src/lib.rs` by path
//! under `cfg(test)`. It is compiled into each test binary and into no build
//! of the relay. The crate's own tests name the crate `figaro_sequencer`, as
//! the integration tests do (`src/lib.rs`).

use alloy_primitives::{Address, B256};
use axum::body::Body;
use axum::http::{Request, StatusCode};
use figaro_kernel::types::KernelOp;
use figaro_sequencer::api::{AppState, FailureLog, RelayIdentity};
use figaro_sequencer::mempool::{Mempool, PendingOp};
use figaro_sequencer::state::StateMirror;
use figaro_test_support::{CHAIN_ID, CORE};
use tower::util::ServiceExt;

/// An RPC URL nothing listens at: a gate built on it is never read, or its
/// read fails.
pub const UNREACHABLE_RPC: &str = "http://127.0.0.1:1";

/// The guest fingerprint a test relay serves.
pub const TEST_VKEY: B256 = B256::repeat_byte(0x5a);

/// The identity a test relay serves: its chain, the verifier it was started
/// with and the guest fingerprint it proves with.
pub const TEST_IDENTITY: RelayIdentity = RelayIdentity {
    chain_id: CHAIN_ID,
    batch_verifier: CORE,
    program_vkey: TEST_VKEY,
    browser_submit_origins: Vec::new(),
};

/// A relay's state behind its router: an empty mempool and mirror under the
/// test deployment, no verifier to read funding from and nothing to be paid
/// by. A test that needs either sets the gate.
pub fn test_app_state() -> AppState {
    AppState {
        mempool: Mempool::new(CHAIN_ID, CORE),
        state_mirror: StateMirror::genesis(),
        batch_count: std::sync::Arc::new(tokio::sync::RwLock::new(0)),
        failures: FailureLog::default(),
        funding: None,
        payments: None,
        identity: TEST_IDENTITY,
    }
}

/// The router's answer to `req`: its status and its body, read as JSON.
pub async fn answer(app: &axum::Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let response = app.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

/// A POST of `body` as JSON.
pub fn json_post(uri: &str, body: &serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(body).unwrap()))
        .unwrap()
}

/// A GET of `uri`.
pub fn get(uri: &str) -> Request<Body> {
    Request::builder().uri(uri).body(Body::empty()).unwrap()
}

/// `op` as a party submits it, with nothing beside it.
pub fn submit_request(op: &KernelOp) -> Request<Body> {
    json_post("/submit", &serde_json::json!({ "operation": op }))
}

/// The door's answer to `op`.
pub async fn submit(app: &axum::Router, op: &KernelOp) -> (StatusCode, serde_json::Value) {
    answer(app, submit_request(op)).await
}
use figaro_sequencer::payment::{
    PaymentGate, DEFAULT_BASE_FEE_HEADROOM_PCT, DEFAULT_LANDING_SECS, DELEGATION_MANAGER,
    NATIVE_BALANCE_CHANGE_ENFORCER,
};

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
        base_fee_headroom_pct: DEFAULT_BASE_FEE_HEADROOM_PCT,
        landing_secs: DEFAULT_LANDING_SECS,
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
