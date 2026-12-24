//! Live smoke of the embedded Tor: bootstraps into a fresh folder, then fetches the Tor Project's
//! own onion site once through the SOCKS port. Reaches the real Tor network, so it is ignored by
//! default; run it on purpose with
//! `cargo test --manifest-path helpers/torrent/Cargo.toml --release --test tor_live -- --ignored --nocapture`.

use std::time::Duration;

use babidiboo_torrent::tor;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

/// www.torproject.org's onion address (https://onion.torproject.org).
const ONION: &str = "2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion";

#[tokio::test(flavor = "multi_thread")]
#[ignore = "reaches the real Tor network"]
async fn bootstraps_and_reaches_a_public_onion_service() {
    let dir = tempfile::tempdir().unwrap();
    let started = std::time::Instant::now();
    let client = timeout(Duration::from_secs(180), tor::bootstrap(dir.path(), None)).await.expect("bootstrap timed out").unwrap();
    eprintln!("bootstrapped in {:?}", started.elapsed());
    let socks = tor::listen(client, Vec::new()).await.unwrap();

    let mut stream = TcpStream::connect(socks).await.unwrap();
    stream.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
    let mut method = [0u8; 2];
    stream.read_exact(&mut method).await.unwrap();
    assert_eq!(method, [0x05, 0x00]);
    let mut connect = vec![0x05, 0x01, 0x00, 0x03, ONION.len() as u8];
    connect.extend_from_slice(ONION.as_bytes());
    connect.extend_from_slice(&80u16.to_be_bytes());
    stream.write_all(&connect).await.unwrap();
    let mut reply = [0u8; 10];
    timeout(Duration::from_secs(120), stream.read_exact(&mut reply)).await.expect("onion connect timed out").unwrap();
    assert_eq!(reply[1], 0x00, "the onion service was not reached");

    let request = format!("HEAD / HTTP/1.0\r\nHost: {ONION}\r\nUser-Agent: babidiboo-test\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = Vec::new();
    timeout(Duration::from_secs(60), stream.read_to_end(&mut answer)).await.expect("answer timed out").unwrap();
    let status = String::from_utf8_lossy(&answer).lines().next().unwrap_or_default().to_string();
    eprintln!("onion answered: {status} after {:?}", started.elapsed());
    assert!(status.starts_with("HTTP/1."), "not an HTTP answer: {status}");
}
