//! Every host name the helper looks up goes through `lookup`, librqbit's own lookups included
//! (the vendored crates call it through `librqbit_core::dns`, see Cargo.toml).
//!
//! - an IP literal (`93.158.213.92`, `2001:db8::1`, `[2001:db8::1]`) is used as it is;
//! - a local name (`localhost`, no dot, `.local`, `.lan`, ...) asks the system: the app's private
//!   DNS cannot know the local network's names;
//! - every other name is resolved by the app with its private DNS: a `resolve` event goes out, the
//!   app sends `resolved` back. No answer in time is an error: never the system resolver instead.

use std::{
    collections::HashMap,
    io,
    net::{IpAddr, SocketAddr},
    sync::{
        Arc, Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use parking_lot::Mutex;
use tokio::sync::{mpsc::UnboundedSender, oneshot};

use crate::protocol::Event;

/// How long a lookup waits for the app's `resolved`.
pub const ANSWER_TIMEOUT: Duration = Duration::from_secs(15);

/// Name suffixes that only exist on the local network.
const LOCAL_SUFFIXES: &[&str] = &["localhost", "local", "lan", "home", "internal", "intranet", "home.arpa"];

/// Who answers for a host name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// Already an address: nobody is asked.
    Literal(IpAddr),
    /// A name of the local network: the system resolver.
    Local,
    /// Everything else: the app's private DNS.
    App,
}

/// The resolver policy, in one place.
pub fn route(host: &str) -> Route {
    let bare = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return Route::Literal(ip);
    }
    let name = bare.trim_end_matches('.').to_ascii_lowercase();
    let local = !name.contains('.')
        || LOCAL_SUFFIXES
            .iter()
            .any(|suffix| name == *suffix || name.strip_suffix(suffix).is_some_and(|rest| rest.ends_with('.')));
    if local { Route::Local } else { Route::App }
}

/// The app's answer to one `resolve` event, as `resolved` carries it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Answer {
    pub addresses: Vec<IpAddr>,
    /// `"notFound"`: the name does not exist. Anything else: the private DNS servers cannot be reached.
    pub error: Option<String>,
}

impl Answer {
    fn into_addresses(self, host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
        match self.error.as_deref() {
            None if !self.addresses.is_empty() => {
                Ok(self.addresses.into_iter().map(|ip| SocketAddr::new(ip, port)).collect())
            }
            None | Some("notFound") => {
                Err(io::Error::new(io::ErrorKind::NotFound, format!("{host} does not exist (private DNS)")))
            }
            Some(_) => Err(io::Error::other(format!("cannot look up {host}: the private DNS servers cannot be reached"))),
        }
    }

    /// From the fields of `resolved`. Strings that are not IP addresses are skipped.
    pub fn from_wire(addresses: &[String], error: Option<String>) -> Self {
        let addresses = addresses
            .iter()
            .filter_map(|a| a.trim().trim_start_matches('[').trim_end_matches(']').parse().ok())
            .collect();
        Self { addresses, error }
    }
}

/// Lookups waiting for the app, keyed by the `query` number of their `resolve` event.
pub struct AppResolver {
    next_query: AtomicU64,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
    events: UnboundedSender<Event>,
    timeout: Duration,
}

impl AppResolver {
    pub fn new(events: UnboundedSender<Event>, timeout: Duration) -> Arc<Self> {
        Arc::new(Self { next_query: AtomicU64::new(1), waiting: Mutex::default(), events, timeout })
    }

    /// Makes this resolver the one librqbit uses. The hook holds it weakly: once the server drops
    /// it, lookups fail (and its event sender is released, so the output can close).
    pub fn install(self: &Arc<Self>) {
        let resolver = Arc::downgrade(self);
        librqbit_core::dns::set_resolver(Some(Arc::new(move |host: &str, port: u16| {
            let resolver = resolver.clone();
            let host = host.to_owned();
            Box::pin(async move { lookup(&resolver, &host, port).await }) as librqbit_core::dns::LookupFuture
        })));
    }

    /// Sends the `resolve` event for `host`; the receiver gets the app's answer.
    fn ask(&self, host: &str) -> io::Result<(u64, oneshot::Receiver<Answer>)> {
        let query = self.next_query.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().insert(query, tx);
        if self.events.send(Event::Resolve { query, host: host.to_owned() }).is_err() {
            self.waiting.lock().remove(&query);
            return Err(stopping(host));
        }
        Ok((query, rx))
    }

    /// The app's `resolved`. An unknown or expired query is ignored.
    pub fn answer(&self, query: u64, answer: Answer) {
        if let Some(tx) = self.waiting.lock().remove(&query) {
            let _ = tx.send(answer);
        }
    }
}

fn stopping(host: &str) -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, format!("cannot look up {host}: the helper is stopping"))
}

/// Addresses of `host` on `port`, following `route`.
pub async fn lookup(resolver: &Weak<AppResolver>, host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
    match route(host) {
        Route::Literal(ip) => Ok(vec![SocketAddr::new(ip, port)]),
        Route::Local => Ok(tokio::net::lookup_host((host, port)).await?.collect()),
        Route::App => {
            // The strong reference is not kept across the wait: dropping the server's copy must
            // end every waiting lookup at once.
            let (query, answer, timeout) = {
                let resolver = resolver.upgrade().ok_or_else(|| stopping(host))?;
                let (query, answer) = resolver.ask(host)?;
                (query, answer, resolver.timeout)
            };
            match tokio::time::timeout(timeout, answer).await {
                Ok(Ok(answer)) => answer.into_addresses(host, port),
                Ok(Err(_)) => Err(stopping(host)),
                Err(_) => {
                    if let Some(resolver) = resolver.upgrade() {
                        resolver.waiting.lock().remove(&query);
                    }
                    Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        format!("cannot look up {host}: the app's private DNS did not answer in {} s", timeout.as_secs()),
                    ))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc::unbounded_channel;

    #[test]
    fn route_follows_the_policy() {
        assert_eq!(route("93.158.213.92"), Route::Literal("93.158.213.92".parse().unwrap()));
        assert_eq!(route("2001:db8::1"), Route::Literal("2001:db8::1".parse().unwrap()));
        assert_eq!(route("[2001:db8::1]"), Route::Literal("2001:db8::1".parse().unwrap()));
        for local in ["localhost", "LOCALHOST.", "nas", "printer.local", "router.lan", "box.home", "db.internal", "x.intranet", "a.home.arpa", "app.localhost"] {
            assert_eq!(route(local), Route::Local, "{local}");
        }
        for public in ["tracker.opentrackr.org", "router.bittorrent.com", "example.com.", "lan.example.com", "homelan.org", "local.example", "xhome.arpa"] {
            assert_eq!(route(public), Route::App, "{public}");
        }
    }

    #[tokio::test]
    async fn the_librqbit_hook_passes_literals_through_and_splits_host_port() {
        use librqbit_core::dns::{lookup_host, lookup_host_port};
        assert_eq!(lookup_host("127.0.0.1", 5).await.unwrap(), vec!["127.0.0.1:5".parse().unwrap()]);
        assert_eq!(lookup_host("[::1]", 5).await.unwrap(), vec!["[::1]:5".parse().unwrap()]);
        assert_eq!(lookup_host_port("[::1]:7").await.unwrap(), vec!["[::1]:7".parse().unwrap()]);
        assert_eq!(lookup_host_port("nohostport").await.unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(lookup_host_port(":80").await.unwrap_err().kind(), io::ErrorKind::InvalidInput);
    }

    fn resolver(timeout: Duration) -> (Arc<AppResolver>, tokio::sync::mpsc::UnboundedReceiver<Event>) {
        let (tx, rx) = unbounded_channel();
        (AppResolver::new(tx, timeout), rx)
    }

    #[tokio::test]
    async fn literals_and_local_names_never_ask_the_app() {
        let (resolver, mut events) = resolver(ANSWER_TIMEOUT);
        let weak = Arc::downgrade(&resolver);
        assert_eq!(lookup(&weak, "[::1]", 6881).await.unwrap(), vec!["[::1]:6881".parse().unwrap()]);
        assert_eq!(lookup(&weak, "10.0.0.2", 80).await.unwrap(), vec!["10.0.0.2:80".parse().unwrap()]);
        let local = lookup(&weak, "localhost", 80).await.unwrap();
        assert!(local.iter().all(|a| a.ip().is_loopback() && a.port() == 80), "{local:?}");
        assert!(events.try_recv().is_err());
    }

    async fn ask_and_answer(answer: Answer) -> io::Result<Vec<SocketAddr>> {
        let (resolver, mut events) = resolver(ANSWER_TIMEOUT);
        let weak = Arc::downgrade(&resolver);
        let lookup = tokio::spawn(async move { lookup(&weak, "tracker.example.org", 1337).await });
        let Some(Event::Resolve { query, host }) = events.recv().await else { panic!("no resolve event") };
        assert_eq!(host, "tracker.example.org");
        resolver.answer(query, answer);
        lookup.await.unwrap()
    }

    #[tokio::test]
    async fn public_names_ask_the_app_and_map_its_answer() {
        let found = ask_and_answer(Answer { addresses: vec!["93.158.213.92".parse().unwrap(), "2001:db8::1".parse().unwrap()], error: None }).await;
        assert_eq!(found.unwrap(), vec!["93.158.213.92:1337".parse().unwrap(), "[2001:db8::1]:1337".parse().unwrap()]);

        let missing = ask_and_answer(Answer { addresses: vec![], error: Some("notFound".into()) }).await.unwrap_err();
        assert_eq!(missing.kind(), io::ErrorKind::NotFound);
        let empty = ask_and_answer(Answer::default()).await.unwrap_err();
        assert_eq!(empty.kind(), io::ErrorKind::NotFound);

        for error in ["unreachable", "somethingNew"] {
            let down = ask_and_answer(Answer { addresses: vec![], error: Some(error.into()) }).await.unwrap_err();
            assert_eq!(down.kind(), io::ErrorKind::Other);
            assert_eq!(crate::protocol::classify_message(&down.to_string()), crate::protocol::ErrorCode::Network);
        }
    }

    #[tokio::test]
    async fn no_answer_times_out_without_asking_the_system() {
        let (resolver, mut events) = resolver(Duration::from_millis(50));
        let weak = Arc::downgrade(&resolver);
        // The only thing that happens is the event, then a timeout: no system lookup instead.
        let error = lookup(&weak, "tracker.example.org", 80).await.unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        let Ok(Event::Resolve { query, .. }) = events.try_recv() else { panic!("no resolve event") };
        assert!(resolver.waiting.lock().is_empty(), "the expired query is forgotten");
        // A late answer is ignored.
        resolver.answer(query, Answer::default());
    }

    #[tokio::test]
    async fn dropping_the_resolver_ends_waiting_lookups() {
        let (resolver, mut events) = resolver(ANSWER_TIMEOUT);
        let weak = Arc::downgrade(&resolver);
        let lookup = tokio::spawn(async move { lookup(&weak, "tracker.example.org", 80).await });
        events.recv().await.unwrap();
        drop(resolver);
        let error = tokio::time::timeout(Duration::from_secs(5), lookup).await.unwrap().unwrap().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
    }
}
