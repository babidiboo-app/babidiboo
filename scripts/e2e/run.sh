#!/usr/bin/env bash
# Runs one e2e scenario against the built app, inside the Mullvad-only namespace (netns.sh), on a
# virtual screen with its own D-Bus, with a fresh profile in a new run folder:
#   ~/.local/share/babidiboo-e2e/runs/<timestamp>/  report.json, main.log, stdout.log, driver.log,
#                                                   netns.json, shots/, home/ (the profile), media/
#
#   BABI_E2E_SOCKS=<ip:port> scripts/e2e/run.sh scripts/e2e/scenarios/smoke.mjs [--method debrid|torrent]
#   BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/smoke.mjs   # AllDebrid only, own line
#
# BABI_E2E_VPN=0: no namespace, the computer's own line (real speeds for AllDebrid, searches, pages
# and YouTube). Refused with --method torrent: direct torrents only ever run through Mullvad. Still
# a private PID namespace and /tmp, an isolated HOME and BABIDIBOO_NO_WEB_DOOR=1.
#
# Env: BABI_E2E_SOCKS (required unless BABI_E2E_VPN=0), BABI_E2E_VPN (1), BABI_E2E_HOME
# (~/.local/share/babidiboo-e2e), BABI_E2E_TIMEOUT (seconds, default 1800), BABI_E2E_SKIP_BUILD=1
# (use out/ as it is), BABI_E2E_PACE_MS (3000).
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
E2E_HOME=${BABI_E2E_HOME:-$HOME/.local/share/babidiboo-e2e}
HELPER="$ROOT/resources/bin/babidiboo-torrent-linux-x64"

die() {
  echo "e2e: $*" >&2
  exit 1
}

[[ $# -ge 1 && -f "$1" ]] || die "usage: BABI_E2E_SOCKS=<ip:port> $0 <scenario.mjs> [scenario args...]"
SCENARIO=$(realpath "$1")
shift
VPN=${BABI_E2E_VPN:-1}
[[ "$VPN" == 0 || "$VPN" == 1 ]] || die "BABI_E2E_VPN is 0 or 1"
if [[ "$VPN" == 0 ]]; then
  prev=
  for arg in "$@"; do
    [[ "$arg" == --method=torrent || ("$prev" == --method && "$arg" == torrent) ]] && die "BABI_E2E_VPN=0 refuses --method torrent: direct torrents run only through Mullvad"
    prev=$arg
  done
else
  [[ -n "${BABI_E2E_SOCKS:-}" ]] || die "set BABI_E2E_SOCKS to the Mullvad SOCKS5 proxy (ip:port), or BABI_E2E_VPN=0 for AllDebrid on the own line"
fi
for tool in node pnpm xvfb-run dbus-run-session timeout unshare; do command -v "$tool" >/dev/null || die "$tool is missing"; done
cd "$ROOT"

[[ -d node_modules/playwright-core ]] || pnpm install --frozen-lockfile
[[ -x node_modules/electron/dist/electron ]] || node node_modules/electron/install.js
if [[ "${BABI_E2E_SKIP_BUILD:-}" != 1 ]]; then
  if [[ ! -f out/main/index.js ]] || [[ -n "$(find src -newer out/main/index.js -type f -print -quit)" ]]; then
    echo "== pnpm build"
    pnpm build >/dev/null
  fi
  if [[ ! -x "$HELPER" ]]; then
    echo "== pnpm build:helper (torrent helper, first time only)"
    pnpm build:helper >/dev/null
  fi
fi
[[ -f out/main/index.js ]] || die "no build in out/ (pnpm build)"

RUN="$E2E_HOME/runs/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$RUN"
echo "== run folder: $RUN"

# A crashing Electron would drop a core file holding the whole environment: none.
ulimit -c 0
set +e
if [[ "$VPN" == 1 ]]; then
  WRAP=("$ROOT/scripts/e2e/netns.sh" --proof "$RUN/netns.json" --)
else
  # Own line, but still a PID namespace (nothing outlives the run) and a private /tmp (X and D-Bus sockets).
  WRAP=(unshare --user --map-root-user --mount --pid --fork --mount-proc --propagation private
    bash -c 'mount -t tmpfs -o mode=1777 tmpfs /tmp && exec "$@"' own-line env BABI_E2E_VPN=0)
fi
# A random display number: on the own line the runs share the computer's network namespace, where X
# also listens on an abstract socket named after the display. Two runs on the same number (xvfb-run -a
# only sees its own private /tmp) would talk to one X server, and lose their windows when it ends.
timeout --kill-after=20 "${BABI_E2E_TIMEOUT:-1800}" "${WRAP[@]}" \
  dbus-run-session -- xvfb-run -a -n $((200 + RANDOM % 600)) -s '-screen 0 1400x900x24' \
  node --disable-warning=ExperimentalWarning "$SCENARIO" --run-dir "$RUN" "$@" 2>&1 | tee "$RUN/driver.log"
STATUS=${PIPESTATUS[0]}
set -e

# The namespace has its own PID namespace, so nothing it started outlives it; prove it. Only this
# run's processes count (they carry its folder): other runs may be going on at the same time.
sleep 1
STRAYS=$(pgrep -af -- "$RUN" | grep -v "pgrep" || true)
if [[ -n "$STRAYS" ]]; then
  echo "e2e: stray processes left, killing them:" >&2
  echo "$STRAYS" >&2
  pkill -KILL -f -- "$RUN" || true
  STATUS=1
fi
echo "== exit $STATUS; run folder: $RUN"
exit "$STATUS"
