//! Our own librqbit storage: every torrent file lives at a path we control.
//!
//! The app renames and moves finished files (`Dune.Part.Two.2024.mkv` becomes
//! `Movies/Dune Part Two (2024)/...`). Peers keep asking for the original file, so each torrent
//! file index maps to a current path that the app can change at any time with `relocate`.
//!
//! The file layout mirrors librqbit's filesystem storage (positioned reads and writes, no
//! locks around data), the path mapping and idle-handle release are ours.

use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    path::{Component, Path, PathBuf},
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};

use anyhow::{Context, bail};
use librqbit::{
    ManagedTorrentShared, TorrentMetadata,
    storage::{BoxStorageFactory, StorageFactory, StorageFactoryExt, TorrentStorage},
};
use parking_lot::RwLock;

/// One torrent file: where it is now and the open handle, if any.
struct Slot {
    path: RwLock<PathBuf>,
    /// The path was given by the app (renamed or moved file): never create it from nothing.
    relocated: RwLock<bool>,
    len: u64,
    /// Padding files (BEP 47) have no bytes on disk.
    padding: bool,
    handle: RwLock<Option<Handle>>,
}

struct Handle {
    file: Arc<File>,
    last_used: Instant,
}

impl Slot {
    fn open(&self, create: bool) -> anyhow::Result<Arc<File>> {
        let path = self.path.read().clone();
        if create && let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).with_context(|| format!("error creating {parent:?}"))?;
        }
        let file = match OpenOptions::new().read(true).write(true).create(create).truncate(false).open(&path) {
            Ok(file) => file,
            // A finished file on a read-only location can still be served.
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied && path.is_file() => {
                OpenOptions::new().read(true).open(&path).with_context(|| format!("error opening {path:?}"))?
            }
            Err(e) => return Err(anyhow::Error::new(e).context(format!("error opening {path:?} in read/write mode"))),
        };
        mark_sparse(&file);
        Ok(Arc::new(file))
    }

    /// The open handle, opening it again if it was released.
    fn file(&self) -> anyhow::Result<Arc<File>> {
        if let Some(handle) = self.handle.write().as_mut() {
            handle.last_used = Instant::now();
            return Ok(handle.file.clone());
        }
        let file = self.open(false)?;
        *self.handle.write() = Some(Handle { file: file.clone(), last_used: Instant::now() });
        Ok(file)
    }
}

/// Everything the engine and the storage both need to know about one torrent's files.
pub struct TorrentFiles {
    /// Where a not-yet-relocated file goes: `base` (+ torrent name for multi-file torrents).
    base: PathBuf,
    overrides: BTreeMap<usize, PathBuf>,
    slots: OnceLock<Vec<Slot>>,
}

impl TorrentFiles {
    pub fn new(base: PathBuf, overrides: BTreeMap<usize, PathBuf>) -> Arc<Self> {
        Arc::new(Self { base, overrides, slots: OnceLock::new() })
    }

    fn slots(&self) -> anyhow::Result<&Vec<Slot>> {
        self.slots.get().context("torrent storage is not initialised yet")
    }

    /// Current absolute path of every file, by index.
    pub fn paths(&self) -> Vec<PathBuf> {
        self.slots.get().map(|slots| slots.iter().map(|s| s.path.read().clone()).collect()).unwrap_or_default()
    }

    /// Point a file at a new location. Open handles are dropped so the old path is released
    /// (a Windows rename or delete would otherwise fail on a file still held open).
    pub fn relocate(&self, index: usize, path: PathBuf) -> anyhow::Result<()> {
        let slot = self.slots()?.get(index).with_context(|| format!("no file {index} in this torrent"))?;
        if !path.is_absolute() {
            bail!("relocation target {path:?} is not an absolute path");
        }
        *slot.path.write() = path;
        *slot.relocated.write() = true;
        *slot.handle.write() = None;
        Ok(())
    }

    /// Close handles nobody used for `idle`. They reopen on the next request.
    pub fn release_idle(&self, idle: Duration) {
        let Some(slots) = self.slots.get() else { return };
        for slot in slots {
            let stale = slot.handle.read().as_ref().is_some_and(|h| h.last_used.elapsed() >= idle);
            if stale {
                *slot.handle.write() = None;
            }
        }
    }

    /// Every non-padding file exists at its current path (cheap "has it been moved away" check).
    pub fn missing(&self) -> Vec<usize> {
        let Some(slots) = self.slots.get() else { return Vec::new() };
        slots
            .iter()
            .enumerate()
            .filter(|(_, s)| !s.padding && !s.path.read().is_file())
            .map(|(i, _)| i)
            .collect()
    }

    pub fn factory(self: &Arc<Self>) -> BoxStorageFactory {
        MappedStorageFactory { files: self.clone() }.boxed()
    }
}

#[derive(Clone)]
struct MappedStorageFactory {
    files: Arc<TorrentFiles>,
}

/// Rejects anything that could write outside the torrent's folder (`..`, absolute, drive letters).
pub fn safe_relative(path: &Path) -> anyhow::Result<()> {
    if path.as_os_str().is_empty() || path.components().any(|c| !matches!(c, Component::Normal(_))) {
        bail!("path traversal in torrent file name {path:?}");
    }
    Ok(())
}

/// A torrent-relative path as the app reads it: always `/`-separated, whatever the system (on
/// Windows a `PathBuf` joins its components with `\`, which the app's torrent code never expects).
pub fn torrent_path(path: &Path) -> String {
    path.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

impl StorageFactory for MappedStorageFactory {
    type Storage = MappedStorage;

    fn create(&self, _shared: &ManagedTorrentShared, metadata: &TorrentMetadata) -> anyhow::Result<MappedStorage> {
        let files = &self.files;
        if files.slots.get().is_none() {
            let multi = metadata.file_infos.len() > 1;
            let root = match metadata.info.name() {
                Some(name) if multi => {
                    let root = PathBuf::from(name.as_ref());
                    safe_relative(&root)?;
                    files.base.join(root)
                }
                _ => files.base.clone(),
            };
            let slots = metadata
                .file_infos
                .iter()
                .enumerate()
                .map(|(index, info)| {
                    let (path, relocated) = match files.overrides.get(&index) {
                        Some(path) => (path.clone(), true),
                        None => {
                            safe_relative(&info.relative_filename)?;
                            (root.join(&info.relative_filename), false)
                        }
                    };
                    Ok(Slot {
                        path: RwLock::new(path),
                        relocated: RwLock::new(relocated),
                        len: info.len,
                        padding: info.attrs.padding,
                        handle: RwLock::new(None),
                    })
                })
                .collect::<anyhow::Result<Vec<_>>>()?;
            // A second `create` (the torrent restarting after a pause) finds it already set.
            let _ = files.slots.set(slots);
        }
        Ok(MappedStorage { files: files.clone() })
    }

    fn clone_box(&self) -> BoxStorageFactory {
        self.clone().boxed()
    }
}

pub struct MappedStorage {
    files: Arc<TorrentFiles>,
}

impl MappedStorage {
    fn slot(&self, file_id: usize) -> anyhow::Result<&Slot> {
        self.files.slots()?.get(file_id).context("no such file")
    }
}

impl TorrentStorage for MappedStorage {
    fn init(&mut self, _shared: &ManagedTorrentShared, _metadata: &TorrentMetadata) -> anyhow::Result<()> {
        for slot in self.files.slots()? {
            if slot.padding {
                continue;
            }
            // A file the app moved must still be there; recreating it empty would hide the loss.
            let create = !*slot.relocated.read();
            let file = slot.open(create)?;
            *slot.handle.write() = Some(Handle { file, last_used: Instant::now() });
        }
        Ok(())
    }

    fn pread_exact(&self, file_id: usize, offset: u64, buf: &mut [u8]) -> anyhow::Result<()> {
        let slot = self.slot(file_id)?;
        if slot.padding {
            buf.fill(0);
            return Ok(());
        }
        let file = slot.file()?;
        read_exact_at(&file, offset, buf)
    }

    fn pwrite_all(&self, file_id: usize, offset: u64, buf: &[u8]) -> anyhow::Result<()> {
        let slot = self.slot(file_id)?;
        if slot.padding {
            return Ok(());
        }
        let file = slot.file()?;
        write_all_at(&file, offset, buf)
    }

    fn remove_file(&self, file_id: usize, _filename: &Path) -> anyhow::Result<()> {
        let slot = self.slot(file_id)?;
        *slot.handle.write() = None;
        if slot.padding {
            return Ok(());
        }
        let path = slot.path.read().clone();
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(anyhow::Error::new(e).context(format!("error removing {path:?}"))),
            _ => Ok(()),
        }
    }

    fn remove_directory_if_empty(&self, path: &Path) -> anyhow::Result<()> {
        let full = if path.is_absolute() { path.to_path_buf() } else { self.files.base.join(path) };
        if full.is_dir() && std::fs::read_dir(&full)?.next().is_none() {
            std::fs::remove_dir(&full).with_context(|| format!("error removing {full:?}"))?;
        }
        Ok(())
    }

    fn ensure_file_length(&self, file_id: usize, length: u64) -> anyhow::Result<()> {
        let slot = self.slot(file_id)?;
        if slot.padding {
            return Ok(());
        }
        let file = slot.file()?;
        if file.metadata()?.len() != length {
            file.set_len(length)?;
        }
        debug_assert_eq!(slot.len, length);
        Ok(())
    }

    fn take(&self) -> anyhow::Result<Box<dyn TorrentStorage>> {
        // Handles are cheap to reopen and the data lives in the file, so the new storage simply
        // shares the same mapping.
        Ok(Box::new(MappedStorage { files: self.files.clone() }))
    }
}

#[cfg(unix)]
fn read_exact_at(file: &File, offset: u64, buf: &mut [u8]) -> anyhow::Result<()> {
    use std::os::unix::fs::FileExt;
    Ok(file.read_exact_at(buf, offset)?)
}

#[cfg(unix)]
fn write_all_at(file: &File, offset: u64, buf: &[u8]) -> anyhow::Result<()> {
    use std::os::unix::fs::FileExt;
    Ok(file.write_all_at(buf, offset)?)
}

#[cfg(windows)]
fn read_exact_at(file: &File, mut offset: u64, mut buf: &mut [u8]) -> anyhow::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        let read = file.seek_read(buf, offset)?;
        if read == 0 {
            bail!("unexpected end of file");
        }
        buf = &mut buf[read..];
        offset += read as u64;
    }
    Ok(())
}

#[cfg(windows)]
fn write_all_at(file: &File, mut offset: u64, mut buf: &[u8]) -> anyhow::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        let written = file.seek_write(buf, offset)?;
        if written == 0 {
            bail!("wrote zero bytes");
        }
        buf = &buf[written..];
        offset += written as u64;
    }
    Ok(())
}

/// NTFS zero-fills the gap when a write lands past the end of a file unless the file is sparse;
/// pieces arrive out of order, so every file is marked sparse (same call librqbit makes).
#[cfg(windows)]
fn mark_sparse(file: &File) {
    use std::os::windows::io::AsRawHandle;
    use windows::{
        Win32::{Foundation::HANDLE, System::IO::DeviceIoControl, System::Ioctl::FSCTL_SET_SPARSE},
    };
    let handle = HANDLE(file.as_raw_handle());
    // Best effort: a filesystem without sparse support (FAT) just stays dense.
    let _ = unsafe { DeviceIoControl(handle, FSCTL_SET_SPARSE, None, 0, None, 0, None, None) };
}

#[cfg(not(windows))]
fn mark_sparse(_file: &File) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn slots_for(files: &Arc<TorrentFiles>, specs: &[(&str, u64, bool)]) {
        let slots = specs
            .iter()
            .enumerate()
            .map(|(index, (name, len, padding))| {
                let (path, relocated) = match files.overrides.get(&index) {
                    Some(p) => (p.clone(), true),
                    None => (files.base.join(name), false),
                };
                Slot {
                    path: RwLock::new(path),
                    relocated: RwLock::new(relocated),
                    len: *len,
                    padding: *padding,
                    handle: RwLock::new(None),
                }
            })
            .collect();
        files.slots.set(slots).ok().expect("slots set once");
    }

    fn storage(files: &Arc<TorrentFiles>) -> MappedStorage {
        MappedStorage { files: files.clone() }
    }

    /// `init` needs librqbit's shared/metadata objects, so tests open the slots the same way init does.
    fn open_all(files: &Arc<TorrentFiles>) -> anyhow::Result<()> {
        for slot in files.slots()? {
            if slot.padding {
                continue;
            }
            let file = slot.open(!*slot.relocated.read())?;
            *slot.handle.write() = Some(Handle { file, last_used: Instant::now() });
        }
        Ok(())
    }

    #[test]
    fn writes_then_reads_back_at_offsets() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().join("t"), BTreeMap::new());
        slots_for(&files, &[("a.bin", 10, false)]);
        open_all(&files).unwrap();
        let storage = storage(&files);
        storage.ensure_file_length(0, 10).unwrap();
        storage.pwrite_all(0, 4, b"abc").unwrap();
        let mut buf = [9u8; 10];
        storage.pread_exact(0, 0, &mut buf).unwrap();
        assert_eq!(&buf, &[0, 0, 0, 0, b'a', b'b', b'c', 0, 0, 0]);
        assert_eq!(std::fs::metadata(dir.path().join("t/a.bin")).unwrap().len(), 10);
    }

    #[test]
    fn reading_past_the_end_is_an_error_not_zeros() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().to_path_buf(), BTreeMap::new());
        slots_for(&files, &[("a.bin", 4, false)]);
        open_all(&files).unwrap();
        let storage = storage(&files);
        storage.ensure_file_length(0, 4).unwrap();
        let mut buf = [0u8; 8];
        assert!(storage.pread_exact(0, 0, &mut buf).is_err());
        assert!(storage.pread_exact(7, 0, &mut buf).is_err(), "unknown file index");
    }

    #[test]
    fn padding_files_read_as_zeros_and_swallow_writes() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().to_path_buf(), BTreeMap::new());
        slots_for(&files, &[(".pad", 5, true)]);
        open_all(&files).unwrap();
        let storage = storage(&files);
        storage.pwrite_all(0, 0, b"xxxxx").unwrap();
        let mut buf = [7u8; 5];
        storage.pread_exact(0, 0, &mut buf).unwrap();
        assert_eq!(buf, [0; 5]);
        assert!(!dir.path().join(".pad").exists());
    }

    #[test]
    fn relocate_serves_the_file_from_its_new_path() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().join("staging"), BTreeMap::new());
        slots_for(&files, &[("orig.mkv", 6, false)]);
        open_all(&files).unwrap();
        let storage = storage(&files);
        storage.pwrite_all(0, 0, b"movie!").unwrap();

        let dest = dir.path().join("Movies/Dune (2024)/Dune (2024) 1080p.mkv");
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        std::fs::rename(dir.path().join("staging/orig.mkv"), &dest).unwrap();
        files.relocate(0, dest.clone()).unwrap();

        let mut buf = [0u8; 6];
        storage.pread_exact(0, 0, &mut buf).unwrap();
        assert_eq!(&buf, b"movie!");
        assert_eq!(files.paths(), vec![dest]);
        assert!(files.missing().is_empty());
    }

    #[test]
    fn reads_fail_once_the_relocated_file_is_gone_and_missing_reports_it() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().to_path_buf(), BTreeMap::new());
        slots_for(&files, &[("a", 3, false), ("b", 3, false)]);
        open_all(&files).unwrap();
        let storage = storage(&files);
        storage.pwrite_all(0, 0, b"abc").unwrap();
        storage.pwrite_all(1, 0, b"def").unwrap();

        let gone = dir.path().join("elsewhere.bin");
        files.relocate(0, gone).unwrap();

        let mut buf = [0u8; 3];
        assert!(storage.pread_exact(0, 0, &mut buf).is_err(), "must not recreate an empty file");
        storage.pread_exact(1, 0, &mut buf).unwrap();
        assert_eq!(files.missing(), vec![0]);
    }

    #[test]
    fn relocate_rejects_relative_targets_and_unknown_files() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().to_path_buf(), BTreeMap::new());
        slots_for(&files, &[("a", 1, false)]);
        assert!(files.relocate(0, PathBuf::from("relative/x")).is_err());
        assert!(files.relocate(3, dir.path().join("x")).is_err());
        // Before storage exists nothing can be relocated either.
        let fresh = TorrentFiles::new(dir.path().to_path_buf(), BTreeMap::new());
        assert!(fresh.relocate(0, dir.path().join("x")).is_err());
    }

    #[test]
    fn overrides_open_existing_files_without_creating_missing_ones() {
        let dir = tempfile::tempdir().unwrap();
        let present = dir.path().join("kept.mkv");
        std::fs::write(&present, b"hello").unwrap();
        let overrides = BTreeMap::from([(0, present.clone()), (1, dir.path().join("lost.mkv"))]);
        let files = TorrentFiles::new(dir.path().join("staging"), overrides);
        slots_for(&files, &[("x", 5, false), ("y", 5, false)]);
        assert!(open_all(&files).is_err(), "a moved-away file must fail the open");
        assert!(!dir.path().join("lost.mkv").exists());
        assert_eq!(std::fs::read(&present).unwrap(), b"hello", "existing data is untouched");
    }

    #[test]
    fn idle_handles_are_released_and_reopen_on_demand() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().to_path_buf(), BTreeMap::new());
        slots_for(&files, &[("a", 3, false)]);
        open_all(&files).unwrap();
        let storage = storage(&files);
        storage.pwrite_all(0, 0, b"abc").unwrap();

        files.release_idle(Duration::from_secs(3600));
        assert!(files.slots().unwrap()[0].handle.read().is_some(), "recent handles stay");
        files.release_idle(Duration::ZERO);
        assert!(files.slots().unwrap()[0].handle.read().is_none());

        // Released means the file can be renamed freely; reads reopen it.
        let mut buf = [0u8; 3];
        storage.pread_exact(0, 0, &mut buf).unwrap();
        assert_eq!(&buf, b"abc");
    }

    #[test]
    fn remove_file_deletes_the_current_path_and_tolerates_a_missing_one() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().to_path_buf(), BTreeMap::new());
        slots_for(&files, &[("a", 1, false)]);
        open_all(&files).unwrap();
        let storage = storage(&files);
        storage.remove_file(0, Path::new("a")).unwrap();
        assert!(!dir.path().join("a").exists());
        storage.remove_file(0, Path::new("a")).unwrap();
    }

    #[test]
    fn remove_directory_only_when_empty() {
        let dir = tempfile::tempdir().unwrap();
        let files = TorrentFiles::new(dir.path().to_path_buf(), BTreeMap::new());
        slots_for(&files, &[("a", 1, false)]);
        let storage = storage(&files);
        std::fs::create_dir_all(dir.path().join("full")).unwrap();
        std::fs::write(dir.path().join("full/x"), b"1").unwrap();
        std::fs::create_dir_all(dir.path().join("empty")).unwrap();
        storage.remove_directory_if_empty(Path::new("full")).unwrap();
        storage.remove_directory_if_empty(Path::new("empty")).unwrap();
        assert!(dir.path().join("full").exists());
        assert!(!dir.path().join("empty").exists());
    }

    #[test]
    fn traversal_in_torrent_paths_is_rejected() {
        assert!(safe_relative(Path::new("movie/a.mkv")).is_ok());
        assert!(safe_relative(Path::new("../evil")).is_err());
        assert!(safe_relative(Path::new("/etc/passwd")).is_err());
        assert!(safe_relative(Path::new("a/../../b")).is_err());
        assert!(safe_relative(Path::new("")).is_err());
    }

    #[test]
    fn torrent_paths_use_forward_slashes() {
        let nested: PathBuf = ["Show", "Season 01", "a.mkv"].iter().collect();
        assert_eq!(torrent_path(&nested), "Show/Season 01/a.mkv");
        assert_eq!(torrent_path(Path::new("a.mkv")), "a.mkv");
    }
}
