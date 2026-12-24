//! Reads requests, runs them against the engine, writes answers and events.

use std::{
    collections::HashMap,
    sync::{Arc, Weak},
};

use parking_lot::Mutex;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    task::AbortHandle,
};

use crate::{
    dns::{ANSWER_TIMEOUT, Answer, AppResolver},
    engine::{Config, Engine},
    protocol::{
        Command, ErrorBody, ErrorCode, Event, Hello, Outgoing, PROTOCOL_VERSION, Request, Response, parse_request,
    },
};

type Pending = Arc<Mutex<HashMap<u64, AbortHandle>>>;

/// Serves the protocol until `input` ends or a `shutdown` request arrives. Every pending write
/// is flushed before this returns.
pub async fn serve<R, W>(config: Config, input: R, output: W) -> anyhow::Result<()>
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let (out_tx, out_rx) = unbounded_channel::<Outgoing>();
    let writer = tokio::spawn(write_lines(output, out_rx));

    let (event_tx, mut event_rx) = unbounded_channel::<Event>();
    let forward = out_tx.clone();
    tokio::spawn(async move {
        while let Some(event) = event_rx.recv().await {
            if forward.send(Outgoing::Event(event)).is_err() {
                break;
            }
        }
    });

    // Before the engine: librqbit looks names up while it starts (DHT bootstrap), and the input
    // is read from now on so the app's `resolved` gets through meanwhile.
    let resolver = AppResolver::new(event_tx.clone(), ANSWER_TIMEOUT);
    resolver.install();
    let (request_tx, mut requests) = unbounded_channel::<Request>();
    let reader = tokio::spawn(read_requests(input, request_tx, out_tx.clone(), Arc::downgrade(&resolver)));

    let engine = match Engine::start(config, event_tx).await {
        Ok(engine) => engine,
        Err(e) => {
            reader.abort();
            return Err(e);
        }
    };

    let pending: Pending = Arc::default();
    // Ends when the app closed our stdin (or died): stop quietly, files stay as they are.
    while let Some(request) = requests.recv().await {
        if matches!(request.command, Command::Shutdown) {
            let _ = out_tx.send(Outgoing::Response(Response::success(request.id, serde_json::json!({}))));
            break;
        }
        dispatch(&engine, request, &out_tx, &pending);
    }

    engine.shutdown().await;
    drop(out_tx);
    // The reader stops on its own after `shutdown` or at the end of the input.
    let _ = reader.await;
    // The event forwarder holds a sender too; it ends once the engine and the resolver (which
    // hold its source) are gone. librqbit's hook only holds the resolver weakly.
    drop(engine);
    drop(resolver);
    let _ = writer.await;
    Ok(())
}

/// Reads the input from the start, while the engine starts too: answers `resolved` and bad lines
/// itself, hands every other request on. Stops after `shutdown`, so no read is left waiting on stdin.
async fn read_requests<R: AsyncRead + Unpin>(
    input: R,
    requests: UnboundedSender<Request>,
    out: UnboundedSender<Outgoing>,
    resolver: Weak<AppResolver>,
) {
    let mut lines = BufReader::new(input).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        let request = match parse_request(&line) {
            Ok(request) => request,
            Err(response) => {
                let _ = out.send(Outgoing::Response(response));
                continue;
            }
        };
        match request.command {
            Command::Resolved { query, addresses, error } => {
                if let Some(resolver) = resolver.upgrade() {
                    resolver.answer(query, Answer::from_wire(&addresses, error));
                }
                let _ = out.send(Outgoing::Response(Response::success(request.id, serde_json::json!({}))));
            }
            command => {
                let shutdown = matches!(command, Command::Shutdown);
                if requests.send(Request { id: request.id, command }).is_err() || shutdown {
                    break;
                }
            }
        }
    }
}

async fn write_lines<W: AsyncWrite + Unpin>(mut output: W, mut rx: UnboundedReceiver<Outgoing>) {
    while let Some(message) = rx.recv().await {
        let mut line = message.to_line();
        line.push('\n');
        if output.write_all(line.as_bytes()).await.is_err() || output.flush().await.is_err() {
            break;
        }
    }
}

fn dispatch(engine: &Arc<Engine>, request: Request, out: &UnboundedSender<Outgoing>, pending: &Pending) {
    let id = request.id;
    match request.command {
        Command::Cancel { target } => {
            let aborted = pending.lock().remove(&target).map(|h| h.abort()).is_some();
            if aborted {
                let _ = out.send(Outgoing::Response(Response::failure(target, ErrorBody::new(ErrorCode::Cancelled, "cancelled"))));
            }
            let _ = out.send(Outgoing::Response(Response::success(id, serde_json::json!({ "cancelled": aborted }))));
        }
        command => {
            let engine = engine.clone();
            let out = out.clone();
            let pending_done = pending.clone();
            let task = tokio::spawn(async move {
                let response = match run(&engine, command).await {
                    Ok(value) => Response::success(id, value),
                    Err(error) => Response::failure(id, error),
                };
                pending_done.lock().remove(&id);
                let _ = out.send(Outgoing::Response(response));
            });
            pending.lock().insert(id, task.abort_handle());
        }
    }
}

fn value<T: serde::Serialize>(v: T) -> Result<serde_json::Value, ErrorBody> {
    serde_json::to_value(v).map_err(|e| ErrorBody::new(ErrorCode::Internal, e.to_string()))
}

async fn run(engine: &Engine, command: Command) -> Result<serde_json::Value, ErrorBody> {
    let ok = || Ok(serde_json::json!({}));
    match command {
        Command::Hello => value(&Hello { protocol: PROTOCOL_VERSION, version: env!("CARGO_PKG_VERSION"), listen_port: engine.listen_port() }),
        Command::Add(args) => value(&engine.add(*args).await?),
        Command::List => value(&engine.list()),
        Command::Status { infohash } => value(&engine.status(&infohash)?),
        Command::Pause { infohash } => engine.pause(&infohash).await.and_then(|_| ok()),
        Command::Resume { infohash } => engine.resume(&infohash).await.and_then(|_| ok()),
        Command::Remove { infohash, delete_files } => engine.remove(&infohash, delete_files).await.and_then(|_| ok()),
        Command::Relocate { infohash, files } => engine.relocate(&infohash, &files).and_then(|_| ok()),
        Command::SetLimits { infohash, limits } => engine.set_limits(&infohash, limits).and_then(|_| ok()),
        Command::ReadHead { infohash, file_index, bytes, path } => {
            let written = engine.read_head(&infohash, file_index, bytes, &path).await?;
            Ok(serde_json::json!({ "bytes": written }))
        }
        Command::Cancel { .. } | Command::Resolved { .. } | Command::Shutdown => unreachable!("handled before dispatch"),
    }
}
