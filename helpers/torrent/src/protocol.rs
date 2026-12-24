//! Wire protocol between the app (main process) and this helper.
//!
//! One JSON object per line on stdin (requests) and stdout (responses and events). Anything
//! human-readable goes to stderr. Every request carries a numeric `id`; the response repeats it.
//!
//! ```text
//! -> {"id":1,"cmd":"add","source":{"type":"magnet","uri":"magnet:?xt=..."},"folder":"/tmp/x"}
//! <- {"id":1,"ok":true,"result":{"infohash":"..","name":"..","files":[..]}}
//! <- {"event":"status","torrents":[..]}          (every second while something exists)
//! <- {"event":"completed","infohash":".."}       (once per torrent, when its selected files are done)
//! <- {"event":"limitReached","infohash":"..","reason":"ratio"}
//! <- {"event":"resolve","query":1,"host":"tracker.example.org"}   (see dns.rs)
//! -> {"id":2,"cmd":"resolved","query":1,"addresses":["93.158.213.92","2001:db8::1"],"error":null}
//! <- {"id":2,"ok":true,"result":{}}
//! ```
//!
//! The app may answer `resolve` at any time, `hello` not answered yet included: the helper looks
//! names up while it starts (DHT bootstrap).

use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u32 = 3;

#[derive(Debug, Deserialize)]
pub struct Request {
    pub id: u64,
    #[serde(flatten)]
    pub command: Command,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
    Hello,
    Add(Box<AddArgs>),
    List,
    Status {
        infohash: String,
    },
    Pause {
        infohash: String,
    },
    Resume {
        infohash: String,
    },
    /// Forget the torrent. Files stay unless `delete_files` is set.
    Remove {
        infohash: String,
        #[serde(default)]
        delete_files: bool,
    },
    /// The app moved or renamed torrent files: keep serving them from their new paths.
    Relocate {
        infohash: String,
        files: Vec<FilePath>,
    },
    /// Replace (or clear, with `null`) the seeding limits of a torrent.
    SetLimits {
        infohash: String,
        limits: Option<SeedLimits>,
    },
    /// Abort a still-pending request (an `add` waiting for magnet metadata, a `readHead`).
    Cancel {
        target: u64,
    },
    /// Fetch the first `bytes` of a file before anything else (the whole file if smaller) and copy
    /// them to `path` (absolute). Answers `{"bytes": n}` once written; `cancel` stops it. The rest of
    /// the selection keeps downloading, behind these pieces.
    ReadHead {
        infohash: String,
        file_index: usize,
        bytes: u64,
        path: String,
    },
    /// The app's answer to a `resolve` event. `error`: `"notFound"` (no such name) or anything else
    /// (the private DNS servers cannot be reached); `addresses` is then empty. Always answered with
    /// success, also for a query nobody waits for any more.
    Resolved {
        query: u64,
        #[serde(default)]
        addresses: Vec<String>,
        #[serde(default)]
        error: Option<String>,
    },
    Shutdown,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddArgs {
    pub source: Source,
    /// Folder the torrent's files go into. A multi-file torrent gets its own sub-folder (the
    /// torrent name) inside it, like every client does.
    pub folder: String,
    /// Torrent file indexes to fetch; all files when absent.
    pub files: Option<Vec<usize>>,
    #[serde(default)]
    pub paused: bool,
    /// Files that already live somewhere else (renamed, moved).
    #[serde(default)]
    pub path_overrides: Vec<FilePath>,
    /// How long to wait for a magnet link's metadata before failing. Default 120 s.
    pub metadata_timeout_secs: Option<u64>,
    pub limits: Option<SeedLimits>,
    /// `ip:port` peers to try first (private swarms, tests).
    #[serde(default)]
    pub peers: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Source {
    Magnet {
        uri: String,
    },
    /// Raw .torrent file, base64.
    TorrentBase64 {
        data: String,
    },
    /// A torrent whose metadata this helper stored earlier (resume without asking the swarm).
    Cached {
        infohash: String,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePath {
    pub index: usize,
    pub path: String,
}

/// When to stop seeding a finished torrent. Whichever limit is hit first wins.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedLimits {
    /// Stop once this many bytes were uploaded (counted since this helper started, pauses included).
    pub stop_at_uploaded_bytes: Option<u64>,
    /// Stop at this wall-clock time (milliseconds since the Unix epoch).
    pub stop_at_epoch_ms: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LimitReason {
    Ratio,
    Time,
}

impl SeedLimits {
    /// Which limit (if any) a finished torrent has reached. Upload wins a tie: it is the one
    /// the user can see as "shared as much as downloaded".
    pub fn reached(&self, uploaded_bytes: u64, now_epoch_ms: u64) -> Option<LimitReason> {
        if self.stop_at_uploaded_bytes.is_some_and(|limit| uploaded_bytes >= limit) {
            return Some(LimitReason::Ratio);
        }
        if self.stop_at_epoch_ms.is_some_and(|limit| now_epoch_ms >= limit) {
            return Some(LimitReason::Time);
        }
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// The request was not valid JSON or did not fit the protocol.
    BadRequest,
    /// The source is not a torrent we can read (bad magnet, broken .torrent, no cached copy).
    BadSource,
    /// No peer produced the magnet's metadata in time.
    MetadataTimeout,
    NotFound,
    DiskFull,
    /// A file could not be opened, read or written.
    Io,
    Network,
    Cancelled,
    Internal,
}

#[derive(Debug, Clone, Serialize)]
pub struct ErrorBody {
    pub code: ErrorCode,
    pub message: String,
}

impl ErrorBody {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

/// Maps an error text (ours or librqbit's) to a stable code. Text matching is the only handle
/// librqbit gives: its errors are anyhow chains with the OS message at the bottom.
pub fn classify_message(message: &str) -> ErrorCode {
    let lower = message.to_ascii_lowercase();
    if lower.contains("no space left")
        || lower.contains("disk full")
        || lower.contains("not enough space")
        || lower.contains("quota exceeded")
        || lower.contains("(os error 28)")
        || lower.contains("(os error 112)")
    {
        ErrorCode::DiskFull
    } else if lower.contains("permission denied")
        || lower.contains("no such file")
        || lower.contains("(os error 2)")
        || lower.contains("(os error 3)")
        || lower.contains("(os error 5)")
        || lower.contains("error opening")
        || lower.contains("error creating")
        || lower.contains("read-only")
    {
        ErrorCode::Io
    } else if lower.contains("not a valid magnet")
        || lower.contains("error decoding torrent")
        || lower.contains("magnet link didn't contain")
        || lower.contains("unsupported url")
        || lower.contains("bencode")
        || lower.contains("path traversal")
    {
        ErrorCode::BadSource
    } else if lower.contains("connection")
        || lower.contains("dns")
        || lower.contains("timed out")
        || lower.contains("network")
    {
        ErrorCode::Network
    } else {
        ErrorCode::Internal
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TorrentState {
    /// Checking pieces already on disk (also the start of a resume).
    Checking,
    Downloading,
    Seeding,
    Paused,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    pub index: usize,
    /// Absolute path the file lives at right now.
    pub path: String,
    pub size: u64,
    pub have_bytes: u64,
    pub selected: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentStatus {
    pub infohash: String,
    pub name: Option<String>,
    pub state: TorrentState,
    /// 0-1 over the selected files.
    pub progress: f64,
    /// Bytes of the selected files.
    pub selected_bytes: u64,
    pub done_bytes: u64,
    /// Total uploaded since this helper started.
    pub uploaded_bytes: u64,
    /// Bytes per piece (0 until the torrent's details are known).
    pub piece_length: u64,
    pub down_bytes_per_sec: u64,
    pub up_bytes_per_sec: u64,
    pub peers: u32,
    /// Every selected file is complete and verified.
    pub finished: bool,
    pub error: Option<ErrorBody>,
    /// Only in answers to `status` and `list`, not in the periodic event.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<FileStatus>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedFile {
    pub index: usize,
    /// Path relative to the folder given to `add`.
    pub relative_path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Added {
    pub infohash: String,
    pub name: Option<String>,
    pub private: bool,
    pub total_bytes: u64,
    pub files: Vec<AddedFile>,
    /// The torrent was already running here; the call only updated it.
    pub already_managed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub protocol: u32,
    pub version: &'static str,
    /// TCP port peers connect to; null when listening is off.
    pub listen_port: Option<u16>,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Outgoing {
    Response(Response),
    Event(Event),
}

#[derive(Debug, Serialize)]
pub struct Response {
    pub id: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "event", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Event {
    Status { torrents: Vec<TorrentStatus> },
    Completed { infohash: String },
    LimitReached { infohash: String, reason: LimitReason },
    /// Look `host` up with the app's private DNS and send `resolved` with this `query`.
    Resolve { query: u64, host: String },
}

impl Response {
    pub fn success(id: u64, result: impl Serialize) -> Self {
        match serde_json::to_value(result) {
            Ok(value) => Self { id, ok: true, result: Some(value), error: None },
            Err(e) => Self::failure(id, ErrorBody::new(ErrorCode::Internal, e.to_string())),
        }
    }

    pub fn failure(id: u64, error: ErrorBody) -> Self {
        Self { id, ok: false, result: None, error: Some(error) }
    }
}

impl Outgoing {
    /// One line, without the trailing newline.
    pub fn to_line(&self) -> String {
        serde_json::to_string(self).expect("protocol messages always serialize")
    }
}

/// Parses one stdin line. On failure returns the response to send: with the request's `id` when
/// the line is JSON with a numeric id, `0` otherwise.
pub fn parse_request(line: &str) -> Result<Request, Response> {
    serde_json::from_str::<Request>(line).map_err(|e| {
        let id = serde_json::from_str::<serde_json::Value>(line)
            .ok()
            .and_then(|v| v.get("id").and_then(|id| id.as_u64()))
            .unwrap_or(0);
        Response::failure(id, ErrorBody::new(ErrorCode::BadRequest, e.to_string()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse(value: serde_json::Value) -> Result<Request, Response> {
        parse_request(&value.to_string())
    }

    #[test]
    fn parses_add_with_every_optional_field() {
        let request = parse(json!({
            "id": 7,
            "cmd": "add",
            "source": {"type": "magnet", "uri": "magnet:?xt=urn:btih:abc"},
            "folder": "/tmp/work",
            "files": [0, 2],
            "paused": true,
            "pathOverrides": [{"index": 1, "path": "/movies/a.mkv"}],
            "metadataTimeoutSecs": 30,
            "limits": {"stopAtUploadedBytes": 100, "stopAtEpochMs": 5},
            "peers": ["127.0.0.1:6881"]
        }))
        .unwrap();
        assert_eq!(request.id, 7);
        let Command::Add(add) = request.command else { panic!("not an add") };
        assert!(matches!(add.source, Source::Magnet { ref uri } if uri.starts_with("magnet:")));
        assert_eq!(add.files, Some(vec![0, 2]));
        assert!(add.paused);
        assert_eq!((add.path_overrides[0].index, add.path_overrides[0].path.as_str()), (1, "/movies/a.mkv"));
        assert_eq!(add.metadata_timeout_secs, Some(30));
        assert_eq!(add.limits, Some(SeedLimits { stop_at_uploaded_bytes: Some(100), stop_at_epoch_ms: Some(5) }));
        assert_eq!(add.peers, vec!["127.0.0.1:6881"]);
    }

    #[test]
    fn add_defaults_are_a_plain_full_download() {
        let request = parse(json!({
            "id": 1, "cmd": "add",
            "source": {"type": "torrentBase64", "data": "AAAA"},
            "folder": "/x"
        }))
        .unwrap();
        let Command::Add(add) = request.command else { panic!() };
        assert!(add.files.is_none() && !add.paused && add.path_overrides.is_empty() && add.peers.is_empty());
        assert!(add.limits.is_none() && add.metadata_timeout_secs.is_none());
    }

    #[test]
    fn parses_simple_commands() {
        assert!(matches!(parse(json!({"id":1,"cmd":"hello"})).unwrap().command, Command::Hello));
        assert!(matches!(parse(json!({"id":1,"cmd":"list"})).unwrap().command, Command::List));
        assert!(matches!(parse(json!({"id":1,"cmd":"shutdown"})).unwrap().command, Command::Shutdown));
        let Command::Remove { infohash, delete_files } =
            parse(json!({"id":2,"cmd":"remove","infohash":"ab"})).unwrap().command
        else {
            panic!()
        };
        assert_eq!((infohash.as_str(), delete_files), ("ab", false));
        let Command::Relocate { files, .. } = parse(json!({
            "id":3,"cmd":"relocate","infohash":"ab","files":[{"index":0,"path":"/new/name.mkv"}]
        }))
        .unwrap()
        .command
        else {
            panic!()
        };
        assert_eq!((files[0].index, files[0].path.as_str()), (0, "/new/name.mkv"));
        let Command::SetLimits { limits, .. } =
            parse(json!({"id":4,"cmd":"setLimits","infohash":"ab","limits":null})).unwrap().command
        else {
            panic!()
        };
        assert!(limits.is_none());
        assert!(matches!(parse(json!({"id":5,"cmd":"cancel","target":3})).unwrap().command, Command::Cancel { target: 3 }));
        let Command::ReadHead { infohash, file_index, bytes, path } = parse(json!({
            "id":6,"cmd":"readHead","infohash":"ab","fileIndex":2,"bytes":67108864,"path":"/work/.head"
        }))
        .unwrap()
        .command
        else {
            panic!("not readHead")
        };
        assert_eq!((infohash.as_str(), file_index, bytes, path.as_str()), ("ab", 2, 67_108_864, "/work/.head"));
    }

    #[test]
    fn bad_lines_answer_with_the_request_id_when_there_is_one() {
        let unknown = parse(json!({"id": 9, "cmd": "explode"})).unwrap_err();
        assert_eq!((unknown.id, unknown.ok), (9, false));
        assert_eq!(unknown.error.unwrap().code, ErrorCode::BadRequest);

        let missing_field = parse(json!({"id": 4, "cmd": "pause"})).unwrap_err();
        assert_eq!(missing_field.id, 4);

        let garbage = parse_request("{not json").unwrap_err();
        assert_eq!(garbage.id, 0);
        assert_eq!(garbage.error.unwrap().code, ErrorCode::BadRequest);

        let no_id = parse(json!({"cmd": "list"})).unwrap_err();
        assert_eq!(no_id.id, 0);
    }

    #[test]
    fn responses_serialize_to_the_documented_shape() {
        let ok = Outgoing::Response(Response::success(3, json!({"a": 1}))).to_line();
        assert_eq!(serde_json::from_str::<serde_json::Value>(&ok).unwrap(), json!({"id":3,"ok":true,"result":{"a":1}}));

        let err = Outgoing::Response(Response::failure(4, ErrorBody::new(ErrorCode::MetadataTimeout, "slow"))).to_line();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&err).unwrap(),
            json!({"id":4,"ok":false,"error":{"code":"metadata_timeout","message":"slow"}})
        );
        assert!(!ok.contains('\n') && !err.contains('\n'));
    }

    #[test]
    fn events_are_tagged_by_name() {
        let line = Outgoing::Event(Event::LimitReached { infohash: "ab".into(), reason: LimitReason::Ratio }).to_line();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&line).unwrap(),
            json!({"event":"limitReached","infohash":"ab","reason":"ratio"})
        );
        let line = Outgoing::Event(Event::Completed { infohash: "cd".into() }).to_line();
        assert_eq!(serde_json::from_str::<serde_json::Value>(&line).unwrap(), json!({"event":"completed","infohash":"cd"}));
    }

    #[test]
    fn resolve_event_and_resolved_answer_have_the_documented_shape() {
        let line = Outgoing::Event(Event::Resolve { query: 12, host: "tracker.example.org".into() }).to_line();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&line).unwrap(),
            json!({"event":"resolve","query":12,"host":"tracker.example.org"})
        );

        let Command::Resolved { query, addresses, error } = parse(json!({
            "id": 3, "cmd": "resolved", "query": 12, "addresses": ["93.158.213.92", "2001:db8::1"], "error": null
        }))
        .unwrap()
        .command
        else {
            panic!("not resolved")
        };
        assert_eq!((query, addresses.as_slice(), error), (12, ["93.158.213.92".to_owned(), "2001:db8::1".to_owned()].as_slice(), None));

        let Command::Resolved { addresses, error, .. } =
            parse(json!({"id": 4, "cmd": "resolved", "query": 13, "addresses": [], "error": "notFound"})).unwrap().command
        else {
            panic!("not resolved")
        };
        assert!(addresses.is_empty());
        assert_eq!(error.as_deref(), Some("notFound"));
        // Both fields may be left out.
        assert!(matches!(parse(json!({"id": 5, "cmd": "resolved", "query": 1})).unwrap().command, Command::Resolved { query: 1, .. }));
    }

    #[test]
    fn status_omits_files_unless_present() {
        let mut status = TorrentStatus {
            infohash: "ab".into(),
            name: None,
            state: TorrentState::Seeding,
            progress: 1.0,
            selected_bytes: 10,
            done_bytes: 10,
            uploaded_bytes: 0,
            piece_length: 0,
            down_bytes_per_sec: 0,
            up_bytes_per_sec: 0,
            peers: 0,
            finished: true,
            error: None,
            files: None,
        };
        let value = serde_json::to_value(&status).unwrap();
        assert!(value.get("files").is_none());
        assert_eq!(value["state"], "seeding");
        assert_eq!(value["upBytesPerSec"], 0);
        status.files = Some(vec![FileStatus { index: 0, path: "/a".into(), size: 1, have_bytes: 1, selected: true }]);
        assert_eq!(serde_json::to_value(&status).unwrap()["files"][0]["haveBytes"], 1);
    }

    #[test]
    fn limits_reach_on_either_bound_and_upload_wins_ties() {
        let none = SeedLimits::default();
        assert_eq!(none.reached(u64::MAX, u64::MAX), None);

        let limits = SeedLimits { stop_at_uploaded_bytes: Some(100), stop_at_epoch_ms: Some(1_000) };
        assert_eq!(limits.reached(99, 999), None);
        assert_eq!(limits.reached(100, 999), Some(LimitReason::Ratio));
        assert_eq!(limits.reached(99, 1_000), Some(LimitReason::Time));
        assert_eq!(limits.reached(100, 1_000), Some(LimitReason::Ratio));

        let time_only = SeedLimits { stop_at_uploaded_bytes: None, stop_at_epoch_ms: Some(1_000) };
        assert_eq!(time_only.reached(u64::MAX, 999), None);
        // A zero upload limit means "already shared enough": it must trigger immediately.
        let zero = SeedLimits { stop_at_uploaded_bytes: Some(0), stop_at_epoch_ms: None };
        assert_eq!(zero.reached(0, 0), Some(LimitReason::Ratio));
    }

    #[test]
    fn classifies_known_failure_texts() {
        assert_eq!(classify_message("error writing: No space left on device (os error 28)"), ErrorCode::DiskFull);
        assert_eq!(classify_message("There is not enough space on the disk. (os error 112)"), ErrorCode::DiskFull);
        assert_eq!(classify_message("provided path is not a valid magnet URL"), ErrorCode::BadSource);
        assert_eq!(classify_message("error decoding torrent: bencode"), ErrorCode::BadSource);
        assert_eq!(classify_message("error opening \"/x\" in read/write mode: Permission denied (os error 13)"), ErrorCode::Io);
        assert_eq!(classify_message("connection refused"), ErrorCode::Network);
        assert_eq!(classify_message("something odd"), ErrorCode::Internal);
    }
}
