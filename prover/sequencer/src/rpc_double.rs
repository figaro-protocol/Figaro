//! A JSON-RPC double for the relay's chain-facing unit tests: a local HTTP
//! endpoint that answers each request with what the test's `answer` returns
//! for its method and params, and keeps every request it served. The
//! relay's code under test builds its own alloy provider on the double's URL,
//! so what is tested is the relay's real request, decision and error text;
//! no chain is started.

use std::sync::{Arc, Mutex};

use alloy::primitives::{hex, Address};
use serde_json::Value;

/// A method's answer: the JSON-RPC `result`, or an error's code and message.
pub type Answer = Result<Value, (i64, String)>;

/// The served double: its URL and the (method, params) of every request it answered, in order.
pub struct RpcDouble {
    pub url: String,
    pub calls: Arc<Mutex<Vec<(String, Value)>>>,
}

impl RpcDouble {
    /// The params of every request for `method`, in order.
    pub fn calls_to(&self, method: &str) -> Vec<Value> {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|(m, _)| m == method)
            .map(|(_, p)| p.clone())
            .collect()
    }
}

/// Serve `answer` on a fresh local port. Single and batched requests are both
/// answered.
pub async fn serve<F>(answer: F) -> RpcDouble
where
    F: Fn(&str, &Value) -> Answer + Send + Sync + 'static,
{
    use axum::{routing::post, Json, Router};

    let answer = Arc::new(answer);
    let calls: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let recorded = calls.clone();
    let app = Router::new().route(
        "/",
        post(move |Json(req): Json<Value>| {
            let answer = answer.clone();
            let recorded = recorded.clone();
            async move {
                let one = |req: &Value| -> Value {
                    let method = req["method"].as_str().unwrap_or("").to_string();
                    let params = req["params"].clone();
                    recorded.lock().unwrap().push((method.clone(), params.clone()));
                    match answer(&method, &params) {
                        Ok(result) => serde_json::json!({"jsonrpc": "2.0", "id": req["id"], "result": result}),
                        Err((code, message)) => serde_json::json!({
                            "jsonrpc": "2.0", "id": req["id"], "error": {"code": code, "message": message}
                        }),
                    }
                };
                Json(match &req {
                    Value::Array(batch) => Value::Array(batch.iter().map(one).collect()),
                    single => one(single),
                })
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    RpcDouble {
        url: format!("http://{addr}"),
        calls,
    }
}

/// The answer to `eth_chainId` on the chain `chain_id`.
pub fn chain_id_answer(chain_id: u64) -> Answer {
    Ok(Value::String(format!("0x{chain_id:x}")))
}

/// Bytes as a JSON-RPC hex string.
pub fn hex_value(bytes: &[u8]) -> Value {
    Value::String(format!("0x{}", hex::encode(bytes)))
}

/// The answer of a call that returns a `bytes4`, as an account's
/// `isValidSignature` does.
pub fn bytes4_answer(value: [u8; 4]) -> Answer {
    let mut word = [0u8; 32];
    word[..4].copy_from_slice(&value);
    Ok(hex_value(&word))
}

/// The answer to an `eth_getCode`: no code for an account in `codeless`, some
/// for any other.
pub fn code_answer(params: &Value, codeless: &[Address]) -> Answer {
    let asked: Address = params[0]
        .as_str()
        .expect("an eth_getCode names its account")
        .parse()
        .unwrap();
    let code = if codeless.contains(&asked) {
        "0x"
    } else {
        "0x60"
    };
    Ok(Value::String(code.to_string()))
}

/// An `eth_call`'s target: all there is to read of a transfer that carries
/// no input.
pub fn callee_of(params: &Value) -> Address {
    params[0]["to"]
        .as_str()
        .expect("an eth_call names its target")
        .parse()
        .unwrap()
}

/// An `eth_call`'s target and input.
pub fn call_of(params: &Value) -> (Address, Vec<u8>) {
    let tx = &params[0];
    let to = callee_of(params);
    let input = tx["input"]
        .as_str()
        .or(tx["data"].as_str())
        .expect("an eth_call carries input");
    (to, hex::decode(input).unwrap())
}

/// An `eth_call`'s selector: the first four bytes of its input.
pub fn selector_of(params: &Value) -> [u8; 4] {
    let (_, input) = call_of(params);
    input[..4].try_into().unwrap()
}

/// What an `eth_sendRawTransaction` carried: the raw bytes, and the signed
/// transaction they encode.
pub fn sent_transaction(params: &Value) -> (Vec<u8>, alloy::consensus::TxEnvelope) {
    use alloy::eips::eip2718::Decodable2718;
    let raw = hex::decode(params[0].as_str().expect("a raw transaction")).unwrap();
    let tx = alloy::consensus::TxEnvelope::decode_2718(&mut raw.as_slice())
        .expect("a signed transaction");
    (raw, tx)
}

/// The base fee of the block the doubles answer (`block_at`), in wei.
pub const BASE_FEE: u64 = 1_000_000_000;

/// The gas the doubles answer an `eth_estimateGas` with.
pub const GAS_ESTIMATE: u64 = 0x100000;

/// `GAS_ESTIMATE` as a node answers it.
pub fn gas_estimate_answer() -> Answer {
    Ok(Value::String(format!("0x{GAS_ESTIMATE:x}")))
}

/// The answer to a method the test does not serve.
pub fn unserved(method: &str) -> Answer {
    Err((-32601, format!("the double does not serve {method}")))
}

/// The answer a node gives for an evaluated revert.
pub fn reverted() -> Answer {
    Err((3, "execution reverted".to_string()))
}

/// The latest block the doubles answer: its time is `timestamp`, its
/// gas limit 30,000,000.
pub fn block_at(timestamp: u64) -> Value {
    serde_json::json!({
        "hash": alloy::primitives::B256::repeat_byte(0x0b),
        "parentHash": alloy::primitives::B256::ZERO,
        "sha3Uncles": alloy::primitives::B256::ZERO,
        "miner": Address::ZERO,
        "stateRoot": alloy::primitives::B256::ZERO,
        "transactionsRoot": alloy::primitives::B256::ZERO,
        "receiptsRoot": alloy::primitives::B256::ZERO,
        "logsBloom": format!("0x{}", "00".repeat(256)),
        "difficulty": "0x0",
        "number": "0x2",
        "gasLimit": format!("0x{:x}", 30_000_000u64),
        "gasUsed": "0x0",
        "timestamp": format!("0x{timestamp:x}"),
        "extraData": "0x",
        "mixHash": alloy::primitives::B256::ZERO,
        "nonce": "0x0000000000000000",
        "baseFeePerGas": format!("0x{BASE_FEE:x}"),
        "uncles": [],
        "transactions": [],
    })
}
