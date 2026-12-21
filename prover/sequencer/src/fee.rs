//! The order fee, in the relay's language: the rule `sdk/src/orderFee.ts`
//! states, and the check of the leaf that names an order's process design
//! (`sdk/src/agreement.ts`).
//!
//! The fee is a third of the gas the order's commit and resolve cost on the
//! direct path, at the base fee, charged at the commit alone: 60 percent to
//! the designer of the order's process design, 30 to the DAO and the rest to
//! the founder (`docs/DESIGN_DECISIONS.md` § 62). The two implementations
//! are held to one file of vectors, `test/fixtures/order-fee-vectors.json`,
//! which each reads in its tests.
//!
//! Pure: no read of the chain here. Who is paid and how is `payment.rs`.

use alloy_primitives::{b256, keccak256, Address, B256, U256};
use serde::{Deserialize, Serialize};

/// The gas constants of `sdk/src/gasCeilings.ts` the fee is computed from
/// (`COMMIT_GAS_PER_ORDER`, `RESOLVE_GAS_PER_ORDER`, `RESOLVE_FIXED_OVERHEAD`):
/// what the direct path spends on an order, never this relay's own plan
/// (`gas.rs`).
const COMMIT_GAS_PER_ORDER: u64 = 383_000;
const RESOLVE_GAS_PER_ORDER: u64 = 30_000;
const RESOLVE_FIXED_OVERHEAD: u64 = 73_000;

/// The fee is the order's gas divided by this, at the base fee.
const ORDER_FEE_GAS_DIVISOR: u64 = 3;

/// The designer's and the DAO's shares, in percent; the founder takes the rest.
const DESIGNER_SHARE_PCT: u64 = 60;
const DAO_SHARE_PCT: u64 = 30;

/// The order fee in wei at `base_fee`, for an order that opens its process
/// (`root`) or joins one, rounded down.
pub fn order_fee(root: bool, base_fee: u64) -> U256 {
    let gas = COMMIT_GAS_PER_ORDER
        + RESOLVE_GAS_PER_ORDER
        + if root { RESOLVE_FIXED_OVERHEAD } else { 0 };
    U256::from(gas) * U256::from(base_fee) / U256::from(ORDER_FEE_GAS_DIVISOR)
}

/// Whose share of the fee.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FeeRole {
    Designer,
    Dao,
    Founder,
}

/// The addresses the fee is paid to. No designer when the order names no
/// process design, one nobody registered, or one whose deposit was withdrawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeRecipients {
    pub designer: Option<Address>,
    pub dao: Address,
    pub founder: Address,
}

/// One share of an order's fee.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeShare {
    pub role: FeeRole,
    pub to: Address,
    pub value: U256,
}

/// The fee divided among its recipients, in the order designer, DAO,
/// founder. The designer's and the DAO's percentages round down and the
/// founder takes the rest. A share with no designer to take it, and the
/// share of each address in `refuses`, goes to the DAO, so the shares always
/// add up to the fee; one of zero wei is left out.
pub fn order_fee_shares(
    fee: U256,
    recipients: &FeeRecipients,
    refuses: &[Address],
) -> Vec<FeeShare> {
    let part = |pct: u64| fee * U256::from(pct) / U256::from(100u64);
    let mut designer = part(DESIGNER_SHARE_PCT);
    let mut dao = part(DAO_SHARE_PCT);
    let mut founder = fee - designer - dao;
    let designer_to = recipients.designer.filter(|to| !refuses.contains(to));
    if designer_to.is_none() {
        dao += designer;
        designer = U256::ZERO;
    }
    if refuses.contains(&recipients.founder) {
        dao += founder;
        founder = U256::ZERO;
    }
    [
        (
            FeeRole::Designer,
            designer_to.unwrap_or(recipients.dao),
            designer,
        ),
        (FeeRole::Dao, recipients.dao, dao),
        (FeeRole::Founder, recipients.founder, founder),
    ]
    .into_iter()
    .filter(|(_, _, value)| !value.is_zero())
    .map(|(role, to, value)| FeeShare { role, to, value })
    .collect()
}

/// `keccak256("figaro-agreement-provenance")`: the reserved key of the
/// agreement's provenance leaf (`PROVENANCE_LEAF_KEY`, `sdk/src/agreement.ts`).
pub const PROVENANCE_LEAF_KEY: B256 =
    b256!("26dc18a2251a8f4629ada6df88b7c98553e011c08682d28ce5bb51a441227dc6");

/// The agreement's provenance leaf, opened: the two registered hashes it
/// names and the merkle proof that it is in the agreement the parties signed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProvenanceProof {
    pub agreement_hash: B256,
    pub process_design_hash: B256,
    pub inclusion_proof: Vec<B256>,
}

impl ProvenanceProof {
    /// Whether the leaf of these two hashes is in the agreement whose merkle
    /// root is `checkout_hash`: the leaf rebuilt from its canonical JSON
    /// bytes, opened as `AttestationCoordinator` opens any leaf.
    pub fn opens(&self, checkout_hash: &B256) -> bool {
        let bytes = format!(
            r#"{{"agreementHash":"{:#x}","processDesignHash":"{:#x}"}}"#,
            self.agreement_hash, self.process_design_hash
        );
        let leaf =
            figaro_kernel::kernel::format_leaf(&PROVENANCE_LEAF_KEY, &keccak256(bytes.as_bytes()));
        figaro_kernel::merkle::verify_inclusion(&self.inclusion_proof, *checkout_hash, leaf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vectors() -> serde_json::Value {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../test/fixtures/order-fee-vectors.json"
        );
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn read<T: std::str::FromStr>(v: &serde_json::Value) -> T
    where
        T::Err: std::fmt::Debug,
    {
        v.as_str().unwrap().parse().unwrap()
    }

    #[test]
    fn the_reserved_key_is_the_hash_of_its_label() {
        assert_eq!(
            PROVENANCE_LEAF_KEY,
            keccak256("figaro-agreement-provenance")
        );
    }

    /// The fee and its shares are the SDK's, on every vector both read: a
    /// changed constant, percentage or rounding on either side fails there.
    #[test]
    fn the_fee_and_its_shares_are_the_sdks() {
        let vectors = vectors();
        let fees = vectors["fees"].as_array().unwrap();
        assert!(fees.len() >= 8);
        for v in fees {
            let fee = order_fee(v["root"].as_bool().unwrap(), read(&v["baseFeePerGas"]));
            assert_eq!(fee, read::<U256>(&v["fee"]), "{v}");
            let recipients = FeeRecipients {
                designer: (!v["designer"].is_null()).then(|| read(&v["designer"])),
                dao: read(&v["dao"]),
                founder: read(&v["founder"]),
            };
            let refuses: Vec<Address> = v["refuses"]
                .as_array()
                .unwrap()
                .iter()
                .map(|role| match role.as_str().unwrap() {
                    "designer" => recipients.designer.unwrap(),
                    "founder" => recipients.founder,
                    other => panic!("no such role to refuse: {other}"),
                })
                .collect();
            let shares = order_fee_shares(fee, &recipients, &refuses);
            let expected: Vec<FeeShare> = v["shares"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| FeeShare {
                    role: serde_json::from_value(s["role"].clone()).unwrap(),
                    to: read(&s["to"]),
                    value: read(&s["value"]),
                })
                .collect();
            assert_eq!(shares, expected, "{v}");
            assert_eq!(
                shares.iter().fold(U256::ZERO, |sum, s| sum + s.value),
                fee,
                "the shares add up to the fee"
            );
        }
    }

    /// A provenance leaf opens against the signed root it is in, and a false
    /// one (another design, another agreement, a changed proof, another
    /// order's root) does not.
    #[test]
    fn a_provenance_leaf_opens_only_under_the_agreement_that_holds_it() {
        let vectors = vectors();
        let cases = vectors["provenance"].as_array().unwrap();
        assert!(cases.iter().any(|v| v["opens"] == true));
        assert!(cases.iter().any(|v| v["opens"] == false));
        for v in cases {
            let proof = ProvenanceProof {
                agreement_hash: read(&v["agreementHash"]),
                process_design_hash: read(&v["processDesignHash"]),
                inclusion_proof: v["inclusionProof"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(read)
                    .collect(),
            };
            assert_eq!(
                proof.opens(&read(&v["checkoutHash"])),
                v["opens"].as_bool().unwrap(),
                "{v}"
            );
        }
    }
}
