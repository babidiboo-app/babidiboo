//! Two or three helpers talking to each other over loopback, driven through the real protocol.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use babidiboo_torrent::{engine::Config, server};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use librqbit::{CreateTorrentOptions, create_torrent, spawn_utils::BlockingSpawner};
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, WriteHalf, duplex, split},
    sync::oneshot,
};

struct Helper {
    writer: WriteHalf<DuplexStream>,
    next_id: u64,
    waiting: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    events: Arc<Mutex<Vec<Value>>>,
    port: u16,
    done: tokio::task::JoinHandle<()>,
}

impl Helper {
    async fn start(state_dir: &Path) -> Helper {
        let (client, server_side) = duplex(1 << 20);
        let (server_read, server_write) = split(server_side);
        let config = Config::offline(state_dir.to_path_buf());
        let done = tokio::spawn(async move {
            server::serve(config, server_read, server_write).await.expect("helper crashed");
        });
        let (read, writer) = split(client);
        let waiting: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>> = Arc::default();
        let events: Arc<Mutex<Vec<Value>>> = Arc::default();
        let (w, e) = (waiting.clone(), events.clone());
        tokio::spawn(async move {
            let mut lines = BufReader::new(read).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let value: Value = serde_json::from_str(&line).expect("helper wrote invalid JSON");
                match value.get("id").and_then(Value::as_u64) {
                    Some(id) => {
                        if let Some(tx) = w.lock().remove(&id) {
                            let _ = tx.send(value);
                        }
                    }
                    None => e.lock().push(value),
                }
            }
        });
        let mut helper = Helper { writer, next_id: 0, waiting, events, port: 0, done };
        let hello = helper.call(json!({"cmd": "hello"})).await;
        assert_eq!(hello["result"]["protocol"], 3);
        helper.port = hello["result"]["listenPort"].as_u64().expect("listening") as u16;
        helper
    }

    /// Sends a request, returns the id and the future answer.
    async fn send(&mut self, mut request: Value) -> (u64, oneshot::Receiver<Value>) {
        self.next_id += 1;
        let id = self.next_id;
        request["id"] = json!(id);
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().insert(id, tx);
        self.writer.write_all(format!("{request}\n").as_bytes()).await.unwrap();
        (id, rx)
    }

    async fn call(&mut self, request: Value) -> Value {
        let (_, rx) = self.send(request).await;
        tokio::time::timeout(Duration::from_secs(60), rx).await.expect("helper did not answer").unwrap()
    }

    async fn ok(&mut self, request: Value) -> Value {
        let answer = self.call(request).await;
        assert_eq!(answer["ok"], true, "{answer}");
        answer["result"].clone()
    }

    fn events_named(&self, name: &str) -> Vec<Value> {
        self.events.lock().iter().filter(|e| e["event"] == name).cloned().collect()
    }

    async fn wait_event(&self, name: &str, infohash: &str) -> Value {
        for _ in 0..600 {
            if let Some(event) = self.events_named(name).into_iter().find(|e| e["infohash"] == infohash) {
                return event;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("no {name} event for {infohash}");
    }

    /// Polls `status` until the torrent is no longer being checked against the disk.
    async fn wait_checked(&mut self, infohash: &str) -> Value {
        for _ in 0..200 {
            let status = self.ok(json!({"cmd": "status", "infohash": infohash})).await;
            if status["state"] != "checking" {
                return status;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("torrent {infohash} never finished checking");
    }

    async fn wait_finished(&mut self, infohash: &str) -> Value {
        for _ in 0..600 {
            let status = self.ok(json!({"cmd": "status", "infohash": infohash})).await;
            if status["finished"] == true {
                return status;
            }
            assert_ne!(status["state"], "error", "{status}");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("torrent {infohash} never finished");
    }

    async fn shutdown(mut self) {
        let _ = self.ok(json!({"cmd": "shutdown"})).await;
        tokio::time::timeout(Duration::from_secs(30), self.done).await.expect("helper did not stop").unwrap();
    }
}

/// Deterministic, non-repeating bytes so a wrong piece cannot hash right by accident.
fn pseudo_random(len: usize, seed: u64) -> Vec<u8> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 32) as u8
        })
        .collect()
}

struct Sample {
    _root: tempfile::TempDir,
    /// Folder containing the torrent's top-level directory.
    parent: PathBuf,
    name: String,
    torrent_b64: String,
    files: Vec<(String, Vec<u8>)>,
}

/// A two-file torrent whose pieces straddle the file boundary.
async fn sample_torrent() -> Sample {
    let root = tempfile::tempdir().unwrap();
    let name = "Sample.Release".to_string();
    let dir = root.path().join(&name);
    std::fs::create_dir_all(&dir).unwrap();
    let files = vec![("a.mkv".to_string(), pseudo_random(150_001, 1)), ("b.srt".to_string(), pseudo_random(40_003, 2))];
    for (file, bytes) in &files {
        std::fs::write(dir.join(file), bytes).unwrap();
    }
    let torrent = create_torrent(
        &dir,
        CreateTorrentOptions { piece_length: Some(32 * 1024), ..Default::default() },
        &BlockingSpawner::new(1),
    )
    .await
    .unwrap();
    Sample {
        parent: root.path().to_path_buf(),
        _root: root,
        name,
        torrent_b64: STANDARD.encode(torrent.as_bytes().unwrap()),
        files,
    }
}

fn add_request(sample: &Sample, folder: &Path, peers: &[String]) -> Value {
    json!({
        "cmd": "add",
        "source": {"type": "torrentBase64", "data": sample.torrent_b64},
        "folder": folder,
        "peers": peers
    })
}

/// Torrent file order is whatever the filesystem listed, so tests look files up by name.
fn index_of(files: &Value, name: &str) -> usize {
    files
        .as_array()
        .unwrap()
        .iter()
        .position(|f| f["relativePath"] == name || f["path"].as_str().is_some_and(|p| p.ends_with(name)))
        .unwrap_or_else(|| panic!("no file {name} in {files}"))
}

fn assert_files_match(sample: &Sample, paths: &[(&str, PathBuf)]) {
    for (name, path) in paths {
        let expected = &sample.files.iter().find(|(n, _)| n == name).unwrap().1;
        assert_eq!(&std::fs::read(path).unwrap(), expected, "file {name} at {path:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn downloads_from_a_seeder_then_keeps_serving_renamed_files() {
    let sample = sample_torrent().await;
    let state = tempfile::tempdir().unwrap();

    // The seeder finds the data already on disk and verifies it.
    let mut seeder = Helper::start(&state.path().join("seeder")).await;
    let added = seeder.ok(add_request(&sample, &sample.parent, &[])).await;
    let infohash = added["infohash"].as_str().unwrap().to_string();
    assert_eq!(added["files"].as_array().unwrap().len(), 2);
    assert_eq!(added["totalBytes"], 190_004);
    assert_eq!(added["name"], sample.name);
    let status = seeder.wait_finished(&infohash).await;
    assert_eq!(status["state"], "seeding");

    // A leecher downloads into its own folder.
    let download_dir = tempfile::tempdir().unwrap();
    let mut leecher = Helper::start(&state.path().join("leecher")).await;
    let seeder_addr = format!("127.0.0.1:{}", seeder.port);
    let added = leecher.ok(add_request(&sample, download_dir.path(), std::slice::from_ref(&seeder_addr))).await;
    assert_eq!(added["infohash"], infohash.as_str());
    leecher.wait_event("completed", &infohash).await;
    let status = leecher.wait_finished(&infohash).await;
    assert_eq!(status["progress"], 1.0);
    let a = index_of(&status["files"], "a.mkv");
    let b = index_of(&status["files"], "b.srt");
    let path_of = |i: usize| PathBuf::from(status["files"][i]["path"].as_str().unwrap());
    assert_eq!(path_of(a), download_dir.path().join(&sample.name).join("a.mkv"));
    assert_files_match(&sample, &[("a.mkv", path_of(a)), ("b.srt", path_of(b))]);
    assert!(seeder.events_named("completed").iter().any(|e| e["infohash"] == infohash.as_str()));

    // The app renames the files into the library; the torrent must keep serving them.
    let library = tempfile::tempdir().unwrap();
    let renamed = [
        ("a.mkv", a, library.path().join("Sample (2024) 1080p.mkv")),
        ("b.srt", b, library.path().join("Sample (2024) 1080p.en.srt")),
    ];
    let mut relocate = Vec::new();
    for (_, index, to) in &renamed {
        std::fs::rename(path_of(*index), to).unwrap();
        relocate.push(json!({"index": index, "path": to}));
    }
    leecher.ok(json!({"cmd": "relocate", "infohash": infohash, "files": relocate})).await;
    // Seeding stops after the third peer has taken 1 byte more than nothing: any upload at all.
    leecher.ok(json!({"cmd": "setLimits", "infohash": infohash, "limits": {"stopAtUploadedBytes": 190_004}})).await;

    // The original seeder goes away; a third helper can only get the data from the renamed files.
    seeder.shutdown().await;
    let third_dir = tempfile::tempdir().unwrap();
    let mut third = Helper::start(&state.path().join("third")).await;
    third
        .ok(add_request(&sample, third_dir.path(), &[format!("127.0.0.1:{}", leecher.port)]))
        .await;
    third.wait_finished(&infohash).await;
    assert_files_match(
        &sample,
        &[("a.mkv", third_dir.path().join(&sample.name).join("a.mkv")), ("b.srt", third_dir.path().join(&sample.name).join("b.srt"))],
    );

    // The leecher shared a full copy: its limit is reached, it lets go of the torrent and keeps the files.
    let event = leecher.wait_event("limitReached", &infohash).await;
    assert_eq!(event["reason"], "ratio");
    assert_eq!(leecher.ok(json!({"cmd": "list"})).await, json!([]));
    let kept: Vec<(&str, PathBuf)> = renamed.iter().map(|(name, _, to)| (*name, to.clone())).collect();
    assert_files_match(&sample, &kept);

    third.shutdown().await;
    leecher.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn resumes_from_disk_without_any_peer_using_the_stored_torrent_copy() {
    let sample = sample_torrent().await;
    let state = tempfile::tempdir().unwrap();
    let helper_state = state.path().join("helper");

    let mut first = Helper::start(&helper_state).await;
    let added = first.ok(add_request(&sample, &sample.parent, &[])).await;
    let infohash = added["infohash"].as_str().unwrap().to_string();
    let a_index = index_of(&added["files"], "a.mkv");
    first.wait_finished(&infohash).await;
    first.shutdown().await;

    // New process, same state folder: the torrent copy is found by infohash alone. One file was
    // moved by the app, the other sits in the folder the torrent was added to.
    let moved = tempfile::tempdir().unwrap();
    let moved_a = moved.path().join("renamed.mkv");
    std::fs::rename(sample.parent.join(&sample.name).join("a.mkv"), &moved_a).unwrap();
    let mut second = Helper::start(&helper_state).await;
    let added = second
        .ok(json!({
            "cmd": "add",
            "source": {"type": "cached", "infohash": infohash},
            "folder": sample.parent,
            "pathOverrides": [{"index": a_index, "path": moved_a}]
        }))
        .await;
    assert_eq!(added["infohash"], infohash.as_str());
    let status = second.wait_finished(&infohash).await;
    assert_eq!(status["state"], "seeding");
    assert_eq!(status["files"][a_index]["path"], moved_a.to_str().unwrap());
    second.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn resume_never_reports_a_torrent_finished_when_a_moved_file_is_gone() {
    let sample = sample_torrent().await;
    let state = tempfile::tempdir().unwrap();
    let mut helper = Helper::start(&state.path().join("h")).await;
    let gone = state.path().join("nowhere/gone.bin");
    // Both indexes point somewhere that does not exist: whichever file is which, adding must fail.
    let answer = helper
        .call(json!({
            "cmd": "add",
            "source": {"type": "torrentBase64", "data": sample.torrent_b64},
            "folder": sample.parent,
            "pathOverrides": [{"index": 0, "path": gone}, {"index": 1, "path": state.path().join("nowhere/gone2.bin")}]
        }))
        .await;
    assert_eq!(answer["ok"], false, "{answer}");
    assert_eq!(answer["error"]["code"], "io");
    assert!(!gone.exists(), "a missing moved file must not be recreated");
    helper.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pause_resume_and_remove_with_and_without_files() {
    let sample = sample_torrent().await;
    let state = tempfile::tempdir().unwrap();
    let mut seeder = Helper::start(&state.path().join("seeder")).await;
    let infohash = seeder.ok(add_request(&sample, &sample.parent, &[])).await["infohash"].as_str().unwrap().to_string();
    seeder.wait_finished(&infohash).await;

    let dir = tempfile::tempdir().unwrap();
    let mut leecher = Helper::start(&state.path().join("leecher")).await;
    let mut request = add_request(&sample, dir.path(), &[format!("127.0.0.1:{}", seeder.port)]);
    request["paused"] = json!(true);
    leecher.ok(request).await;
    let status = leecher.wait_checked(&infohash).await;
    assert_eq!(status["state"], "paused");
    assert_eq!(status["finished"], false);

    leecher.ok(json!({"cmd": "resume", "infohash": infohash})).await;
    leecher.wait_finished(&infohash).await;
    leecher.ok(json!({"cmd": "pause", "infohash": infohash})).await;
    assert_eq!(leecher.ok(json!({"cmd": "status", "infohash": infohash})).await["state"], "paused");
    // Pausing twice is not an error.
    leecher.ok(json!({"cmd": "pause", "infohash": infohash})).await;

    // Remove keeps the files…
    leecher.ok(json!({"cmd": "remove", "infohash": infohash})).await;
    assert!(dir.path().join(&sample.name).join("a.mkv").exists());
    let again = leecher.call(json!({"cmd": "status", "infohash": infohash})).await;
    assert_eq!(again["error"]["code"], "not_found");

    // …and re-adding finds them already complete, no peer needed.
    leecher.ok(add_request(&sample, dir.path(), &[])).await;
    leecher.wait_finished(&infohash).await;

    // A paused re-add still checks what is on disk: finished data reads as finished (this is how
    // the app verifies a seeding torrent before letting it upload again).
    leecher.ok(json!({"cmd": "remove", "infohash": infohash})).await;
    let mut request = add_request(&sample, dir.path(), &[]);
    request["paused"] = json!(true);
    leecher.ok(request).await;
    let status = leecher.wait_checked(&infohash).await;
    assert_eq!(status["state"], "paused", "{status}");
    assert_eq!(status["finished"], true, "{status}");

    // Remove with deleteFiles wipes them.
    leecher.ok(json!({"cmd": "remove", "infohash": infohash, "deleteFiles": true})).await;
    assert!(!dir.path().join(&sample.name).join("a.mkv").exists());

    leecher.shutdown().await;
    seeder.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn can_download_only_the_selected_files() {
    let sample = sample_torrent().await;
    let state = tempfile::tempdir().unwrap();
    let mut seeder = Helper::start(&state.path().join("seeder")).await;
    let infohash = seeder.ok(add_request(&sample, &sample.parent, &[])).await["infohash"].as_str().unwrap().to_string();
    seeder.wait_finished(&infohash).await;

    let dir = tempfile::tempdir().unwrap();
    let mut leecher = Helper::start(&state.path().join("leecher")).await;
    let mut request = add_request(&sample, dir.path(), &[format!("127.0.0.1:{}", seeder.port)]);
    // Only the subtitle file.
    let probe = leecher.ok(json!({"cmd": "add", "source": {"type": "torrentBase64", "data": sample.torrent_b64}, "folder": tempfile::tempdir().unwrap().path(), "paused": true})).await;
    let b = index_of(&probe["files"], "b.srt");
    leecher.ok(json!({"cmd": "remove", "infohash": infohash, "deleteFiles": true})).await;
    request["files"] = json!([b]);
    let added = leecher.ok(request).await;
    assert_eq!(added["totalBytes"], 40_003, "only the selected file counts");
    let status = leecher.wait_finished(&infohash).await;
    assert_eq!(status["selectedBytes"], 40_003);
    let files = status["files"].as_array().unwrap();
    assert_eq!(files[b]["selected"], true);
    assert_eq!(files[1 - b]["selected"], false);
    assert_eq!(std::fs::read(dir.path().join(&sample.name).join("b.srt")).unwrap(), sample.files[1].1);

    leecher.shutdown().await;
    seeder.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn reads_the_head_of_a_file_and_waits_cancellably_without_sharers() {
    let sample = sample_torrent().await;
    let state = tempfile::tempdir().unwrap();
    let mut seeder = Helper::start(&state.path().join("seeder")).await;
    let infohash = seeder.ok(add_request(&sample, &sample.parent, &[])).await["infohash"].as_str().unwrap().to_string();
    seeder.wait_finished(&infohash).await;

    let dir = tempfile::tempdir().unwrap();
    let mut leecher = Helper::start(&state.path().join("leecher")).await;
    let added = leecher.ok(add_request(&sample, dir.path(), &[format!("127.0.0.1:{}", seeder.port)])).await;
    let a = index_of(&added["files"], "a.mkv");
    let head = dir.path().join(".head");
    let read = leecher.ok(json!({"cmd": "readHead", "infohash": infohash, "fileIndex": a, "bytes": 50_000, "path": head})).await;
    assert_eq!(read["bytes"], 50_000);
    assert_eq!(std::fs::read(&head).unwrap(), sample.files[0].1[..50_000]);
    // Asking for more than the file holds copies the whole file.
    let read = leecher.ok(json!({"cmd": "readHead", "infohash": infohash, "fileIndex": a, "bytes": 1u64 << 30, "path": head})).await;
    assert_eq!(read["bytes"], 150_001);
    assert_eq!(std::fs::read(&head).unwrap(), sample.files[0].1);

    let bad = leecher.call(json!({"cmd": "readHead", "infohash": infohash, "fileIndex": 9, "bytes": 1, "path": head})).await;
    assert_eq!(bad["error"]["code"], "bad_request", "{bad}");
    let relative = leecher.call(json!({"cmd": "readHead", "infohash": infohash, "fileIndex": a, "bytes": 1, "path": "head"})).await;
    assert_eq!(relative["error"]["code"], "bad_request", "{relative}");
    leecher.shutdown().await;
    seeder.shutdown().await;

    // No one shares it: the read waits until the app cancels it.
    let mut lonely = Helper::start(&state.path().join("lonely")).await;
    let empty = tempfile::tempdir().unwrap();
    lonely.ok(add_request(&sample, empty.path(), &[])).await;
    lonely.wait_checked(&infohash).await;
    let (id, pending) = lonely
        .send(json!({"cmd": "readHead", "infohash": infohash, "fileIndex": a, "bytes": 50_000, "path": empty.path().join(".head")}))
        .await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(lonely.ok(json!({"cmd": "cancel", "target": id})).await["cancelled"], true);
    let answer = tokio::time::timeout(Duration::from_secs(10), pending).await.unwrap().unwrap();
    assert_eq!(answer["error"]["code"], "cancelled");
    lonely.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn bad_requests_get_coded_errors() {
    let sample = sample_torrent().await;
    let state = tempfile::tempdir().unwrap();
    let mut helper = Helper::start(state.path()).await;
    let dir = tempfile::tempdir().unwrap();

    let bad_magnet = helper.call(json!({"cmd": "add", "source": {"type": "magnet", "uri": "magnet:?dn=nothing"}, "folder": dir.path()})).await;
    assert_eq!(bad_magnet["error"]["code"], "bad_source", "{bad_magnet}");

    let garbage = helper.call(json!({"cmd": "add", "source": {"type": "torrentBase64", "data": STANDARD.encode(b"not a torrent")}, "folder": dir.path()})).await;
    assert_eq!(garbage["error"]["code"], "bad_source", "{garbage}");

    let not_base64 = helper.call(json!({"cmd": "add", "source": {"type": "torrentBase64", "data": "%%%"}, "folder": dir.path()})).await;
    assert_eq!(not_base64["error"]["code"], "bad_source");

    let no_cache = helper.call(json!({"cmd": "add", "source": {"type": "cached", "infohash": "0".repeat(40)}, "folder": dir.path()})).await;
    assert_eq!(no_cache["error"]["code"], "bad_source");

    let relative = helper.call(add_request(&sample, Path::new("relative/dir"), &[])).await;
    assert_eq!(relative["error"]["code"], "bad_request");

    let unknown = helper.call(json!({"cmd": "pause", "infohash": "0".repeat(40)})).await;
    assert_eq!(unknown["error"]["code"], "not_found");
    let not_a_hash = helper.call(json!({"cmd": "pause", "infohash": "zzz"})).await;
    assert_eq!(not_a_hash["error"]["code"], "bad_request");

    // Nothing was added by any of that.
    assert_eq!(helper.ok(json!({"cmd": "list"})).await, json!([]));
    helper.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_magnet_nobody_answers_times_out_and_can_be_cancelled() {
    let state = tempfile::tempdir().unwrap();
    let mut helper = Helper::start(state.path()).await;
    let dir = tempfile::tempdir().unwrap();
    let magnet = format!("magnet:?xt=urn:btih:{}", "ab".repeat(20));

    let slow = helper
        .call(json!({
            "cmd": "add", "source": {"type": "magnet", "uri": magnet}, "folder": dir.path(),
            "peers": ["127.0.0.1:1"], "metadataTimeoutSecs": 1
        }))
        .await;
    assert_eq!(slow["error"]["code"], "metadata_timeout", "{slow}");

    let (id, pending) = helper
        .send(json!({
            "cmd": "add", "source": {"type": "magnet", "uri": magnet}, "folder": dir.path(),
            "peers": ["127.0.0.1:1"], "metadataTimeoutSecs": 600
        }))
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let cancel = helper.ok(json!({"cmd": "cancel", "target": id})).await;
    assert_eq!(cancel["cancelled"], true);
    let answer = tokio::time::timeout(Duration::from_secs(10), pending).await.unwrap().unwrap();
    assert_eq!(answer["error"]["code"], "cancelled");
    // Cancelling something already finished is harmless.
    assert_eq!(helper.ok(json!({"cmd": "cancel", "target": id})).await["cancelled"], false);
    helper.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_stdin_stops_the_helper() {
    let state = tempfile::tempdir().unwrap();
    let (client, server_side) = duplex(1 << 16);
    let (server_read, server_write) = split(server_side);
    let config = Config::offline(state.path().to_path_buf());
    let task = tokio::spawn(async move { server::serve(config, server_read, server_write).await });
    drop(client);
    tokio::time::timeout(Duration::from_secs(30), task).await.expect("helper kept running").unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn garbage_lines_do_not_kill_the_helper() {
    let state = tempfile::tempdir().unwrap();
    let mut helper = Helper::start(state.path()).await;
    helper.writer.write_all(b"this is not json\n\n{\"id\":99,\"cmd\":\"nope\"}\n").await.unwrap();
    // Still alive and answering.
    assert_eq!(helper.ok(json!({"cmd": "list"})).await, json!([]));
    helper.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn restoring_a_seeding_torrent_never_rewrites_files_the_app_kept() {
    let sample = sample_torrent().await;
    let state = tempfile::tempdir().unwrap();
    let mut seeder = Helper::start(&state.path().join("seeder")).await;
    let added = seeder.ok(add_request(&sample, &sample.parent, &[])).await;
    let infohash = added["infohash"].as_str().unwrap().to_string();
    let b = index_of(&added["files"], "b.srt");
    seeder.wait_finished(&infohash).await;

    // The app kept only b.srt (renamed, somewhere else) and edited one byte of it.
    let kept = tempfile::tempdir().unwrap();
    let moved_b = kept.path().join("renamed.srt");
    let mut edited = sample.files.iter().find(|(n, _)| n == "b.srt").unwrap().1.clone();
    edited[100] ^= 0xff;
    std::fs::write(&moved_b, &edited).unwrap();

    let mut restored = Helper::start(&state.path().join("restored")).await;
    // First the cached copy of the torrent has to exist there: add it once, then forget it.
    let seed_port = seeder.port;
    restored.ok(add_request(&sample, tempfile::tempdir().unwrap().path(), &[])).await;
    restored.ok(json!({"cmd": "remove", "infohash": infohash, "deleteFiles": true})).await;

    let scratch = tempfile::tempdir().unwrap();
    let request = |files: Value, paused: bool| {
        json!({
            "cmd": "add",
            "source": {"type": "cached", "infohash": infohash},
            "folder": scratch.path(),
            "files": files,
            "paused": paused,
            "pathOverrides": [{"index": b, "path": moved_b}],
            "peers": [format!("127.0.0.1:{seed_port}")]
        })
    };
    restored.ok(request(json!([b]), true)).await;
    let status = restored.wait_checked(&infohash).await;
    assert_eq!(status["state"], "paused", "{status}");
    let selected = status["selectedBytes"].as_u64().unwrap();
    let done = status["doneBytes"].as_u64().unwrap();
    let piece = status["pieceLength"].as_u64().unwrap();
    assert_eq!(piece, 32 * 1024);
    assert!(done < selected, "the edited piece must not verify: {status}");
    assert!(selected - done <= 2 * piece, "only the edited piece and the shared one are lost: {status}");

    // Seeding only: nothing selected, so nothing is ever fetched into the kept file.
    restored.ok(request(json!([]), false)).await;
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    assert_eq!(std::fs::read(&moved_b).unwrap(), edited);
    let status = restored.ok(json!({"cmd": "status", "infohash": infohash})).await;
    assert_ne!(status["state"], "error", "{status}");

    restored.shutdown().await;
    seeder.shutdown().await;
}
