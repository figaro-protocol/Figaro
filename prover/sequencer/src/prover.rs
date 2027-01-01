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

/// `batch` run by the Core's rules, natively, as the mirror runs it: what
/// it publishes and the state it reaches, with no proof yet. The tick plans a
/// batch's gas from this run, and `prove_batch` proves it.
pub fn execute(batch: &BatchInput) -> Result<ProveResult, String> {
    let (pv, positions, events, post_state) =
        apply_batch_with_state(batch).map_err(|e| format!("kernel execution failed: {e}"))?;
    Ok(ProveResult {
        public_values_bytes: pv.abi_encode(),
        public_values: pv,
        positions,
        events,
        proof_bytes: Vec::new(),
        operations_bytes: figaro_kernel::operation_stream::encode_operation_stream(
            &batch.operations,
        ),
        post_state,
    })
}

/// The guest program this binary embeds.
fn guest_elf() -> Elf {
    sp1_sdk::include_elf!("figaro-prover")
}

/// Prove a batch.
///
/// The prover backend is selected by the `SP1_PROVER` environment variable:
/// unset or `mock` runs the mock prover (emits no proof; it serves a batch
/// verifier bound to `MockSP1Verifier`, which accepts any proof); `cpu` runs
/// the real local SP1 prover; `network` submits the same program +
/// inputs to the Succinct Prover Network (`NETWORK_PRIVATE_KEY` = the requester
/// key that pays, in PROVE) and receives the proof — a LIVENESS dependency only: the proof still verifies
/// against the program vkey, so no prover can forge a resolving proof. Whoever
/// requests a proof pays for it (the relay's operator), never the protocol. The inputs it submits are the batch's operations
/// and the witness of the state entries it touches (never the
/// whole state); an attestation carries its fingerprints alone, so no
/// party's content reaches the network's provers. The proof FORM is `SP1_PROOF_MODE`:
/// `groth16` (default) or `plonk` — it must match the form of the one SP1
/// verifier `FigaroBatchVerifier` is bound to, which names its circuit
/// (`VERIFIER_HASH()`); that verifier refuses a proof of the other form.
pub async fn prove_batch(batch: &BatchInput) -> Result<ProveResult, String> {
    // First: execute the mirror locally to get positions and events.
    // The SP1 guest program only commits PublicValues; positions and events
    // are side-effects computed locally and hash-verified on-chain.
    let mut result = execute(batch)?;
    let pv = &result.public_values;

    info!(
        prev_root = ?pv.prev_state_root,
        new_root = ?pv.new_state_root,
        ops = batch.operations.len(),
        positions = result.positions.len(),
        "Kernel execution succeeded"
    );

    // The guest reads only the entries the batch touches, proved against the
    // previous root. Its run, natively, must reach the native run's public
    // values before any proving time is spent.
    let guest = figaro_kernel::kernel::guest_input(batch)
        .map_err(|e| format!("the witness could not be built: {e}"))?;
    let (guest_pv, _, _) = figaro_kernel::kernel::apply_guest(&guest)
        .map_err(|e| format!("the guest's run refused the witness: {e}"))?;
    if guest_pv.abi_encode() != result.public_values_bytes {
        return Err("the guest's run reached other public values than the native run".to_string());
    }

    let elf = guest_elf();
    let mut stdin = SP1Stdin::new();
    stdin.write(&guest);

    result.proof_bytes = match prover_backend()? {
        ProverBackend::Mock => prove_mock(elf, stdin, pv).await?,
        ProverBackend::Cpu | ProverBackend::Network => {
            prove_wrapped(elf, stdin, pv, proof_mode()?).await?
        }
    };
    Ok(result)
}

/// Who proves, per `SP1_PROVER`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProverBackend {
    /// No proof, for a batch verifier bound to `MockSP1Verifier`, which
    /// accepts any.
    Mock,
    /// A real, wrapped proof made on this machine.
    Cpu,
    /// A real, wrapped proof made by the Succinct Prover Network.
    Network,
}

/// The prover `SP1_PROVER` names: unset or empty is the mock. The names are
/// exact, in lower case, because the SP1 library reads the variable again and
/// aborts the process at any other spelling. Anything else is a
/// configuration error, refused at startup.
pub fn prover_backend() -> Result<ProverBackend, String> {
    match std::env::var("SP1_PROVER").as_deref() {
        Err(std::env::VarError::NotPresent) | Ok("" | "mock") => Ok(ProverBackend::Mock),
        Ok("cpu") => Ok(ProverBackend::Cpu),
        Ok("network") => Ok(ProverBackend::Network),
        other => Err(format!(
            "SP1_PROVER must be `mock`, `cpu` or `network`, in lower case, got `{}`",
            other.unwrap_or("(not text)")
        )),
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
    if prover_backend() == Ok(ProverBackend::Mock) {
        return 0;
    }
    match proof_mode() {
        Ok(ProofMode::Plonk) => PLONK_PROOF_BYTES,
        _ => GROTH16_PROOF_BYTES,
    }
}

/// The bytes of a Groth16 proof as `settleBatch` carries it.
pub const GROTH16_PROOF_BYTES: usize = 356;

/// The most bytes a PLONK proof takes as `settleBatch` carries it.
pub const PLONK_PROOF_BYTES: usize = 1_536;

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
/// part of proving: seconds, no proof). That second derivation stays: it is
/// the release's independent check, and the box build fails unless the two
/// keys are equal (`.github/actions/box-build/action.yml`). Printed by `sequencer --vkey`, and
/// compared at startup with the deployed verifier's.
///
/// Setup is minutes on a small host, so the result is cached under the
/// hash of the ELF bytes and this crate's version, in the user's own cache
/// directory ([`vkey_cache_dir`]). The key is a pure function of both, but
/// a cached value is not checked against them: reading it back is all the
/// cache saves. So it is trusted only where no other user can have written
/// it ([`read_cached_vkey`]), and written so that no link redirects the
/// write ([`write_cached_vkey`]). `--vkey` and the startup check then cost
/// one setup per guest per user, not one per run.
pub async fn embedded_vkey() -> Result<alloy_primitives::B256, String> {
    let elf = guest_elf();
    let name = vkey_cache_name(&elf[..]);
    let dir = vkey_cache_dir();
    if let Some(vkey) = dir.as_deref().and_then(|d| read_cached_vkey(d, &name)) {
        return Ok(vkey);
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
    if let Some(dir) = dir {
        write_cached_vkey(&dir, &name, vkey);
    }
    Ok(vkey)
}

/// The name [`embedded_vkey`] caches the key of the guest `elf` under, in
/// [`VKEY_CACHE_DIR`]: the hash of the ELF bytes and this crate's version.
pub fn vkey_cache_name(elf: &[u8]) -> String {
    format!(
        "figaro-sequencer-vkey-{:x}-{}",
        alloy_primitives::keccak256(elf),
        env!("CARGO_PKG_VERSION")
    )
}

/// The relay's own directory under the user's cache directory.
pub const VKEY_CACHE_DIR: &str = "figaro-sequencer";

/// The user's own cache directory for the key: `$XDG_CACHE_HOME`, else
/// `~/.cache`, then [`VKEY_CACHE_DIR`], made with no access for others when
/// it is new. Never the shared temp directory, where any user can plant a
/// file under a name known in advance. `None` (no cache) when neither
/// variable is set, and off unix, where the mode checks below do not exist.
fn vkey_cache_dir() -> Option<std::path::PathBuf> {
    if !cfg!(unix) {
        return None;
    }
    let base = std::env::var_os("XDG_CACHE_HOME")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(|h| std::path::PathBuf::from(h).join(".cache"))
        })?;
    let dir = base.join(VKEY_CACHE_DIR);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        let _ = std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir);
    }
    Some(dir)
}

/// Whether `dir` is a directory no other user can write to: a real one, not
/// a link, with no write bit for its group or for others, and one this
/// process can create a file in. With those bits clear only the owner can
/// create a file there, so the last test refuses a directory another user
/// made first, at a path such as a shared `XDG_CACHE_HOME`.
#[cfg(unix)]
fn dir_is_private(dir: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let mode_ok = std::fs::symlink_metadata(dir)
        .is_ok_and(|m| m.file_type().is_dir() && m.permissions().mode() & 0o022 == 0);
    if !mode_ok {
        return false;
    }
    let probe = dir.join(format!(".probe.{}", unique_suffix()));
    let created = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .is_ok();
    if created {
        let _ = std::fs::remove_file(&probe);
    }
    created
}

/// This process's id and the nanoseconds since the epoch, `<id>.<nanoseconds>`:
/// what makes a file name no other run uses.
pub fn unique_suffix() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    format!("{}.{nanos}", std::process::id())
}

/// The cached key, when it can only have been written by this user: the
/// directory is private ([`dir_is_private`]) and the entry is a plain file,
/// not a link, that no other user can write. Anything else is no cache.
#[cfg(unix)]
fn read_cached_vkey(dir: &std::path::Path, name: &str) -> Option<alloy_primitives::B256> {
    use std::os::unix::fs::PermissionsExt;
    if !dir_is_private(dir) {
        return None;
    }
    let path = dir.join(name);
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if !meta.file_type().is_file() || meta.permissions().mode() & 0o022 != 0 {
        return None;
    }
    std::fs::read_to_string(&path).ok()?.trim().parse().ok()
}

/// Best effort: a cache that cannot be written only costs the next run its
/// setup. Written whole, through no link (`state::write_whole`).
#[cfg(unix)]
fn write_cached_vkey(dir: &std::path::Path, name: &str, vkey: alloy_primitives::B256) {
    if dir_is_private(dir) {
        let _ = crate::state::write_whole(&dir.join(name), format!("{vkey:?}\n").as_bytes());
    }
}

#[cfg(not(unix))]
fn read_cached_vkey(_dir: &std::path::Path, _name: &str) -> Option<alloy_primitives::B256> {
    None
}

#[cfg(not(unix))]
fn write_cached_vkey(_dir: &std::path::Path, _name: &str, _vkey: alloy_primitives::B256) {}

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
/// with the prover backend named by `SP1_PROVER` (`cpu`, `network`).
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
    use super::{
        check_committed_values, guest_elf, proof_calldata_len, proof_mode, prove_mock,
        prove_wrapped, prover_backend, ProofMode, ProverBackend,
    };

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
        // One spelling of each name: a name the SP1 library would abort on
        // is refused here, with the names that are taken.
        assert_eq!(prover_backend(), Ok(ProverBackend::Cpu));
        std::env::set_var("SP1_PROVER", "network");
        assert_eq!(prover_backend(), Ok(ProverBackend::Network));
        for name in ["CPU", "Mock", "cuda", "light"] {
            std::env::set_var("SP1_PROVER", name);
            let why = prover_backend().unwrap_err();
            assert!(
                why.contains("`mock`, `cpu` or `network`") && why.contains(name),
                "{why}"
            );
        }
        std::env::remove_var("SP1_PROVER");
        assert_eq!(prover_backend(), Ok(ProverBackend::Mock));
        std::env::remove_var("SP1_PROOF_MODE");

        // A guest the prover cannot set up is an error, never proof bytes.
        // Here, for `prove_wrapped` has the SP1 library read `SP1_PROVER`.
        std::env::set_var("SP1_PROVER", "mock");
        let input = figaro_prove_test::build_canonical_batch_input();
        let pv = super::execute(&input).unwrap().public_values;
        let made = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(prove_wrapped(
                sp1_sdk::Elf::Static(b"no guest program"),
                sp1_sdk::SP1Stdin::new(),
                &pv,
                ProofMode::Groth16,
            ));
        std::env::remove_var("SP1_PROVER");
        let why = made.unwrap_err();
        assert!(why.starts_with("SP1 setup failed"), "{why}");
    }

    /// The mock prover makes no proof, but it runs the guest and holds what
    /// it commits to the local run's public values.
    #[tokio::test]
    async fn the_mock_prover_refuses_values_the_guest_did_not_commit() {
        let guest = figaro_prove_test::canonical_guest_input();
        let input = figaro_prove_test::build_canonical_batch_input();
        let mut pv = super::execute(&input).unwrap().public_values;
        pv.new_state_root = pv.prev_state_root;
        let made = prove_mock(guest_elf(), figaro_prove_test::guest_stdin(&guest), &pv).await;
        let why = made.unwrap_err();
        assert!(why.contains("different public values"), "{why}");
    }

    /// Two names made at different times differ, within one process too.
    #[test]
    fn a_unique_suffix_is_not_given_twice() {
        let first = super::unique_suffix();
        std::thread::sleep(std::time::Duration::from_millis(2));
        assert_ne!(first, super::unique_suffix());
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

#[cfg(all(test, unix))]
mod vkey_cache_tests {
    use super::{read_cached_vkey, write_cached_vkey};
    use alloy_primitives::B256;
    use std::os::unix::fs::{symlink, DirBuilderExt, PermissionsExt};
    use std::path::PathBuf;

    /// A fresh directory of this test's own, at `mode`.
    fn fresh_dir(tag: &str, mode: u32) -> PathBuf {
        let dir = crate::test_support::temp_path(&format!("vkey-cache-test-{tag}"));
        std::fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode)).unwrap();
        dir
    }

    /// A link planted at the cache's path is replaced, never written
    /// through: the file it points at keeps its bytes.
    #[test]
    fn a_link_at_the_cache_path_is_not_followed() {
        let dir = fresh_dir("link", 0o700);
        let elsewhere = fresh_dir("victim", 0o700);
        let victim = elsewhere.join("victim");
        std::fs::write(&victim, b"the victim's bytes").unwrap();
        symlink(&victim, dir.join("key")).unwrap();

        let vkey = B256::repeat_byte(0x11);
        write_cached_vkey(&dir, "key", vkey);

        assert_eq!(
            std::fs::read(&victim).unwrap(),
            b"the victim's bytes",
            "the write followed the link"
        );
        let meta = std::fs::symlink_metadata(dir.join("key")).unwrap();
        assert!(meta.file_type().is_file(), "the link is replaced by a file");
        assert_eq!(read_cached_vkey(&dir, "key"), Some(vkey));
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::remove_dir_all(&elsewhere).unwrap();
    }

    /// A value another user could have planted is never returned: one in
    /// a directory others may write (a shared temp directory is one), one
    /// behind a link, and one in a file others may write.
    #[test]
    fn a_value_another_user_could_plant_is_not_returned() {
        let planted = format!("{:?}\n", B256::repeat_byte(0xee));

        let shared = fresh_dir("shared", 0o777);
        std::fs::write(shared.join("key"), &planted).unwrap();
        assert_eq!(
            read_cached_vkey(&shared, "key"),
            None,
            "a value in a directory others may write"
        );
        std::fs::remove_dir_all(&shared).unwrap();

        let private = fresh_dir("private", 0o700);
        let elsewhere = fresh_dir("planted", 0o700);
        std::fs::write(elsewhere.join("value"), &planted).unwrap();
        symlink(elsewhere.join("value"), private.join("key")).unwrap();
        assert_eq!(
            read_cached_vkey(&private, "key"),
            None,
            "a value behind a link"
        );
        let open = private.join("open");
        std::fs::write(&open, &planted).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o666)).unwrap();
        assert_eq!(
            read_cached_vkey(&private, "open"),
            None,
            "a value in a file others may write"
        );
        std::fs::remove_dir_all(&private).unwrap();
        std::fs::remove_dir_all(&elsewhere).unwrap();
    }

    /// A directory another user made first, at mode 0755 with a key of
    /// theirs at 0644, passes every mode check; this process cannot create
    /// a file in it, so its value is never returned. A directory this test
    /// owns at 0555 stands in for it, since the test cannot make one owned
    /// by another user.
    #[test]
    fn a_directory_this_process_cannot_write_is_no_cache() {
        let planted = format!("{:?}\n", B256::repeat_byte(0xdd));
        let theirs = fresh_dir("theirs", 0o700);
        std::fs::write(theirs.join("key"), &planted).unwrap();
        std::fs::set_permissions(theirs.join("key"), std::fs::Permissions::from_mode(0o644))
            .unwrap();
        std::fs::set_permissions(&theirs, std::fs::Permissions::from_mode(0o555)).unwrap();

        let read = read_cached_vkey(&theirs, "key");

        std::fs::set_permissions(&theirs, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::remove_dir_all(&theirs).unwrap();
        assert_eq!(
            read, None,
            "a value in a directory this process cannot write"
        );
    }
}
