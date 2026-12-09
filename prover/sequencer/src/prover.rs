/// SP1 prover integration — executes the Figaro guest program in the
/// zkVM and returns proof + public values.
use figaro_kernel::kernel::apply_batch_with_state;
use figaro_kernel::state::KernelState;
use figaro_kernel::types::*;
use sp1_sdk::{self, Elf, HashableKey, ProveRequest, Prover, ProverClient, ProvingKey, SP1Stdin};
use tracing::info;

/// Result of proving a batch.
pub struct ProveResult {
    /// The public values committed by the proof.
    pub public_values: PublicValues,
    /// Net token positions for on-chain reconciliation.
    pub positions: Vec<NetPosition>,
    /// Side-effect events for on-chain re-emission.
    pub events: BatchEvents,
    /// Raw proof bytes (empty for mock prover).
    pub proof_bytes: Vec<u8>,
    /// Raw public values bytes (ABI-encoded for on-chain submission).
    pub public_values_bytes: Vec<u8>,
    /// The batch's operation stream, the bytes `settleBatch` publishes and
    /// hashes against public value 8 (`figaro_kernel::operation_stream`).
    pub operations_bytes: Vec<u8>,
    /// Post-batch mirror state for advancing the state mirror.
    pub post_state: KernelState,
}

/// Prove a batch.
///
/// The prover backend is selected by the `SP1_PROVER` environment variable:
/// unset or `mock` runs the mock prover (emits no proof; it serves a batch
/// verifier bound to `MockSP1Verifier`, which accepts any proof); `cpu` /
/// `cuda` run the real local SP1 prover; `network` submits the same program +
/// inputs to the Succinct Prover Network (`NETWORK_PRIVATE_KEY` = the requester
/// key that pays, in PROVE) and receives the proof — a LIVENESS dependency only: the proof still verifies
/// against the program vkey, so no prover can forge a resolving proof. Whoever
/// requests a proof pays for it (the relay operator) — never the protocol,
/// never its users. The inputs it submits are the batch's operations, its
/// usage claims and the witness of the state entries it touches (never the
/// whole state); an attestation carries its fingerprints alone, so no
/// party's content reaches the network's provers. The proof FORM is `SP1_PROOF_MODE`:
/// `groth16` (default) or `plonk` — it must match the form of the one SP1
/// verifier `FigaroBatchVerifier` is bound to, which names its circuit
/// (`VERIFIER_HASH()`); that verifier refuses a proof of the other form.
pub async fn prove_batch(batch: &BatchInput) -> Result<ProveResult, String> {
    // First: execute the mirror locally to get positions and events.
    // The SP1 guest program only commits PublicValues; positions and events
    // are side-effects computed locally and hash-verified on-chain.
    let (pv, positions, events, post_state) =
        apply_batch_with_state(batch).map_err(|e| format!("kernel execution failed: {e}"))?;

    info!(
        prev_root = ?pv.prev_state_root,
        new_root = ?pv.new_state_root,
        ops = batch.operations.len(),
        positions = positions.len(),
        "Kernel execution succeeded"
    );

    // The guest reads only the entries the batch touches, proved against the
    // previous root. Its run, natively, must reach the native run's public
    // values before any proving time is spent.
    let guest = figaro_kernel::kernel::guest_input(batch)
        .map_err(|e| format!("the witness could not be built: {e}"))?;
    let (guest_pv, _, _) = figaro_kernel::kernel::apply_guest(&guest)
        .map_err(|e| format!("the guest's run refused the witness: {e}"))?;
    if guest_pv.abi_encode() != pv.abi_encode() {
        return Err("the guest's run reached other public values than the native run".to_string());
    }

    let elf = sp1_sdk::include_elf!("figaro-prover");
    let mut stdin = SP1Stdin::new();
    stdin.write(&guest);

    let proof_bytes = if real_prover_selected() {
        prove_wrapped(elf, stdin, &pv, proof_mode()?).await?
    } else {
        prove_mock(elf, stdin, &pv).await?
    };

    let public_values_bytes = pv.abi_encode();

    Ok(ProveResult {
        public_values: pv,
        positions,
        events,
        proof_bytes,
        public_values_bytes,
        operations_bytes: figaro_kernel::operation_stream::encode_operation_stream(
            &batch.operations,
            &batch.usage_claims,
        ),
        post_state,
    })
}

/// Whether to generate a real proof, per the `SP1_PROVER` env var. Unset or
/// `mock` → mock prover, for a batch verifier bound to `MockSP1Verifier`, which
/// accepts any proof; any other value → a real, wrapped proof.
fn real_prover_selected() -> bool {
    match std::env::var("SP1_PROVER") {
        Ok(v) => !v.is_empty() && !v.eq_ignore_ascii_case("mock"),
        Err(_) => false,
    }
}

/// The on-chain proof form, per `SP1_PROOF_MODE`: `groth16` (default) or
/// `plonk`. Anything else is a configuration error, refused before proving.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProofMode {
    Groth16,
    Plonk,
}

/// The calldata a real proof occupies in `settleBatch`, by form: what the
/// gas estimate charges per byte before the proof exists. A Groth16 proof's
/// bytes are 356 on every batch settled on Sepolia; a PLONK proof is larger,
/// and its figure is a ceiling. With no real prover selected the mock
/// verifier takes no proof bytes.
pub fn proof_calldata_len() -> usize {
    if !real_prover_selected() {
        return 0;
    }
    match proof_mode() {
        Ok(ProofMode::Plonk) => 1_536,
        _ => 356,
    }
}

pub fn proof_mode() -> Result<ProofMode, String> {
    match std::env::var("SP1_PROOF_MODE") {
        Err(_) => Ok(ProofMode::Groth16),
        Ok(v) if v.is_empty() || v.eq_ignore_ascii_case("groth16") => Ok(ProofMode::Groth16),
        Ok(v) if v.eq_ignore_ascii_case("plonk") => Ok(ProofMode::Plonk),
        Ok(v) => Err(format!(
            "SP1_PROOF_MODE must be `groth16` or `plonk`, got `{v}`"
        )),
    }
}

/// The verification key of the guest this binary embeds — the fingerprint
/// `FigaroBatchVerifier` pins as `programVKey`. Derived from the ELF the way
/// `figaro-prove-test`'s `SP1_VKEY_ONLY` path derives it (setup is the cheap
/// part of proving: seconds, no proof). Printed by `sequencer --vkey`, and
/// compared at startup with the deployed verifier's.
///
/// Setup is minutes on a small host, so the result is cached in the temp
/// dir under the hash of the ELF bytes and this crate's version: a pure
/// function of both, so the cache can only ever hold the right answer for
/// the guest it names. `--vkey` and the startup check then cost one setup
/// per guest per machine, not one per run.
pub async fn embedded_vkey() -> Result<alloy_primitives::B256, String> {
    let elf = sp1_sdk::include_elf!("figaro-prover");
    let cache = std::env::temp_dir().join(format!(
        "figaro-sequencer-vkey-{:x}-{}",
        alloy_primitives::keccak256(&elf[..]),
        env!("CARGO_PKG_VERSION")
    ));
    if let Ok(cached) = std::fs::read_to_string(&cache) {
        if let Ok(vkey) = cached.trim().parse::<alloy_primitives::B256>() {
            return Ok(vkey);
        }
    }
    let client = ProverClient::builder().cpu().build().await;
    let pk = client
        .setup(elf)
        .await
        .map_err(|e| format!("SP1 setup failed: {e}"))?;
    let vkey: alloy_primitives::B256 = pk
        .verifying_key()
        .bytes32()
        .parse()
        .map_err(|e| format!("vkey is not a bytes32: {e}"))?;
    // Best effort: a cache that cannot be written only costs the next run
    // its setup.
    let _ = std::fs::write(&cache, format!("{vkey:?}\n"));
    Ok(vkey)
}

/// Mock prover, for a batch verifier bound to `MockSP1Verifier`, which accepts
/// any proof. Executes the guest program to validate it and to
/// cross-check state roots, but emits no proof — the on-chain
/// `MockSP1Verifier` accepts the resulting empty proof.
async fn prove_mock(elf: Elf, stdin: SP1Stdin, pv: &PublicValues) -> Result<Vec<u8>, String> {
    let client = ProverClient::builder().mock().build().await;
    let (sp1_pv, report) = client
        .execute(elf, stdin)
        .await
        .map_err(|e| format!("SP1 execution failed: {e}"))?;
    info!(
        cycles = report.total_instruction_count(),
        "SP1 execution complete"
    );
    check_committed_values(sp1_pv.as_slice(), pv)?;
    Ok(Vec::new())
}

/// Real prover, for a batch verifier bound to a real SP1 verifier. Generates a
/// WRAPPED proof — Groth16 or PLONK per `mode`, each the form one SP1 verifier
/// contract verifies on-chain —
/// with the prover backend named by `SP1_PROVER` (`cpu`, `cuda`, `network`).
async fn prove_wrapped(
    elf: Elf,
    stdin: SP1Stdin,
    pv: &PublicValues,
    mode: ProofMode,
) -> Result<Vec<u8>, String> {
    let client = ProverClient::from_env().await;
    let pk = client
        .setup(elf)
        .await
        .map_err(|e| format!("SP1 setup failed: {e}"))?;
    info!(?mode, "Generating wrapped proof (this can take minutes)");
    let request = client.prove(&pk, stdin);
    let proof = match mode {
        ProofMode::Groth16 => request
            .groth16()
            .await
            .map_err(|e| format!("SP1 Groth16 proving failed: {e}"))?,
        ProofMode::Plonk => request
            .plonk()
            .await
            .map_err(|e| format!("SP1 PLONK proving failed: {e}"))?,
    };
    check_committed_values(proof.public_values.as_slice(), pv)?;
    Ok(proof.bytes())
}

/// The proof's committed bytes and the local mirror execution must encode the
/// same public values; a mismatch means the guest program and the host mirror
/// have diverged. Byte equality, not field equality: these are the exact bytes
/// the on-chain verifier hashes against the proof's committed digest.
fn check_committed_values(committed: &[u8], local: &PublicValues) -> Result<(), String> {
    if committed != local.abi_encode().as_slice() {
        return Err("SP1 and local execution committed different public values".into());
    }
    Ok(())
}

#[cfg(test)]
mod proof_mode_tests {
    use super::{check_committed_values, proof_calldata_len, proof_mode, ProofMode};

    /// One test walks every case of both variables: they are process-global,
    /// so parallel tests over them would race. No other test of this crate's
    /// library reads `SP1_PROVER` or `SP1_PROOF_MODE` (no inline test calls
    /// `prove_batch`), so setting them here moves no other test.
    #[test]
    fn proof_mode_reads_sp1_proof_mode() {
        std::env::remove_var("SP1_PROOF_MODE");
        assert_eq!(proof_mode(), Ok(ProofMode::Groth16));
        std::env::set_var("SP1_PROOF_MODE", "");
        assert_eq!(proof_mode(), Ok(ProofMode::Groth16));
        std::env::set_var("SP1_PROOF_MODE", "Groth16");
        assert_eq!(proof_mode(), Ok(ProofMode::Groth16));
        std::env::set_var("SP1_PROOF_MODE", "plonk");
        assert_eq!(proof_mode(), Ok(ProofMode::Plonk));
        std::env::set_var("SP1_PROOF_MODE", "stark");
        assert!(proof_mode().unwrap_err().contains("stark"));
        std::env::remove_var("SP1_PROOF_MODE");

        // The proof's calldata the plan charges: none for the mock prover
        // (unset or `mock`), whatever the form; 356 bytes for a Groth16
        // proof and 1,536 for a PLONK one under a real prover.
        std::env::remove_var("SP1_PROVER");
        std::env::set_var("SP1_PROOF_MODE", "plonk");
        assert_eq!(proof_calldata_len(), 0, "no prover named: the mock");
        std::env::set_var("SP1_PROVER", "mock");
        assert_eq!(proof_calldata_len(), 0, "the mock prover");
        std::env::set_var("SP1_PROVER", "");
        assert_eq!(proof_calldata_len(), 0, "an empty name: the mock");
        std::env::set_var("SP1_PROVER", "cpu");
        assert_eq!(proof_calldata_len(), 1_536, "a real prover, PLONK");
        std::env::remove_var("SP1_PROOF_MODE");
        assert_eq!(
            proof_calldata_len(),
            356,
            "a real prover, Groth16 by default"
        );
        std::env::set_var("SP1_PROOF_MODE", "groth16");
        assert_eq!(proof_calldata_len(), 356, "a real prover, Groth16");
        std::env::remove_var("SP1_PROVER");
        std::env::remove_var("SP1_PROOF_MODE");
    }

    /// A proof's committed bytes stand only when they are the local run's
    /// public values, byte for byte: one byte changed, or a word missing, is
    /// refused as the guest and the host diverging.
    #[test]
    fn a_proof_committing_other_public_values_is_refused() {
        let input = figaro_prove_test::build_canonical_batch_input();
        let (pv, _, _, _) =
            figaro_kernel::kernel::apply_batch_with_state(&input).expect("the canonical batch");
        let local = pv.abi_encode();
        assert_eq!(check_committed_values(&local, &pv), Ok(()));

        let mut one_byte = local.clone();
        one_byte[40] ^= 0x01; // inside word 1, the new state root
        let mut short = local.clone();
        short.truncate(local.len() - 32);
        for committed in [one_byte, short] {
            assert_eq!(
                check_committed_values(&committed, &pv),
                Err("SP1 and local execution committed different public values".to_string())
            );
        }
    }
}
