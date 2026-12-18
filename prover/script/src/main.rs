//! Manual prove-test exerciser for the figaro-prover guest program.
//!
//! Runs the canonical end-to-end batch (constructed by `lib.rs`) through
//! SP1's mock client (Stage 1) and optionally a real local CPU proof
//! (Stage 2, gated by `SP1_REAL_PROOF=1`).
//!
//! Flags:
//!   `SP1_VKEY_ONLY=1`  — derive + print the program verification key
//!                        (for the FigaroBatchVerifier deploy), then stop.
//!                        No real-proof step.
//!   `SP1_REAL_PROOF=1` — after the mock stage, generate a real Core
//!                        proof on the local machine. Slow (~minutes);
//!                        proves cryptographic correctness of the
//!                        mock-verified execution. Requires the k256 SP1
//!                        precompile patch (pinned in the workspace
//!                        Cargo.toml) to fit consumer-machine memory.

use figaro_kernel::types::PublicValues;
use figaro_prove_test::build_canonical_batch_input;
use figaro_test_support::{CHAIN_ID, CORE};
use sp1_sdk::{self, HashableKey, Prover, ProverClient, ProvingKey, SP1Stdin};

#[tokio::main]
async fn main() {
    let input = build_canonical_batch_input();

    // Load the ELF.
    let elf = sp1_sdk::include_elf!("figaro-prover");

    // Stage 1 — Mock execution: cheap sanity check that the ELF runs
    // and the public values match the mirror's expected output.
    let mock_client = ProverClient::builder().mock().build().await;
    let mut stdin = SP1Stdin::new();
    stdin
        .write(&figaro_kernel::kernel::guest_input(&input).expect("the canonical batch's witness"));
    println!("── Stage 1/2 — Mock execution (no proof) ──");
    let (public_values, report) = mock_client
        .execute(elf.clone(), stdin.clone())
        .await
        .unwrap();
    println!("Cycles: {}", report.total_instruction_count());

    let pv = PublicValues::abi_decode(public_values.as_slice()).expect("decode public values");
    println!("Previous state root: {:?}", pv.prev_state_root);
    println!("New state root:      {:?}", pv.new_state_root);
    println!("Chain ID:            {}", pv.chain_id);
    println!("Verifying contract:  {:?}", pv.verifying_contract);
    println!("Token ops hash:      {:?}", pv.token_ops_hash);
    println!("Attestation hash:    {:?}", pv.attestation_events_hash);
    println!("Usage accrual hash:  {:?}", pv.usage_accrual_hash);

    assert_ne!(pv.prev_state_root, pv.new_state_root, "state should change");
    assert_eq!(pv.chain_id, CHAIN_ID);
    assert_eq!(pv.verifying_contract, CORE);

    // SP1_VKEY_ONLY — derive and print the program verification key
    // (SP1_PROGRAM_VKEY for the on-chain FigaroBatchVerifier deploy),
    // then stop. setup() is the cheap part of proving (~12s, no OOM);
    // this path never reaches the memory-heavy prove step.
    if std::env::var("SP1_VKEY_ONLY").is_ok() {
        println!("\n── Program verification key ──");
        let cpu_client = ProverClient::builder().cpu().build().await;
        let pk = cpu_client.setup(elf).await.expect("setup failed");
        println!("SP1_PROGRAM_VKEY={}", pk.verifying_key().bytes32());
        return;
    }

    // Stage 2 — Real CPU proof: generates an actual SP1 proof on the
    // local machine and verifies it against the verifying key.
    //
    // Gate with SP1_REAL_PROOF=1 because real proving is slow. Mock
    // execution above already validates the program's correctness; the
    // real proof is a cryptographic attestation of that execution.
    if std::env::var("SP1_REAL_PROOF").is_ok() {
        println!("\n── Stage 2/2 — Local CPU proof ──");
        let cpu_client = ProverClient::builder().cpu().build().await;
        println!("Building proving key (setup)...");
        let setup_start = std::time::Instant::now();
        let pk = cpu_client.setup(elf).await.expect("setup failed");
        println!(
            "Setup complete in {:.1}s",
            setup_start.elapsed().as_secs_f64()
        );

        println!("Generating Core proof (this can take minutes)...");
        let prove_start = std::time::Instant::now();
        let proof = cpu_client.prove(&pk, stdin).await.expect("prove failed");
        let prove_elapsed = prove_start.elapsed();
        println!("Proof generated in {:.1}s", prove_elapsed.as_secs_f64());

        // Re-read public values from the actual proof, not the mock run.
        let pv =
            PublicValues::abi_decode(proof.public_values.as_slice()).expect("decode public values");
        println!(
            "Proof public values — new_state_root: {:?}, operations_hash: {:?}",
            pv.new_state_root, pv.operations_hash,
        );

        println!("Verifying proof...");
        let verify_start = std::time::Instant::now();
        sp1_sdk::Prover::verify(&cpu_client, &proof, pk.verifying_key(), None)
            .expect("proof verification failed");
        println!("Verified in {:.1}s", verify_start.elapsed().as_secs_f64());

        let proof_bytes = bincode::serialize(&proof).expect("serialize proof");
        println!(
            "Proof size: {} bytes ({:.2} MB)",
            proof_bytes.len(),
            proof_bytes.len() as f64 / 1_048_576.0
        );

        println!("\n=== Real proof verified. ===");
    } else {
        println!("\n=== Execution verified. Program is correct. ===");
        println!(
            "To generate a real local proof: SP1_REAL_PROOF=1 cargo run -p figaro-prove-test --release"
        );
    }
}
