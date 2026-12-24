//! Tor for the app's own downloads (updates, the recommended-sites file): an embedded arti client
//! behind a SOCKS5 port on 127.0.0.1 that reaches `.onion` services and, through a Tor exit relay,
//! the few web host names the app lists with `--allow-host`. Nothing else.
//!
//! - The host name travels to Tor as a name; nothing here ever resolves it, so no DNS question
//!   leaves the computer. For a web name the exit relay looks it up. An IP address (as an address
//!   or as a name that reads as one) and any name not listed are refused before Tor is asked.
//! - A listed name must match exactly, ignoring ASCII case; a trailing dot is not stripped, so
//!   `example.org.` does not match `example.org`.
//! - State and cache live in the folder the app gives (its data folder), so the next start reuses
//!   the directory information it already downloaded.
//! - On a network that blocks Tor the app starts it again with built-in bridges (bridges.rs),
//!   reached through the lyrebird transport program the app ships next to this helper.

use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::Context;
use arti_client::{
    TorClient, TorClientConfig,
    config::{BoolOrAuto, BridgeConfigBuilder, CfgPath, TorClientConfigBuilder, pt::TransportConfigBuilder},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use tor_rtcompat::PreferredRuntime;

use crate::bridges::Bridges;

pub type Client = TorClient<PreferredRuntime>;

/// SOCKS5 reply codes (RFC 1928 §6).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply {
    Succeeded = 0x00,
    GeneralFailure = 0x01,
    NotAllowed = 0x02,
    HostUnreachable = 0x04,
    CommandNotSupported = 0x07,
    AddressTypeNotSupported = 0x08,
}

/// What a SOCKS client asked to reach.
#[derive(Debug, PartialEq, Eq)]
pub struct Target {
    pub host: String,
    pub port: u16,
}

/// Tor through built-in bridges: which ones, and the transport program that reaches them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bridging {
    pub bridges: Bridges,
    pub transport: PathBuf,
}

/// The client configuration: state and cache under `dir`, plus the bridges when given.
pub fn config(dir: &Path, bridging: Option<&Bridging>) -> anyhow::Result<TorClientConfig> {
    let mut builder = TorClientConfigBuilder::from_directories(dir.join("state"), dir.join("cache"));
    // The folder is the app's own data folder, which already holds everything else the app trusts.
    // arti's permission check would otherwise refuse ordinary setups (a group-writable parent, a
    // HOME under a shared folder) and every check would silently fall back to the web address.
    builder.storage().permissions().dangerously_trust_everyone();
    if let Some(bridging) = bridging {
        // Every connection to Tor then goes through one of these bridges; no relay or directory
        // authority is contacted directly.
        for line in bridging.bridges.lines() {
            let bridge: BridgeConfigBuilder = line.parse().with_context(|| format!("bridge line {line}"))?;
            builder.bridges().bridges().push(bridge);
        }
        let mut transport = TransportConfigBuilder::default();
        transport
            .protocols(vec![bridging.bridges.transport().parse().context("transport name")?])
            .path(CfgPath::new_literal(&bridging.transport))
            .run_on_startup(false);
        builder.bridges().transports().push(transport);
        builder.bridges().enabled(BoolOrAuto::Explicit(true));
    }
    builder.build().context("tor configuration")
}

/// Starts Tor and waits until it can build circuits.
pub async fn bootstrap(dir: &Path, bridging: Option<&Bridging>) -> anyhow::Result<Arc<Client>> {
    TorClient::create_bootstrapped(config(dir, bridging)?).await.context("tor bootstrap")
}

fn is_onion(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower.len() > ".onion".len() && lower.ends_with(".onion")
}

/// A name that is, or that some resolver would read as, an IP address: anything parsing as one,
/// or ending in an all-digit label (URL parsers take `1.2.3` or `0x7f.1` style names as IPv4).
fn looks_like_ip(host: &str) -> bool {
    if host.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    let last = host.strip_suffix('.').unwrap_or(host).rsplit('.').next().unwrap_or_default();
    !last.is_empty() && (last.bytes().all(|b| b.is_ascii_digit()) || last.to_ascii_lowercase().starts_with("0x"))
}

/// A DNS host name the app may list with `--allow-host`: dot-separated labels of ASCII letters,
/// digits and inner hyphens (at most 63 bytes each, 253 in all), never an IP address.
pub fn valid_host_name(host: &str) -> bool {
    host.len() <= 253
        && !looks_like_ip(host)
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn allowed(host: &str, allowed_hosts: &[String]) -> bool {
    is_onion(host) || (!looks_like_ip(host) && allowed_hosts.iter().any(|a| a.eq_ignore_ascii_case(host)))
}

async fn reply<S: AsyncWrite + Unpin>(stream: &mut S, code: Reply) -> std::io::Result<()> {
    // Bound address 0.0.0.0:0: clients do not use it.
    stream.write_all(&[0x05, code as u8, 0x00, 0x01, 0, 0, 0, 0, 0, 0]).await?;
    stream.flush().await
}

/// Reads a SOCKS5 greeting and CONNECT request (no login). Returns the target when it is an
/// `.onion` name or one of `allowed_hosts`; otherwise answers the refusal itself and returns None.
pub async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(stream: &mut S, allowed_hosts: &[String]) -> std::io::Result<Option<Target>> {
    let mut head = [0u8; 2];
    stream.read_exact(&mut head).await?;
    if head[0] != 0x05 {
        return Ok(None);
    }
    let mut methods = vec![0u8; head[1] as usize];
    stream.read_exact(&mut methods).await?;
    if !methods.contains(&0x00) {
        stream.write_all(&[0x05, 0xFF]).await?;
        return Ok(None);
    }
    stream.write_all(&[0x05, 0x00]).await?;

    let mut request = [0u8; 4];
    stream.read_exact(&mut request).await?;
    if request[0] != 0x05 {
        return Ok(None);
    }
    if request[1] != 0x01 {
        reply(stream, Reply::CommandNotSupported).await?;
        return Ok(None);
    }
    let host = match request[3] {
        0x03 => {
            let mut len = [0u8; 1];
            stream.read_exact(&mut len).await?;
            let mut name = vec![0u8; len[0] as usize];
            stream.read_exact(&mut name).await?;
            String::from_utf8(name).ok()
        }
        // An address instead of a name: read it off the wire, then refuse it.
        0x01 | 0x04 => {
            let mut skip = vec![0u8; if request[3] == 0x01 { 4 } else { 16 }];
            stream.read_exact(&mut skip).await?;
            None
        }
        _ => {
            reply(stream, Reply::AddressTypeNotSupported).await?;
            return Ok(None);
        }
    };
    let mut port = [0u8; 2];
    stream.read_exact(&mut port).await?;
    match host {
        Some(host) if allowed(&host, allowed_hosts) => Ok(Some(Target { host, port: u16::from_be_bytes(port) })),
        _ => {
            reply(stream, Reply::NotAllowed).await?;
            Ok(None)
        }
    }
}

async fn serve_one(client: Arc<Client>, allowed_hosts: Arc<[String]>, mut local: TcpStream) -> std::io::Result<()> {
    let Some(target) = handshake(&mut local, &allowed_hosts).await? else { return Ok(()) };
    // A name, never resolved here: arti sends a web name to an exit relay and an onion name to its service.
    let mut remote = match client.connect((target.host.as_str(), target.port)).await {
        Ok(stream) => stream,
        Err(e) => {
            tracing::info!("tor: could not reach the requested host: {e}");
            return reply(&mut local, Reply::HostUnreachable).await;
        }
    };
    reply(&mut local, Reply::Succeeded).await?;
    tokio::io::copy_bidirectional(&mut local, &mut remote).await?;
    Ok(())
}

/// Opens the SOCKS port on 127.0.0.1 (a free port) and serves it in the background. Besides
/// `.onion` services it reaches the `allowed_hosts` names (lowercase, checked by `valid_host_name`).
pub async fn listen(client: Arc<Client>, allowed_hosts: Vec<String>) -> anyhow::Result<SocketAddr> {
    let allowed_hosts: Arc<[String]> = allowed_hosts.into();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.context("tor socks port")?;
    let address = listener.local_addr()?;
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { continue };
            let client = client.clone();
            let allowed_hosts = allowed_hosts.clone();
            tokio::spawn(async move {
                if let Err(e) = serve_one(client, allowed_hosts, stream).await {
                    tracing::debug!("tor: socks connection ended: {e}");
                }
            });
        }
    });
    Ok(address)
}

/// `tor-proxy` mode: bootstrap, print `{"socks":"127.0.0.1:<port>"}` on stdout, serve until stdin
/// closes. A failed bootstrap prints `{"error":"…"}` and returns the error.
pub async fn run(dir: &Path, bridging: Option<&Bridging>, allowed_hosts: Vec<String>) -> anyhow::Result<()> {
    let started = async {
        let client = bootstrap(dir, bridging).await?;
        listen(client, allowed_hosts).await
    };
    let mut stdout = tokio::io::stdout();
    match started.await {
        Ok(address) => {
            let line = serde_json::json!({ "socks": address.to_string() }).to_string();
            stdout.write_all(format!("{line}\n").as_bytes()).await?;
            stdout.flush().await?;
        }
        Err(e) => {
            let line = serde_json::json!({ "error": format!("{e:#}") }).to_string();
            stdout.write_all(format!("{line}\n").as_bytes()).await?;
            stdout.flush().await?;
            return Err(e);
        }
    }
    // The app closes our stdin when it no longer needs Tor.
    let mut sink = Vec::new();
    let _ = tokio::io::stdin().read_to_end(&mut sink).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the app lists in these tests.
    fn listed() -> Vec<String> {
        vec!["builds.example.org".into(), "sites.example.net".into()]
    }

    async fn ask_with(request: &[u8], allowed_hosts: &[String]) -> (Option<Target>, Vec<u8>) {
        let (mut client, mut server) = tokio::io::duplex(1024);
        client.write_all(request).await.unwrap();
        let target = handshake(&mut server, allowed_hosts).await.unwrap();
        drop(server);
        let mut answer = Vec::new();
        client.read_to_end(&mut answer).await.unwrap();
        (target, answer)
    }

    async fn ask(request: &[u8]) -> (Option<Target>, Vec<u8>) {
        ask_with(request, &listed()).await
    }

    fn connect_name(name: &str, port: u16) -> Vec<u8> {
        let mut bytes = vec![0x05, 0x01, 0x00, 0x05, 0x01, 0x00, 0x03, name.len() as u8];
        bytes.extend_from_slice(name.as_bytes());
        bytes.extend_from_slice(&port.to_be_bytes());
        bytes
    }

    #[tokio::test]
    async fn accepts_an_onion_name_and_leaves_the_reply_to_the_connect() {
        let (target, answer) = ask(&connect_name("abcdefgh.ONION", 80)).await;
        assert_eq!(target, Some(Target { host: "abcdefgh.ONION".into(), port: 80 }));
        assert_eq!(answer, [0x05, 0x00]);
    }

    #[tokio::test]
    async fn accepts_a_listed_name_in_any_case_and_passes_it_on_as_a_name() {
        for name in ["builds.example.org", "Builds.EXAMPLE.org", "sites.example.net"] {
            let (target, answer) = ask(&connect_name(name, 443)).await;
            assert_eq!(target, Some(Target { host: name.into(), port: 443 }), "{name}");
            assert_eq!(answer, [0x05, 0x00], "{name}");
        }
    }

    #[tokio::test]
    async fn refuses_names_that_are_neither_listed_nor_onion_services() {
        for name in ["example.com", "example.org", "builds.example.org.", "x.builds.example.org", ".onion", "onion", "x.onion.example.com"] {
            let (target, answer) = ask(&connect_name(name, 443)).await;
            assert_eq!(target, None, "{name}");
            assert_eq!(answer[2..4], [0x05, Reply::NotAllowed as u8], "{name}");
        }
        let (target, _) = ask_with(&connect_name("builds.example.org", 443), &[]).await;
        assert_eq!(target, None, "nothing listed, only onion services");
    }

    #[tokio::test]
    async fn refuses_ip_addresses_so_nothing_was_resolved_locally() {
        let v4 = [0x05, 0x01, 0x00, 0x05, 0x01, 0x00, 0x01, 1, 2, 3, 4, 0, 80];
        let (target, answer) = ask(&v4).await;
        assert_eq!(target, None);
        assert_eq!(answer[2..4], [0x05, Reply::NotAllowed as u8]);

        let mut v6 = vec![0x05, 0x01, 0x00, 0x05, 0x01, 0x00, 0x04];
        v6.extend_from_slice(&[0u8; 16]);
        v6.extend_from_slice(&[0, 80]);
        let (target, answer) = ask(&v6).await;
        assert_eq!(target, None);
        assert_eq!(answer[2..4], [0x05, Reply::NotAllowed as u8]);
    }

    #[tokio::test]
    async fn refuses_a_name_that_reads_as_an_ip_address_even_when_listed() {
        let wrongly_listed: Vec<String> = ["1.2.3.4", "::1", "10.1", "0x7f.1"].map(String::from).into();
        for name in wrongly_listed.iter().map(String::as_str).chain(["127.0.0.1", "2001:db8::1"]) {
            let (target, answer) = ask_with(&connect_name(name, 80), &wrongly_listed).await;
            assert_eq!(target, None, "{name}");
            assert_eq!(answer[2..4], [0x05, Reply::NotAllowed as u8], "{name}");
        }
    }

    #[test]
    fn host_names_for_the_list_are_plain_dns_names() {
        for good in ["builds.example.org", "a-b.example", "localhost2", "x1.y2.z3"] {
            assert!(valid_host_name(good), "{good}");
        }
        for bad in ["", ".", "a..b", "example.org.", "-a.example", "a-.example", "a_b.example", "a b", "1.2.3.4", "::1", "[::1]", "10.1", "0x7f.1", "host:80", "a".repeat(64).as_str()] {
            assert!(!valid_host_name(bad), "{bad}");
        }
    }

    #[tokio::test]
    async fn refuses_a_login_only_client_and_commands_other_than_connect() {
        let (target, answer) = ask(&[0x05, 0x01, 0x02]).await;
        assert_eq!(target, None);
        assert_eq!(answer, [0x05, 0xFF]);

        let bind = [0x05, 0x01, 0x00, 0x05, 0x02, 0x00, 0x03, 1, b'a', 0, 80];
        let (target, answer) = ask(&bind).await;
        assert_eq!(target, None);
        assert_eq!(answer[2..4], [0x05, Reply::CommandNotSupported as u8]);
    }
}
