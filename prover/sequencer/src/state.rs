/// Local state mirror — tracks the guest state by replaying batches.
///
/// The sequencer maintains a local copy of the guest state so it can:
/// 1. Build each batch's witness for the prover (the guest receives only the
///    entries the batch touches, proved against the previous root)
/// 2. Perform state-dependent pre-checks
/// 3. Detect divergence from on-chain state root
///
/// The verifier holds a root; this state is the root's preimage, and a bond
/// committed on the batch path is refunded only by a batch built on it. So
/// the state is kept on disk ([`StateStore`]): every state a batch of this
/// relay can make the verifier's is written before that batch is sent and
/// held for as long as the batch can land, and the relay builds only on a
/// held state whose root is the verifier's ([`held_state_for`]).
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};
use tracing::warn;

use alloy_primitives::B256;
use figaro_kernel::state::KernelState;
use figaro_kernel::types::KernelStateSnapshot;
use serde::{Deserialize, Serialize};

/// Thread-safe wrapper around the local guest state.
#[derive(Clone)]
pub struct StateMirror {
    inner: Arc<RwLock<StateMirrorInner>>,
}

struct StateMirrorInner {
    state: KernelState,
    state_root: B256,
}

impl StateMirror {
    /// Create a new state mirror from a genesis (empty) state.
    pub fn genesis() -> Self {
        Self::of(KernelState::default())
    }

    /// Create from an existing snapshot (e.g., loaded from disk or synced from chain).
    pub fn from_snapshot(snapshot: KernelStateSnapshot) -> Self {
        Self::of(KernelState::from_snapshot(&snapshot))
    }

    /// A mirror holding `state`, under its root.
    fn of(state: KernelState) -> Self {
        let state_root = state.compute_root();
        Self {
            inner: Arc::new(RwLock::new(StateMirrorInner { state, state_root })),
        }
    }

    /// Get the current state root.
    pub async fn state_root(&self) -> B256 {
        self.inner.read().await.state_root
    }

    /// Export the current state as a snapshot (for BatchInput.prev_state).
    pub async fn snapshot(&self) -> KernelStateSnapshot {
        self.inner.read().await.state.to_snapshot()
    }

    /// The root buyer of a process the state holds.
    pub async fn root_buyer(&self, process_id: &B256) -> Option<alloy_primitives::Address> {
        self.inner
            .read()
            .await
            .state
            .process(process_id)
            .ok()
            .flatten()
            .map(|p| p.root_buyer)
    }

    /// Whether the state holds the order committed and not yet resolved.
    pub async fn order_active(&self, order_hash: &B256) -> bool {
        self.inner
            .read()
            .await
            .state
            .order_status_of(order_hash)
            .ok()
            == Some(1)
    }

    /// Advance the local state by applying a batch.
    /// Updates both the state and the cached state root.
    pub async fn advance(&self, new_state: KernelState) {
        let new_root = new_state.compute_root();
        let mut inner = self.inner.write().await;
        inner.state = new_state;
        inner.state_root = new_root;
    }
}

// ── The state on disk ─────────────────────────────────────────────

/// The state one batch produces, held from before the batch is sent for as
/// long as the batch can land.
///
/// A batch can land without this relay: `settleBatch` is permissionless and
/// a sent transaction's proof is public, so a batch the chain refused once
/// (a bond that did not fund) can be sent again by anyone while the
/// verifier's root is the batch's previous root. Its state is therefore
/// never dropped because a transaction failed — only because the verifier's
/// root has moved off that previous root ([`StateStore::keep`]).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NextState {
    /// The root the verifier holds once the batch lands.
    pub root: B256,
    pub state: KernelStateSnapshot,
    /// The root the batch was built on: the verifier's root it can land on.
    pub prev_root: B256,
}

/// The relay's state on disk: the kept state at `path`, and beside it a
/// journal (`<path>.next.jsonl`) of the states of batches that can still
/// land. With no path both live in memory and a restart loses them.
#[derive(Clone)]
pub struct StateStore {
    inner: Arc<Mutex<StateStoreInner>>,
}

struct StateStoreInner {
    path: Option<PathBuf>,
    next: Vec<NextState>,
}

/// `path` with `suffix` appended to its last component.
fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.to_path_buf().into_os_string();
    name.push(suffix);
    name.into()
}

fn next_journal(path: &Path) -> PathBuf {
    with_suffix(path, ".next.jsonl")
}

/// Write `bytes` to `path` whole or not at all: a new sibling file only this
/// user can read or write, synced, renamed over it, and the directory synced
/// so the rename survives a power loss. `create_new` refuses to open through
/// anything already at the sibling's path, a link included, and a rename
/// replaces a link at `path`, never the file it points at.
pub(crate) fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = with_suffix(path, &format!(".{}.tmp", crate::prover::unique_suffix()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if let Err(e) = written.and_then(|()| std::fs::rename(&tmp, path)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    std::fs::File::open(folder_of(path))?.sync_all()
}

/// The folder `path` is in: the current one for a bare file name.
fn folder_of(path: &Path) -> &Path {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    }
}

/// Whether `name` is one [`write_whole`] gives the sibling file of a write to
/// `path`: `<path's name>.<digits>.<digits>.tmp`
/// ([`unique_suffix`](crate::prover::unique_suffix)).
fn is_unfinished_write(path: &Path, name: &std::ffi::OsStr) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (Some(own), Some(name)) = (path.file_name().and_then(|n| n.to_str()), name.to_str()) else {
        return false;
    };
    name.strip_prefix(own)
        .and_then(|rest| rest.strip_prefix('.'))
        .and_then(|rest| rest.strip_suffix(".tmp"))
        .and_then(|unique| unique.split_once('.'))
        .is_some_and(|(process, nanos)| digits(process) && digits(nanos))
}

/// Remove what a run that ended inside [`write_whole`] left beside `path`.
/// No read takes such a file, so one that cannot be removed is logged and
/// costs disk alone. A folder or a link under such a name is not one
/// `write_whole` made, and stays.
fn remove_unfinished_writes(path: &Path) {
    let Ok(entries) = std::fs::read_dir(folder_of(path)) else {
        return;
    };
    for entry in entries.flatten() {
        if !is_unfinished_write(path, &entry.file_name())
            || !entry.file_type().is_ok_and(|t| t.is_file())
        {
            continue;
        }
        if let Err(e) = std::fs::remove_file(entry.path()) {
            warn!(%e, file = %entry.path().display(), "could not remove an unfinished state file");
        }
    }
}

/// [`write_whole`], off the async runtime's own threads.
async fn store_whole(path: PathBuf, bytes: Vec<u8>) -> std::io::Result<()> {
    tokio::task::spawn_blocking(move || write_whole(&path, &bytes))
        .await
        .map_err(std::io::Error::other)?
}

/// What `read` returns of the store's `what` at `path`: `None` for a file
/// that is not there yet, an error for one that is there and cannot be read.
async fn read_if_there<T>(
    read: impl std::future::Future<Output = std::io::Result<T>>,
    what: &str,
    path: &Path,
) -> Result<Option<T>, String> {
    match read.await {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("the {what} {} cannot be read: {e}", path.display())),
    }
}

impl StateStore {
    /// Open the store and read what it holds: the kept state, if any, is
    /// returned for the mirror to start from; the journal's states stay in
    /// the store. A file that is there and cannot be read whole is an
    /// error, never a silent start from less than this host holds: both
    /// files are written whole, so a record that does not parse is damage.
    ///
    /// Once both are read, the files of writes an earlier run did not finish
    /// are removed ([`remove_unfinished_writes`]).
    pub async fn open(
        path: Option<PathBuf>,
    ) -> Result<(Self, Option<KernelStateSnapshot>), String> {
        let mut kept = None;
        let mut next = Vec::new();
        if let Some(path) = &path {
            if let Some(bytes) = read_if_there(tokio::fs::read(path), "state file", path).await? {
                kept = Some(serde_json::from_slice(&bytes).map_err(|e| {
                    format!("the state file {} does not parse: {e}", path.display())
                })?);
            }
            let journal = next_journal(path);
            let held = tokio::fs::read_to_string(&journal);
            if let Some(contents) = read_if_there(held, "next-state journal", &journal).await? {
                for line in contents.lines().filter(|l| !l.trim().is_empty()) {
                    next.push(serde_json::from_str::<NextState>(line).map_err(|e| {
                        format!(
                            "the next-state journal {} does not parse: {e}",
                            journal.display()
                        )
                    })?);
                }
            }
            remove_unfinished_writes(path);
            remove_unfinished_writes(&journal);
        }
        let store = Self {
            inner: Arc::new(Mutex::new(StateStoreInner { path, next })),
        };
        Ok((store, kept))
    }

    /// Hold the state a batch produces. Called BEFORE the batch is sent; an
    /// error here means the batch must not be sent.
    ///
    /// A root already held stays as it is: the root binds the state.
    pub async fn hold_next(&self, entry: NextState) -> std::io::Result<()> {
        let mut inner = self.inner.lock().await;
        if inner.next.iter().any(|n| n.root == entry.root) {
            return Ok(());
        }
        inner.next.push(entry);
        if let Err(e) = inner.write_journal().await {
            inner.next.pop();
            return Err(e);
        }
        Ok(())
    }

    /// The held next state with this root, if any.
    pub async fn next_for(&self, root: B256) -> Option<NextState> {
        let inner = self.inner.lock().await;
        inner.next.iter().find(|n| n.root == root).cloned()
    }

    /// Roots of the held next states.
    pub async fn next_roots(&self) -> Vec<B256> {
        self.inner
            .lock()
            .await
            .next
            .iter()
            .map(|n| n.root)
            .collect()
    }

    /// Make `state`, whose root is `root` and is the verifier's, the kept
    /// state. An error means the kept file is not written and every held
    /// state stays held.
    ///
    /// Once it is written the journal keeps exactly the states that can
    /// still land: those of batches built on `root`. A batch built on any
    /// other root can no longer be accepted by the verifier.
    pub async fn keep(&self, root: B256, state: &KernelStateSnapshot) -> std::io::Result<()> {
        let mut inner = self.inner.lock().await;
        if let Some(path) = inner.path.clone() {
            let bytes = serde_json::to_vec(state).map_err(std::io::Error::other)?;
            store_whole(path, bytes).await?;
        }
        inner.next.retain(|n| n.prev_root == root && n.root != root);
        if let Err(e) = inner.write_journal().await {
            // The kept file is the state; a journal that still lists states
            // which can no longer land costs disk, not correctness.
            warn!(%e, "could not rewrite the next-state journal");
        }
        Ok(())
    }
}

impl StateStoreInner {
    async fn write_journal(&self) -> std::io::Result<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let mut bytes = Vec::new();
        for entry in &self.next {
            serde_json::to_writer(&mut bytes, entry).map_err(std::io::Error::other)?;
            bytes.push(b'\n');
        }
        store_whole(next_journal(path), bytes).await
    }
}

/// Which held state has the verifier's root.
#[derive(Clone, Debug)]
pub enum Held {
    /// The mirror's own state.
    Current,
    /// The state of a batch this relay built: the batch landed.
    Next(Box<NextState>),
}

/// Find the held state whose root is `root`, the verifier's. `None` means
/// this relay does not hold the state behind the verifier's root and must
/// not build on what it has.
pub async fn held_state_for(mirror: &StateMirror, store: &StateStore, root: B256) -> Option<Held> {
    if mirror.state_root().await == root {
        return Some(Held::Current);
    }
    store
        .next_for(root)
        .await
        .map(|next| Held::Next(Box::new(next)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_path;

    #[tokio::test]
    async fn the_mirror_holds_an_order_active_only_while_it_is_committed() {
        let order = B256::repeat_byte(7);
        let mirror = StateMirror::genesis();
        assert!(
            !mirror.order_active(&order).await,
            "an order the state never saw"
        );

        let mut state = KernelState::default();
        state.set_order_status(order, 1).unwrap();
        mirror.advance(state.clone()).await;
        assert!(
            mirror.order_active(&order).await,
            "an order an earlier batch committed is active, though no queue holds it"
        );

        state.set_order_status(order, 2).unwrap();
        mirror.advance(state).await;
        assert!(!mirror.order_active(&order).await, "a resolved order");
    }

    #[test]
    fn a_state_file_under_a_bare_name_is_written_whole() {
        let name = temp_path("state-test-bare")
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let path = PathBuf::from(&name);
        assert!(path.parent().is_some_and(|p| p.as_os_str().is_empty()));
        let result = write_whole(&path, b"{}");
        let read = std::fs::read(&path);
        let _ = std::fs::remove_file(&path);
        result.expect("a bare file name syncs the current directory");
        assert_eq!(read.unwrap(), b"{}");
    }

    /// A link where an earlier write put its sibling file is never written
    /// through, and the state file is this user's alone.
    #[cfg(unix)]
    #[test]
    fn a_link_beside_the_state_file_is_not_written_through() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_path("state-test-link");
        std::fs::create_dir_all(&dir).unwrap();
        let (path, target) = (dir.join("state.json"), dir.join("target"));
        std::fs::write(&target, b"kept").unwrap();
        std::os::unix::fs::symlink(&target, dir.join("state.json.tmp")).unwrap();
        let result = write_whole(&path, b"{}");
        let (state, kept) = (std::fs::read(&path), std::fs::read(&target));
        let mode = std::fs::metadata(&path).map(|m| m.permissions().mode() & 0o777);
        let _ = std::fs::remove_dir_all(&dir);
        result.expect("the write does not use the link");
        assert_eq!(state.unwrap(), b"{}");
        assert_eq!(kept.unwrap(), b"kept", "the write followed the link");
        assert_eq!(mode.unwrap(), 0o600);
    }

    /// The rename is durable once the state file's own directory is synced: a
    /// directory that cannot be opened for it fails the write.
    #[cfg(unix)]
    #[test]
    fn a_state_file_whose_directory_cannot_be_synced_is_an_error() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_path("state-test-unsynced");
        std::fs::create_dir_all(&dir).unwrap();
        // Files can be made and renamed in it; it cannot be opened to read.
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o300)).unwrap();
        let result = write_whole(&dir.join("state.json"), b"{}");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            result.unwrap_err().kind(),
            std::io::ErrorKind::PermissionDenied
        );
    }

    #[tokio::test]
    async fn a_state_file_that_is_there_and_cannot_be_read_is_refused() {
        let dir = temp_path("state-test-unreadable-state");
        std::fs::create_dir_all(&dir).unwrap();
        // A directory where the state file stands: present, and no read of it succeeds.
        let path = dir.join("state.json");
        std::fs::create_dir(&path).unwrap();
        let opened = StateStore::open(Some(path.clone())).await;
        let _ = std::fs::remove_dir_all(&dir);
        let err = opened
            .err()
            .expect("a state file that cannot be read is an error");
        assert!(err.contains("cannot be read"), "{err}");
    }

    #[tokio::test]
    async fn a_journal_that_is_there_and_cannot_be_read_is_refused() {
        let dir = temp_path("state-test-unreadable-journal");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        std::fs::create_dir(next_journal(&path)).unwrap();
        let opened = StateStore::open(Some(path.clone())).await;
        let _ = std::fs::remove_dir_all(&dir);
        let err = opened
            .err()
            .expect("a journal that cannot be read is an error");
        assert!(
            err.contains("next-state journal") && err.contains("cannot be read"),
            "{err}"
        );
    }

    #[tokio::test]
    async fn opening_removes_the_files_of_unfinished_writes_and_no_other() {
        let dir = temp_path("state-test-unfinished");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        let unique = crate::prover::unique_suffix();
        let unfinished = [
            format!("state.json.{unique}.tmp"),
            format!("state.json.next.jsonl.{unique}.tmp"),
        ];
        let others = [
            format!("other.json.{unique}.tmp"),
            format!("state.json.{unique}"),
            format!("state.json.{unique}.tmp.bak"),
            "state.json.tmp".to_string(),
            "state.json.12.tmp".to_string(),
            "state.json.12.3a.tmp".to_string(),
            "state.json..3.tmp".to_string(),
        ];
        for name in unfinished.iter().chain(&others) {
            std::fs::write(dir.join(name), b"{").unwrap();
        }
        // A folder under such a name was never made by a write.
        let folder = dir.join("state.json.1.2.tmp");
        std::fs::create_dir(&folder).unwrap();
        let opened = StateStore::open(Some(path)).await;
        let there = |name: &String| dir.join(name).exists();
        let (left, kept) = (unfinished.iter().any(there), others.iter().all(there));
        let folder_kept = folder.is_dir();
        let _ = std::fs::remove_dir_all(&dir);
        opened
            .map(|_| ())
            .expect("unfinished writes do not stop the start");
        assert!(!left, "an unfinished write stays");
        assert!(kept, "a file no write of this store made is removed");
        assert!(folder_kept);
    }

    #[tokio::test]
    async fn a_store_with_no_files_yet_opens_empty() {
        let dir = temp_path("state-test-absent");
        std::fs::create_dir_all(&dir).unwrap();
        let opened = StateStore::open(Some(dir.join("state.json"))).await;
        let _ = std::fs::remove_dir_all(&dir);
        let (_, kept) = opened.expect("absent files are a fresh start");
        assert!(kept.is_none());
    }
}
