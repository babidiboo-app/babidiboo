# Real-use runs (e2e harness)

Drives the built app like a person (search, open pages, download) with a fresh profile, on a virtual screen, inside a network namespace whose **only** way out is a Mullvad SOCKS5 proxy. Each run leaves a report with per-step timings, the app's `main.log` and screenshots. Linux only.

```sh
BABI_E2E_SOCKS=<ip:port> scripts/e2e/run.sh scripts/e2e/scenarios/smoke.mjs                  # AllDebrid profile
BABI_E2E_SOCKS=<ip:port> scripts/e2e/run.sh scripts/e2e/scenarios/smoke.mjs --method torrent # direct torrents
BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/smoke.mjs                            # AllDebrid, own line
BABI_E2E_SOCKS=<ip:port> scripts/e2e/run.sh scripts/e2e/scenarios/books.mjs                  # a book, a comic and a manga: search, pages, one public-domain book downloaded, as text and as an audiobook
BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/book-comics.mjs                      # a free comic from Interactive, a free manga through "Whole series", and Auto's last audiobook step in the smallest window
BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/search-timing.mjs --query "Amélie" --query "Inception" # search + details timings, each TMDB request listed; downloads nothing
BABI_E2E_TIMEOUT=7200 BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/music-playlist-job.mjs # a pasted playlist matched in the background, across a restart; about an hour
```

`BABI_E2E_SOCKS` is the Mullvad SOCKS5 proxy (`ip:port`). Pass it at run time only: this repository is public, so no proxy address, key or account goes into a file here.

`BABI_E2E_VPN=0` runs without the namespace, on the computer's own line: the real speeds of AllDebrid, searches, pages and YouTube (the Mullvad proxy caps near 2.5 MB/s, and its shared exit IP draws extra MusicBrainz 503s). It is for AllDebrid profiles only: `run.sh` refuses `--method torrent`, and `lib.mjs` refuses any method but `debrid`, so the seeded profile downloads through AllDebrid and the torrent engine never starts a direct torrent. Direct torrents always run in the namespace, behind the Mullvad check. The run still gets its own PID namespace and `/tmp` (`unshare`), an isolated `HOME`, `BABIDIBOO_NO_WEB_DOOR=1` and the virtual screen; the report says `"vpn": false` and has no `netns.json`.
Several runs can share one computer: each starts its own virtual screen on a random X display (200–799), since own-line runs share one network namespace, where X also listens on a socket named after the display.

## Prerequisites

- `pasta` (package `passt`), `unshare` (util-linux), `ip` (iproute2), `curl` with HTTP/3, `unzip`, `sha256sum`
- `xvfb-run`, `dbus-run-session`, `ffprobe`, `node`, `pnpm`
- `pnpm install`; if `node_modules/electron/dist/electron` is missing, `node node_modules/electron/install.js` (run.sh does both when needed)
- tun2socks: fetched on first use (pinned version, checked against a pinned SHA-256) into `~/.local/share/babidiboo-e2e/bin/`
- the torrent helper: `run.sh` runs `pnpm build:helper` once when `resources/bin/babidiboo-torrent-linux-x64` is missing (needs Rust), and `pnpm build` whenever `src/` is newer than `out/`

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `BABI_E2E_SOCKS` | (required unless `BABI_E2E_VPN=0`) | Mullvad SOCKS5 proxy, `ip:port` |
| `BABI_E2E_VPN` | `1` | `0`: own line, AllDebrid only (above) |
| `BABI_E2E_DNS` | `9.9.9.9` | resolver asked over UDP through the tunnel |
| `BABI_E2E_HOME` | `~/.local/share/babidiboo-e2e` | tun2socks and the run folders |
| `BABI_E2E_TIMEOUT` | `1800` | seconds before the whole run is killed |
| `BABI_E2E_SKIP_BUILD` | unset | `1`: use `out/` as it is |
| `BABI_E2E_PACE_MS` | `3000` | pause of `session.pace()` between actions |
| `TUN2SOCKS` | `$BABI_E2E_HOME/bin/tun2socks` | another tun2socks binary |

## A run folder

`$BABI_E2E_HOME/runs/<YYYYmmdd-HHMMSS>/`:

- `report.json`: steps (label, ok, ms, detail or error, failure screenshot), renderer console errors, page errors, failed loads (`httpErrors`, status and URL without query), main.log WARN/ERROR lines, checked media, AllDebrid torrents removed
- `main.log`: the app's log (already redacted by the app); `stdout.log`: the app's stdout/stderr; `driver.log`: everything the run printed
- `netns.json`: the Mullvad proof (below) and the namespace's route table
- `shots/`: screenshots; `home/`: the profile (`home/.config/babidiboo`); `media/`: download folders (emptied at the end)

## The namespace (`netns.sh`)

`netns.sh -- <command>` runs a command where nothing can reach the home line:

- `pasta` gives a user + network namespace a copy of the host's address and gateway, with no port forwarding. Inside, `unshare` adds a mount and PID namespace: when the command ends, every process it started dies with it, and `/tmp` is private.
- The route table keeps only the gateway and the proxy (`/32` each); the default route is `tun0`, served by tun2socks, which sends every TCP connection and UDP datagram to `socks5://$BABI_E2E_SOCKS`. IPv6 is removed.
- Names: `resolv.conf` points at `$BABI_E2E_DNS`, asked over UDP, which tun2socks relays through the proxy, so lookups ride the tunnel too. Not over TCP (`use-vc`): since 2026-10-26 the Mullvad exit closes TCP connections to port 53 without answering, for every resolver tried, while UDP lookups through the same proxy are answered. No AAAA queries; the systemd-resolved socket is hidden; `/etc/hosts` maps the builds web host to `127.0.0.1` and `::1`, so it is never contacted directly.
- Before the command starts: a plain request (no proxy flags) to `https://am.i.mullvad.net/json` must answer `"mullvad_exit_ip":true`, or nothing is launched. Then an HTTP/3 (UDP) request to `https://www.cloudflare.com/cdn-cgi/trace` must come back from the same Mullvad address, or the run stops; no answer at all means the proxy drops UDP (reported, not fatal).
- `--proof <file>` writes both results and the routes as JSON. Inside, `BABI_E2E_NETNS=1` is set; `lib.mjs` refuses to start the app without it.

### UDP

The Mullvad SOCKS5 proxy relays UDP (`UDP ASSOCIATE`): an HTTP/3 request from inside the namespace leaves from the same Mullvad exit as TCP. So the torrent helper's DHT, uTP and `udp://` trackers go through Mullvad too, not the home line. (With a SOCKS proxy set inside the app instead, the app turns DHT and uTP off and drops `udp://` trackers; in the namespace no in-app proxy is set.) A proxy without UDP support would leave those datagrams nowhere to go: tun2socks is the only route.

## The app in a run

`lib.mjs` starts the built app (`out/`) with Playwright's Electron driver: a fresh `HOME` and XDG folders in the run folder, `BABIDIBOO_NO_WEB_DOOR=1`, `BABIDIBOO_NO_BUILDS=1` (no builds service by any route, so no updates or recommended-sites refresh and no Tor start), X11 on the virtual screen (`xvfb-run`), a private D-Bus (`dbus-run-session`), `--password-store=basic` (no desktop keyring), core dumps off. The first-run wizard is answered over IPC like the wizard does: English, folders under `media/`, the download method, recommended sites on. For `debrid` the AllDebrid key is read from `~/.config/babidiboo-test/alldebrid.key` (mode 600), checked with `debrid.checkKey`, and stored with `settings.setSecret`; it is never printed or logged.

## Writing a scenario

A scenario is a Node module in `scenarios/`, run by `run.sh` with `--run-dir <folder>` plus its own arguments:

```js
import { parseArgs } from 'node:util'
import { startSession } from '../lib.mjs'

const { values: opts } = parseArgs({ options: { 'run-dir': { type: 'string' }, method: { type: 'string', default: 'debrid' } } })
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'my-scenario' })
try {
  await session.pace()
  await session.step('movie search', () => session.search('movies', 'Some film'))
  await session.step('details', () => session.openResult(/some film/i))
  await session.step('auto download', () => session.autoDownload())
  await session.step('finished', () => session.waitDownload(/some film/i, { timeoutMs: 30 * 60_000 }))
  await session.step('media is readable', () => session.verifyAndDeleteMedia())
} catch {
  // step() recorded it.
} finally {
  process.exitCode = (await session.finish()).ok ? 0 : 1
}
```

The session (`startSession`) gives:

- `step(label, fn, { soft })`: timed step; a failure takes a screenshot and is rethrown unless `soft`. What `fn` returns lands in the report.
- `call(method, payload)`: an IPC call as the screens make it (`downloads.list`, `settings.get`…).
- `tab(name)`, `search(tab, query)`, `settle()`: navigate, search, wait until no loading line is left; they return `{ title, rows }` or `{ alert }` (the error the screen shows).
- `openResult(regex)`, `openArtist()`, `autoDownload()`, `waitDownload(regex, { states, timeoutMs })`.
- `verifyAndDeleteMedia()`: size and `ffprobe` of every downloaded file, recorded, then deleted.
- `newestList()`, `waitListChecked(id, { timeoutMs, onList })`: the newest music list main keeps (`lists.all`), and waiting until the catalog was asked about each of its lines (`lists.get`).
- `restart()`: quits the app and starts it again on the same profile, folders and network; returns the new window.
- `screenshot(label)`, `pace()`, `mainLog()`, `finish()`; `page` and `app` are the Playwright objects of the app now running (read them from the session after a `restart()`).

`finish()` closes the app, checks and deletes leftover media, deletes from AllDebrid every torrent the run's profile added and did not remove itself (the app keeps finished ones for a month), and writes the report.

## Rules for runs

- Only through `run.sh` (or `netns.sh`); never the app straight on the home line outside `BABI_E2E_VPN=0`, never the real profile.
- One request at a time per outside service, a few seconds between actions (`pace()`), back off on 429/503.
- A site's "I am human" check (Cloudflare) has not passed in a run, even with a person ticking the box: ExT failed three times under Playwright, then passed in 20 seconds with the same build started without it. The debugging connection is the likely cause. A check that fails here is not proof of a fault in the app; to test a check, or what comes after it, start the app without Playwright, on a run folder's profile.
- Real downloads only through AllDebrid (with or without the namespace), or direct torrents inside the namespace. Delete the media after checking it; nothing stays on the AllDebrid account.
- Nothing may outlive a run. `run.sh` looks for processes carrying the run folder, kills them and exits 1 if it finds any; it leaves other runs going on at the same time alone.
