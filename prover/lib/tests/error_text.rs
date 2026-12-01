//! The text of a refusal. No rule of the proof program reads it, but the
//! relay hands it to the submitter whose operation it refused (`/submit`'s
//! answer, a dead letter's reason, `/status`), and its tests match on it.
//! Each expected string is written here by hand: the variant's name, and the
//! value each field carries, in decimal for an amount and in hex for a hash.
use alloy_primitives::{B256, U256};
use figaro_kernel::types::KernelError;

#[test]
fn a_refusal_s_text_names_its_kind_and_its_figures() {
    let cases = [
        (KernelError::ZeroPayment, "ZeroPayment".to_string()),
        (
            KernelError::InvalidBuyerSignature,
            "InvalidBuyerSignature".to_string(),
        ),
        (
            KernelError::RunningTotalMismatch {
                expected: U256::from(151u64),
                actual: U256::from(150u64),
            },
            "RunningTotalMismatch(expected=151, actual=150)".to_string(),
        ),
        (
            KernelError::IncompleteOrderList {
                required: 3,
                provided: 2,
            },
            "IncompleteOrderList(required=3, provided=2)".to_string(),
        ),
        (
            KernelError::StaleResolveAuthorization {
                signed: U256::from(100u64),
                current: U256::from(107u64),
            },
            "StaleResolveAuthorization(signed=100, current=107)".to_string(),
        ),
        (
            KernelError::OrderNotCommitted(B256::repeat_byte(0xab)),
            format!("OrderNotCommitted(0x{})", "ab".repeat(32)),
        ),
        (
            KernelError::UsageOrderNotResolved(B256::repeat_byte(0x01)),
            format!("UsageOrderNotResolved(0x{})", "01".repeat(32)),
        ),
    ];
    for (error, text) in cases {
        assert_eq!(error.to_string(), text);
    }
}
