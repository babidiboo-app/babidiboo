//! Every name librqbit looks up (DHT bootstrap nodes, UDP and HTTP trackers) comes out as a
//! `resolve` event, and the app's `resolved` completes the lookup, also before `hello`. Nothing
//! leaves the computer: every answer is `notFound` or a loopback address.
//!
//! One test only: librqbit's lookup hook is process-wide, so two helpers in parallel would share it.

use std::{collections::HashMap, sync::Arc, time::Duration};

use babidiboo_torrent::{engine::Config, server};
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, duplex, split},
    sync::mpsc::{UnboundedSender, unbounded_channel},
};

/// Ids of our `resolved` requests: this plus the event's query number.
const RESOLVED_IDS: u64 = 1_000_000;
const DIRECT: &str = "direct.example.org";

#[derive(Default)]
struct Seen {
    hosts: Vec<String>,
    responses: HashMap<u64, Value>,
}

async fn wait_until(seen: &Mutex<Seen>, what: &str, mut done: impl FnMut(&Seen) -> bool) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    while !done(&seen.lock()) {
        assert!(tokio::time::Instant::now() < deadline, "timed out waiting for {what}; hosts asked: {:?}", seen.lock().hosts);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn send(lines: &UnboundedSender<String>, request: Value) {
    lines.send(request.to_string()).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn names_are_resolved_by_the_app_never_by_the_system() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::offline(dir.path().to_path_buf());
    // Its bootstrap nodes are names (dht.transmissionbt.com:6881, ...), looked up while starting.
    config.dht = true;

    let (client, server_side) = duplex(1 << 20);
    let (server_read, server_write) = split(server_side);
    let done = tokio::spawn(server::serve(config, server_read, server_write));
    let (read, mut write) = split(client);

    let (lines, mut outgoing) = unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(mut line) = outgoing.recv().await {
            line.push('\n');
            if write.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });

    // Plays the app: answers every `resolve` at once, before `hello` too.
    let seen: Arc<Mutex<Seen>> = Arc::default();
    let (record, answer) = (seen.clone(), lines.clone());
    tokio::spawn(async move {
        let mut input = BufReader::new(read).lines();
        while let Ok(Some(line)) = input.next_line().await {
            let value: Value = serde_json::from_str(&line).expect("helper wrote invalid JSON");
            if let Some(id) = value.get("id").and_then(Value::as_u64) {
                record.lock().responses.insert(id, value);
                continue;
            }
            if value["event"] != "resolve" {
                continue;
            }
            let query = value["query"].as_u64().expect("resolve without a query");
            let host = value["host"].as_str().expect("resolve without a host").to_owned();
            let reply = if host == DIRECT {
                json!({"id": RESOLVED_IDS + query, "cmd": "resolved", "query": query, "addresses": ["127.0.0.1", "::1"], "error": null})
            } else {
                json!({"id": RESOLVED_IDS + query, "cmd": "resolved", "query": query, "addresses": [], "error": "notFound"})
            };
            record.lock().hosts.push(host);
            let _ = answer.send(reply.to_string());
        }
    });

    // The DHT asks for its bootstrap nodes, and gets its answer, before anyone said hello.
    wait_until(&seen, "a DHT bootstrap lookup", |s| s.hosts.iter().any(|h| h.starts_with("dht."))).await;
    wait_until(&seen, "the answer to resolved", |s| s.responses.keys().any(|id| *id > RESOLVED_IDS)).await;
    assert!(seen.lock().responses.values().all(|r| r["ok"] == true), "{:?}", seen.lock().responses);
    assert!(!seen.lock().hosts.iter().any(|h| h.contains(':')), "hosts come without port: {:?}", seen.lock().hosts);

    send(&lines, json!({"id": 1, "cmd": "hello"}));
    wait_until(&seen, "hello", |s| s.responses.contains_key(&1)).await;
    assert_eq!(seen.lock().responses[&1]["result"]["protocol"], 3);

    // A lookup waiting on the app completes with the app's addresses.
    let direct = librqbit_core::dns::lookup_host(DIRECT, 6969).await.unwrap();
    assert_eq!(direct, vec!["127.0.0.1:6969".parse().unwrap(), "[::1]:6969".parse().unwrap()]);
    // A name the app says does not exist is an error, not a system lookup.
    let missing = librqbit_core::dns::lookup_host("missing.example.org", 80).await.unwrap_err();
    assert_eq!(missing.kind(), std::io::ErrorKind::NotFound);

    // Trackers: the UDP one through the tracker client, the HTTP one through librqbit's HTTP client.
    let magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567\
        &tr=udp%3A%2F%2Fudp-tracker.example.org%3A6969%2Fannounce\
        &tr=http%3A%2F%2Fhttp-tracker.example.org%3A6969%2Fannounce";
    send(
        &lines,
        json!({"id": 2, "cmd": "add", "source": {"type": "magnet", "uri": magnet}, "folder": dir.path(), "metadataTimeoutSecs": 5}),
    );
    wait_until(&seen, "both tracker lookups", |s| {
        s.hosts.iter().any(|h| h == "udp-tracker.example.org") && s.hosts.iter().any(|h| h == "http-tracker.example.org")
    })
    .await;

    // An answer nobody waits for is still acknowledged.
    send(&lines, json!({"id": 3, "cmd": "resolved", "query": 999_999, "addresses": [], "error": "unreachable"}));
    wait_until(&seen, "the late answer's ack", |s| s.responses.contains_key(&3)).await;
    assert_eq!(seen.lock().responses[&3], json!({"id": 3, "ok": true, "result": {}}));

    send(&lines, json!({"id": 4, "cmd": "shutdown"}));
    tokio::time::timeout(Duration::from_secs(30), done).await.expect("helper did not stop").unwrap().unwrap();
}
