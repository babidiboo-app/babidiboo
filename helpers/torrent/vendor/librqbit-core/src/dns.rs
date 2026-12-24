// babidiboo: this whole module is added. Every host name librqbit looks up (UDP trackers, DHT
// bootstrap nodes, the HTTP client of trackers and UPnP) goes through `lookup_host`, so the program
// embedding librqbit decides how names are resolved. Without `set_resolver` it is the system
// resolver, exactly like upstream.

use std::{
    future::Future,
    io,
    net::{IpAddr, SocketAddr},
    pin::Pin,
    sync::{Arc, RwLock},
};

pub type LookupFuture = Pin<Box<dyn Future<Output = io::Result<Vec<SocketAddr>>> + Send>>;

/// Gets a host name (never an IP literal, never bracketed) and a port.
pub type Resolver = Arc<dyn Fn(&str, u16) -> LookupFuture + Send + Sync>;

static RESOLVER: RwLock<Option<Resolver>> = RwLock::new(None);

/// Replaces the process-wide resolver; `None` restores the system resolver.
pub fn set_resolver(resolver: Option<Resolver>) {
    *RESOLVER.write().unwrap_or_else(|e| e.into_inner()) = resolver;
}

/// Addresses of `host` (a name or an IP literal, IPv6 with or without brackets) on `port`.
/// IP literals are returned as they are, without asking anyone.
pub async fn lookup_host(host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
    let bare = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, port)]);
    }
    let resolver = RESOLVER.read().unwrap_or_else(|e| e.into_inner()).clone();
    match resolver {
        Some(resolver) => resolver(bare, port).await,
        None => Ok(tokio::net::lookup_host((bare, port)).await?.collect()),
    }
}

/// Same as `lookup_host` for a `host:port` string (`[v6]:port` for IPv6).
pub async fn lookup_host_port(address: &str) -> io::Result<Vec<SocketAddr>> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, format!("{address:?} is not host:port"));
    let (host, port) = address.rsplit_once(':').ok_or_else(invalid)?;
    let port = port.parse::<u16>().map_err(|_| invalid())?;
    if host.is_empty() {
        return Err(invalid());
    }
    lookup_host(host, port).await
}

/// The same resolver for reqwest clients (`ClientBuilder::dns_resolver`).
#[derive(Debug, Clone, Copy, Default)]
pub struct ReqwestResolver;

impl reqwest::dns::Resolve for ReqwestResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            // reqwest puts the URL's port (or the scheme's default) over port 0.
            let addrs = lookup_host(&host, 0).await?;
            Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}
