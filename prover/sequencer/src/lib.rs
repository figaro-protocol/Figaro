pub mod api;
pub mod assembler;
pub mod batch_loop;
pub mod fee;
pub mod gas;
pub mod mempool;
pub mod payment;
pub mod prover;
pub mod rebuild;
#[cfg(test)]
pub(crate) mod rpc_double;
// What the unit tests share with the integration tests, one file for both
// (`tests/support/mod.rs`). The unit tests name this crate as the
// integration tests do, so the file reads the same in both. Each uses its
// own part of the file.
#[cfg(test)]
extern crate self as figaro_sequencer;
pub mod state;
pub mod submitter;
#[cfg(test)]
#[allow(dead_code)]
#[path = "../tests/support/mod.rs"]
pub(crate) mod test_support;
