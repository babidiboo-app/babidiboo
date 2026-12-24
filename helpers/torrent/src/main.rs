//! babidiboo torrent helper. Started by the app as a child process:
//!
//! ```text
//! babidiboo-torrent --state-dir <dir> [--listen-port <n>] [--offline]
//! babidiboo-torrent tor-proxy --state-dir <dir> [--bridges obfs4|snowflake --transport <lyrebird>] [--allow-host <name>]...
//! ```
//!
//! Torrent mode: protocol on stdin/stdout, see `protocol.rs`. `tor-proxy` mode: see `tor.rs`.
//! Logs go to stderr. Closing stdin stops either mode.

use std::{net::Ipv6Addr, path::PathBuf};

use babidiboo_torrent::{
    bridges::Bridges,
    engine::Config,
    server,
    tor::{self, Bridging},
};

struct Args {
    state_dir: PathBuf,
    listen_port: u16,
    offline: bool,
}

fn parse_args() -> Result<Args, String> {
    let mut state_dir = None;
    let mut listen_port = 51413;
    let mut offline = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--state-dir" => state_dir = Some(PathBuf::from(args.next().ok_or("--state-dir needs a folder")?)),
            "--listen-port" => {
                listen_port = args.next().ok_or("--listen-port needs a number")?.parse().map_err(|_| "--listen-port must be 0-65535")?
            }
            // Loopback only, no DHT, no port mapping: for tests and local runs.
            "--offline" => offline = true,
            other => return Err(format!("unknown argument {other}")),
        }
    }
    Ok(Args { state_dir: state_dir.ok_or("--state-dir is required")?, listen_port, offline })
}

const TOR_USAGE: &str =
    "usage: tor-proxy --state-dir <dir> [--bridges obfs4|snowflake --transport <path>] [--allow-host <dns name, not an IP address>]...";

/// `tor-proxy` arguments.
#[derive(Debug, PartialEq, Eq)]
struct TorArgs {
    dir: PathBuf,
    bridging: Option<Bridging>,
    /// Web host names reached through a Tor exit relay besides `.onion` services; lowercase.
    allowed_hosts: Vec<String>,
}

/// `tor-proxy` arguments (after the word itself): the state folder, the bridges when asked, and
/// each `--allow-host` name (repeatable; an exact DNS name, see `tor::valid_host_name`).
fn parse_tor_args(args: impl Iterator<Item = String>) -> Result<TorArgs, String> {
    let mut dir = None;
    let mut bridges = None;
    let mut transport = None;
    let mut allowed_hosts = Vec::new();
    let mut args = args;
    while let Some(arg) = args.next() {
        let value = args.next().ok_or(TOR_USAGE)?;
        match arg.as_str() {
            "--state-dir" => dir = Some(PathBuf::from(value)),
            "--bridges" => bridges = Some(Bridges::parse(&value).ok_or(TOR_USAGE)?),
            "--transport" => transport = Some(PathBuf::from(value)),
            "--allow-host" if tor::valid_host_name(&value) => allowed_hosts.push(value.to_ascii_lowercase()),
            _ => return Err(TOR_USAGE.into()),
        }
    }
    let bridging = match (bridges, transport) {
        (Some(bridges), Some(transport)) => Some(Bridging { bridges, transport }),
        (None, None) => None,
        _ => return Err(TOR_USAGE.into()),
    };
    Ok(TorArgs { dir: dir.ok_or(TOR_USAGE)?, bridging, allowed_hosts })
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "warn,babidiboo_torrent=info".into()))
        .init();

    let mut raw = std::env::args().skip(1).peekable();
    if raw.peek().map(String::as_str) == Some("tor-proxy") {
        let tor_args = match parse_tor_args(raw.skip(1)) {
            Ok(parsed) => parsed,
            Err(message) => {
                eprintln!("babidiboo-torrent: {message}");
                std::process::exit(2);
            }
        };
        if let Err(e) = tor::run(&tor_args.dir, tor_args.bridging.as_ref(), tor_args.allowed_hosts).await {
            eprintln!("babidiboo-torrent: {e:#}");
            std::process::exit(1);
        }
        return;
    }

    let args = match parse_args() {
        Ok(args) => args,
        Err(message) => {
            eprintln!("babidiboo-torrent: {message}");
            std::process::exit(2);
        }
    };
    let config = if args.offline {
        Config::offline(args.state_dir)
    } else {
        Config {
            state_dir: args.state_dir,
            listen: Some((Ipv6Addr::UNSPECIFIED, args.listen_port).into()),
            dht: true,
            upnp: true,
            local_discovery: true,
        }
    };
    if let Err(e) = server::serve(config, tokio::io::stdin(), tokio::io::stdout()).await {
        eprintln!("babidiboo-torrent: {e:#}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::{TorArgs, parse_tor_args};
    use babidiboo_torrent::{bridges::Bridges, tor::Bridging};
    use std::path::PathBuf;

    fn tor_args(line: &str) -> Result<TorArgs, String> {
        parse_tor_args(line.split(' ').map(String::from))
    }

    #[test]
    fn tor_proxy_takes_a_state_dir_and_optional_bridges() {
        assert_eq!(tor_args("--state-dir /d"), Ok(TorArgs { dir: PathBuf::from("/d"), bridging: None, allowed_hosts: vec![] }));
        assert_eq!(
            tor_args("--state-dir /d --bridges snowflake --transport /bin/lyrebird"),
            Ok(TorArgs {
                dir: PathBuf::from("/d"),
                bridging: Some(Bridging { bridges: Bridges::Snowflake, transport: PathBuf::from("/bin/lyrebird") }),
                allowed_hosts: vec![],
            })
        );
        for bad in ["", "--state-dir", "--bridges obfs4 --transport /t", "--state-dir /d --bridges obfs4", "--state-dir /d --bridges meek --transport /t", "--state-dir /d --other x"] {
            assert!(tor_args(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn tor_proxy_takes_repeated_allowed_host_names_in_lowercase() {
        assert_eq!(
            tor_args("--allow-host Builds.Example.ORG --state-dir /d --allow-host sites.example.net"),
            Ok(TorArgs { dir: PathBuf::from("/d"), bridging: None, allowed_hosts: vec!["builds.example.org".into(), "sites.example.net".into()] })
        );
        for bad in ["127.0.0.1", "::1", "[::1]", "10.1", "0x7f.1", "example.org.", "a..b", "-a.example", "a_b.example", "host:443", "https://example.org", ""] {
            assert!(tor_args(&format!("--state-dir /d --allow-host {bad}")).is_err(), "{bad}");
        }
        assert!(tor_args("--state-dir /d --allow-host").is_err());
    }
}
