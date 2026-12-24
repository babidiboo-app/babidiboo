//! The torrent engine: one librqbit session plus the bookkeeping the app's protocol needs
//! (cumulative upload counts across pauses, seeding limits, completion events, file mapping).

use std::{
    collections::{BTreeMap, HashMap},
    net::SocketAddr,
    path::PathBuf,
    str::FromStr,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::Context;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, ListenerMode, ListenerOptions, ManagedTorrent, Session,
    SessionOptions, TorrentStatsState,
    api::TorrentIdOrHash,
    dht::{DhtPersistenceConfig, Id20},
    DhtSessionConfig,
};
use parking_lot::Mutex;
use tokio::{io::AsyncReadExt, sync::mpsc::UnboundedSender};

use crate::{
    protocol::{
        Added, AddedFile, AddArgs, ErrorBody, ErrorCode, Event, FilePath, FileStatus, SeedLimits, Source, TorrentState,
        TorrentStatus, classify_message,
    },
    storage::{TorrentFiles, torrent_path},
};

const DEFAULT_METADATA_TIMEOUT: Duration = Duration::from_secs(120);
/// Handles nobody touched for this long are closed, so a rename or delete never fights an open file.
const HANDLE_IDLE: Duration = Duration::from_secs(2);
const TICK: Duration = Duration::from_secs(1);

pub struct Config {
    /// Where the helper keeps what it must remember: cached .torrent files, DHT table.
    pub state_dir: PathBuf,
    /// Where to accept peers; `None` turns listening off.
    pub listen: Option<SocketAddr>,
    pub dht: bool,
    pub upnp: bool,
    pub local_discovery: bool,
}

impl Config {
    /// Isolated from the outside world: loopback only, no DHT, no port mapping. For tests.
    pub fn offline(state_dir: PathBuf) -> Self {
        Self {
            state_dir,
            listen: Some((std::net::Ipv4Addr::LOCALHOST, 0).into()),
            dht: false,
            upnp: false,
            local_discovery: false,
        }
    }
}

struct Entry {
    handle: Arc<ManagedTorrent>,
    files: Arc<TorrentFiles>,
    limits: Mutex<Option<SeedLimits>>,
    /// Uploaded in earlier runs of the live state; librqbit restarts its counter on every resume.
    uploaded_carry: AtomicU64,
    completed: AtomicBool,
}

pub struct Engine {
    session: Arc<Session>,
    state_dir: PathBuf,
    torrents: Mutex<HashMap<Id20, Arc<Entry>>>,
    events: UnboundedSender<Event>,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn parse_hash(infohash: &str) -> Result<Id20, ErrorBody> {
    Id20::from_str(infohash.trim()).map_err(|_| ErrorBody::new(ErrorCode::BadRequest, format!("{infohash:?} is not an infohash")))
}

fn internal(e: anyhow::Error) -> ErrorBody {
    let message = format!("{e:#}");
    ErrorBody::new(classify_message(&message), message)
}

impl Engine {
    pub async fn start(config: Config, events: UnboundedSender<Event>) -> anyhow::Result<Arc<Self>> {
        std::fs::create_dir_all(config.state_dir.join("torrents")).context("cannot create the helper state folder")?;
        // Many torrents at once means many open files.
        if let Err(e) = librqbit::try_increase_nofile_limit() {
            tracing::warn!("could not raise the open-file limit: {e:#}");
        }

        let session = match Self::open_session(&config, config.listen).await {
            Ok(session) => session,
            // The preferred port is taken (another copy, another client): any free one will do.
            Err(e) if config.listen.is_some_and(|a| a.port() != 0) => {
                tracing::warn!("cannot listen on the preferred port ({e:#}), picking another");
                let mut any = config.listen.expect("checked above");
                any.set_port(0);
                Self::open_session(&config, Some(any)).await?
            }
            Err(e) => return Err(e),
        };

        let engine = Arc::new(Self {
            session,
            state_dir: config.state_dir,
            torrents: Mutex::new(HashMap::new()),
            events,
        });
        // Weak: the ticker must not keep the engine (and its event sender) alive after shutdown.
        let ticker = Arc::downgrade(&engine);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(TICK);
            loop {
                interval.tick().await;
                let Some(engine) = ticker.upgrade() else { break };
                engine.tick().await;
            }
        });
        Ok(engine)
    }

    async fn open_session(config: &Config, listen: Option<SocketAddr>) -> anyhow::Result<Arc<Session>> {
        let dht = config.dht.then(|| DhtSessionConfig {
            persistence: Some(DhtPersistenceConfig {
                config_filename: Some(config.state_dir.join("dht.json")),
                ..Default::default()
            }),
            ..Default::default()
        });
        let options = SessionOptions {
            dht,
            listen: listen.map(|listen_addr| ListenerOptions {
                mode: ListenerMode::TcpAndUtp,
                listen_addr,
                enable_upnp_port_forwarding: config.upnp,
                ..Default::default()
            }),
            disable_local_service_discovery: !config.local_discovery,
            client_name_and_version: Some(format!("babidiboo-torrent/{}", env!("CARGO_PKG_VERSION"))),
            ..Default::default()
        };
        // Torrents carry their own folder, so the session default is never used.
        Session::new_with_opts(config.state_dir.join("unused-default-folder"), options).await
    }

    pub fn listen_port(&self) -> Option<u16> {
        self.session.listen_addr().map(|a| a.port())
    }

    pub async fn shutdown(&self) {
        self.session.stop().await;
    }

    fn entry(&self, infohash: &str) -> Result<Arc<Entry>, ErrorBody> {
        let hash = parse_hash(infohash)?;
        self.torrents
            .lock()
            .get(&hash)
            .cloned()
            .ok_or_else(|| ErrorBody::new(ErrorCode::NotFound, format!("no torrent {infohash} here")))
    }

    fn cached_torrent_path(&self, hash: &Id20) -> PathBuf {
        self.state_dir.join("torrents").join(format!("{}.torrent", hash.as_string()))
    }

    pub async fn add(&self, args: AddArgs) -> Result<Added, ErrorBody> {
        let folder = PathBuf::from(&args.folder);
        if !folder.is_absolute() {
            return Err(ErrorBody::new(ErrorCode::BadRequest, "folder must be an absolute path"));
        }
        let mut overrides = BTreeMap::new();
        for FilePath { index, path } in &args.path_overrides {
            let path = PathBuf::from(path);
            if !path.is_absolute() {
                return Err(ErrorBody::new(ErrorCode::BadRequest, format!("path override for file {index} is not absolute")));
            }
            overrides.insert(*index, path);
        }
        let peers = args
            .peers
            .iter()
            .map(|p| {
                // An address, never a name: nothing to look up.
                SocketAddr::from_str(p.trim())
                    .map_err(|_| ErrorBody::new(ErrorCode::BadRequest, format!("{p:?} is not an ip:port")))
            })
            .collect::<Result<Vec<_>, _>>()?;

        let is_magnet = matches!(args.source, Source::Magnet { .. });
        let source = match &args.source {
            Source::Magnet { uri } => AddTorrent::from_url(uri.clone()),
            Source::TorrentBase64 { data } => {
                let bytes = STANDARD
                    .decode(data.trim())
                    .map_err(|e| ErrorBody::new(ErrorCode::BadSource, format!("torrent data is not base64: {e}")))?;
                AddTorrent::from_bytes(bytes)
            }
            Source::Cached { infohash } => {
                let hash = parse_hash(infohash)?;
                let bytes = std::fs::read(self.cached_torrent_path(&hash))
                    .map_err(|e| ErrorBody::new(ErrorCode::BadSource, format!("no stored copy of torrent {infohash}: {e}")))?;
                AddTorrent::from_bytes(bytes)
            }
        };

        let files = TorrentFiles::new(folder.clone(), overrides);
        let options = AddTorrentOptions {
            paused: args.paused,
            only_files: args.files.clone(),
            // Resuming into data that is already there needs it (librqbit then hash-checks it).
            overwrite: true,
            output_folder: Some(args.folder.clone()),
            storage_factory: Some(files.factory()),
            initial_peers: (!peers.is_empty()).then_some(peers),
            ..Default::default()
        };

        let adding = self.session.add_torrent(source, Some(options));
        let response = if is_magnet {
            let wait = args.metadata_timeout_secs.map(Duration::from_secs).unwrap_or(DEFAULT_METADATA_TIMEOUT);
            match tokio::time::timeout(wait, adding).await {
                Ok(result) => result,
                Err(_) => {
                    return Err(ErrorBody::new(
                        ErrorCode::MetadataTimeout,
                        format!("no peer sent the torrent's details within {} s", wait.as_secs()),
                    ));
                }
            }
        } else {
            adding.await
        }
        .map_err(internal)?;

        let (handle, already_managed) = match response {
            AddTorrentResponse::Added(_, handle) => (handle, false),
            AddTorrentResponse::AlreadyManaged(_, handle) => (handle, true),
            AddTorrentResponse::ListOnly(_) => return Err(ErrorBody::new(ErrorCode::Internal, "unexpected list-only answer")),
        };
        let hash = handle.info_hash();
        let metadata = handle.metadata.load_full().ok_or_else(|| ErrorBody::new(ErrorCode::Internal, "torrent has no details"))?;

        self.store_torrent_copy(&hash, &metadata.torrent_bytes);

        let entry = if already_managed {
            let existing = self.torrents.lock().get(&hash).cloned();
            let entry = existing.ok_or_else(|| ErrorBody::new(ErrorCode::Internal, "torrent is managed but not tracked"))?;
            if let Some(only) = &args.files {
                let set = only.iter().copied().collect();
                self.session.update_only_files(&entry.handle, &set).await.map_err(internal)?;
            }
            // Relocations passed along with a re-add must not be lost.
            for FilePath { index, path } in &args.path_overrides {
                entry.files.relocate(*index, PathBuf::from(path)).map_err(internal)?;
            }
            if !args.paused && entry.handle.is_paused() {
                self.session.unpause(&entry.handle).await.map_err(internal)?;
            }
            entry
        } else {
            let entry = Arc::new(Entry {
                handle: handle.clone(),
                files,
                limits: Mutex::new(None),
                uploaded_carry: AtomicU64::new(0),
                completed: AtomicBool::new(false),
            });
            self.torrents.lock().insert(hash, entry.clone());
            entry
        };
        if args.limits.is_some() {
            *entry.limits.lock() = args.limits;
        }

        let selected = entry.handle.only_files();
        let files = metadata
            .file_infos
            .iter()
            .enumerate()
            .map(|(index, info)| AddedFile {
                index,
                relative_path: torrent_path(&info.relative_filename),
                size: info.len,
            })
            .collect::<Vec<_>>();
        let total_bytes = files
            .iter()
            .filter(|f| selected.as_ref().is_none_or(|s| s.contains(&f.index)))
            .map(|f| f.size)
            .sum();
        Ok(Added {
            infohash: hash.as_string(),
            name: entry.handle.name(),
            private: metadata.info.info().private,
            total_bytes,
            files,
            already_managed,
        })
    }

    /// Keep the .torrent so a later resume does not have to ask the swarm for it again.
    fn store_torrent_copy(&self, hash: &Id20, bytes: &[u8]) {
        let path = self.cached_torrent_path(hash);
        if path.exists() {
            return;
        }
        let tmp = path.with_extension("torrent.tmp");
        if let Err(e) = std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, &path)) {
            tracing::warn!("could not store torrent copy {path:?}: {e}");
        }
    }

    pub fn status(&self, infohash: &str) -> Result<TorrentStatus, ErrorBody> {
        let entry = self.entry(infohash)?;
        Ok(self.describe(&entry, true))
    }

    pub fn list(&self) -> Vec<TorrentStatus> {
        let entries: Vec<_> = self.torrents.lock().values().cloned().collect();
        entries.iter().map(|e| self.describe(e, true)).collect()
    }

    pub async fn pause(&self, infohash: &str) -> Result<(), ErrorBody> {
        let entry = self.entry(infohash)?;
        if entry.handle.is_paused() {
            return Ok(());
        }
        let uploaded = entry.handle.stats().uploaded_bytes;
        self.session.pause(&entry.handle).await.map_err(internal)?;
        entry.uploaded_carry.fetch_add(uploaded, Ordering::Relaxed);
        Ok(())
    }

    pub async fn resume(&self, infohash: &str) -> Result<(), ErrorBody> {
        let entry = self.entry(infohash)?;
        if !entry.handle.is_paused() {
            return Ok(());
        }
        self.session.unpause(&entry.handle).await.map_err(internal)
    }

    pub async fn remove(&self, infohash: &str, delete_files: bool) -> Result<(), ErrorBody> {
        let hash = parse_hash(infohash)?;
        if self.torrents.lock().remove(&hash).is_none() {
            return Err(ErrorBody::new(ErrorCode::NotFound, format!("no torrent {infohash} here")));
        }
        self.session.delete(TorrentIdOrHash::Hash(hash), delete_files).await.map_err(internal)
    }

    pub fn relocate(&self, infohash: &str, files: &[FilePath]) -> Result<(), ErrorBody> {
        let entry = self.entry(infohash)?;
        for file in files {
            entry.files.relocate(file.index, PathBuf::from(&file.path)).map_err(|e| ErrorBody::new(ErrorCode::BadRequest, format!("{e:#}")))?;
        }
        Ok(())
    }

    pub fn set_limits(&self, infohash: &str, limits: Option<SeedLimits>) -> Result<(), ErrorBody> {
        *self.entry(infohash)?.limits.lock() = limits;
        Ok(())
    }

    /// Copies the first `bytes` of file `file_index` (all of it when shorter) to `path` and returns
    /// how many were written. Reading goes through a librqbit stream: the pieces just ahead of a
    /// reader are requested from peers before any other, so the head arrives first while the rest
    /// of the selection continues behind it. Waits as long as it takes; the app cancels it.
    pub async fn read_head(&self, infohash: &str, file_index: usize, bytes: u64, path: &str) -> Result<u64, ErrorBody> {
        let path = PathBuf::from(path);
        if !path.is_absolute() {
            return Err(ErrorBody::new(ErrorCode::BadRequest, "path must be an absolute path"));
        }
        let entry = self.entry(infohash)?;
        let file_count = entry.handle.metadata.load().as_ref().map(|m| m.file_infos.len()).unwrap_or(0);
        if file_index >= file_count {
            return Err(ErrorBody::new(ErrorCode::BadRequest, format!("torrent {infohash} has no file {file_index}")));
        }
        let stream = entry.handle.clone().stream(file_index).await.map_err(internal)?;
        let mut head = Vec::with_capacity(bytes.min(stream.len()) as usize);
        stream.take(bytes).read_to_end(&mut head).await.map_err(|e| internal(e.into()))?;
        let written = head.len() as u64;
        tokio::task::spawn_blocking(move || std::fs::write(&path, head))
            .await
            .map_err(|e| ErrorBody::new(ErrorCode::Internal, e.to_string()))?
            .map_err(|e| internal(anyhow::Error::from(e).context("error creating the head copy")))?;
        Ok(written)
    }

    fn uploaded_total(entry: &Entry, live_uploaded: u64) -> u64 {
        entry.uploaded_carry.load(Ordering::Relaxed) + live_uploaded
    }

    fn describe(&self, entry: &Entry, with_files: bool) -> TorrentStatus {
        let stats = entry.handle.stats();
        let state = match stats.state {
            TorrentStatsState::Initializing { .. } => TorrentState::Checking,
            TorrentStatsState::Paused => TorrentState::Paused,
            TorrentStatsState::Live if stats.finished => TorrentState::Seeding,
            TorrentStatsState::Live => TorrentState::Downloading,
            TorrentStatsState::Error => TorrentState::Error,
        };
        let live = stats.live.as_ref();
        let peers = live.map(|l| l.snapshot.peer_stats.live as u32).unwrap_or(0);
        let error = stats.error.as_ref().map(|message| ErrorBody::new(classify_message(message), message.clone()));

        let metadata = entry.handle.metadata.load_full();
        let selection = entry.handle.only_files();
        let is_selected = |index: usize| selection.as_ref().is_none_or(|s| s.contains(&index));

        // librqbit counts whole pieces, which over-counts a selection that ends mid-piece; report
        // bytes of the files the app asked for instead. While checking there is no per-file data
        // yet, so the checked fraction of the whole torrent stands in.
        let (selected_bytes, done_bytes) = match &metadata {
            Some(m) if !stats.file_progress.is_empty() => {
                let selected: u64 = m.file_infos.iter().enumerate().filter(|(i, _)| is_selected(*i)).map(|(_, f)| f.len).sum();
                let done: u64 = m
                    .file_infos
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| is_selected(*i))
                    .map(|(i, f)| stats.file_progress.get(i).copied().unwrap_or(0).min(f.len))
                    .sum();
                (selected, done)
            }
            _ => (stats.total_bytes, stats.progress_bytes),
        };
        let progress = if stats.finished {
            1.0
        } else if selected_bytes == 0 {
            0.0
        } else {
            (done_bytes as f64 / selected_bytes as f64).clamp(0.0, 1.0)
        };

        let files = with_files.then(|| {
            let paths = entry.files.paths();
            metadata
                .as_ref()
                .map(|m| {
                    m.file_infos
                        .iter()
                        .enumerate()
                        .map(|(index, info)| FileStatus {
                            index,
                            path: paths.get(index).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                            size: info.len,
                            have_bytes: stats.file_progress.get(index).copied().unwrap_or(0).min(info.len),
                            selected: is_selected(index),
                        })
                        .collect()
                })
                .unwrap_or_default()
        });

        TorrentStatus {
            infohash: entry.handle.info_hash().as_string(),
            name: entry.handle.name(),
            state,
            progress,
            selected_bytes,
            done_bytes,
            uploaded_bytes: Self::uploaded_total(entry, stats.uploaded_bytes),
            piece_length: metadata.as_ref().map(|m| u64::from(m.info.info().piece_length)).unwrap_or(0),
            down_bytes_per_sec: live.map(|l| l.download_speed.as_bytes()).unwrap_or(0),
            up_bytes_per_sec: live.map(|l| l.upload_speed.as_bytes()).unwrap_or(0),
            peers,
            finished: stats.finished,
            error,
            files,
        }
    }

    async fn tick(&self) {
        let entries: Vec<_> = self.torrents.lock().values().cloned().collect();
        if entries.is_empty() {
            return;
        }
        let mut statuses = Vec::with_capacity(entries.len());
        for entry in entries {
            entry.files.release_idle(HANDLE_IDLE);
            let status = self.describe(&entry, false);

            if status.finished && status.state != TorrentState::Paused && !entry.completed.swap(true, Ordering::Relaxed) {
                let _ = self.events.send(Event::Completed { infohash: status.infohash.clone() });
            }
            let limits = *entry.limits.lock();
            if let Some(reason) = limits.filter(|_| status.finished).and_then(|l| l.reached(status.uploaded_bytes, now_epoch_ms())) {
                // Seeding is over: forget the torrent, keep the files (the app decides about them).
                if let Err(e) = self.remove(&status.infohash, false).await {
                    tracing::warn!("could not stop seeding {}: {}", status.infohash, e.message);
                    statuses.push(status);
                    continue;
                }
                let _ = self.events.send(Event::LimitReached { infohash: status.infohash.clone(), reason });
                continue;
            }
            statuses.push(status);
        }
        if !statuses.is_empty() {
            let _ = self.events.send(Event::Status { torrents: statuses });
        }
    }
}
