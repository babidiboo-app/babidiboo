#!/usr/bin/env bash
# Runs one command in a throwaway network namespace whose ONLY way out is a SOCKS5 proxy that must
# be a Mullvad exit (no root needed: pasta + unshare + tun2socks). Used by scripts/e2e/run.sh, so
# everything the app under test does (Electron, the torrent helper, Tor, yt-dlp) leaves through
# Mullvad and nothing through the computer's own line.
#
# Inside the namespace:
#   - the default route is a tun device served by tun2socks → socks5://$BABI_E2E_SOCKS; the only
#     other route is a /32 to the proxy itself; no IPv6 at all;
#   - names are asked over UDP to $BABI_E2E_DNS; tun2socks relays the datagrams through the proxy
#     (UDP ASSOCIATE), so the lookups ride the same tunnel. Not over TCP: since 2026-10-26 the
#     Mullvad exit closes TCP connections to port 53 unanswered;
#   - its own PID namespace and /tmp: when the command ends, every process it started dies with it
#     and no X or D-Bus socket is left behind;
#   - before the command starts, https://am.i.mullvad.net/json, asked plainly (no proxy flags), must
#     answer "mullvad_exit_ip":true, else nothing starts (exit 3).
# UDP: tun2socks relays UDP through SOCKS5 UDP ASSOCIATE. A proxy without it gets no UDP out at all;
# the datagrams are dropped in the namespace, never sent another way (see "UDP" in scripts/e2e/README.md).
#
#   BABI_E2E_SOCKS=<ip:port> scripts/e2e/netns.sh [--proof <file.json>] -- <command> [args...]
#
# Env: BABI_E2E_SOCKS (required), BABI_E2E_DNS (default 9.9.9.9), BABI_E2E_HOME (default
# ~/.local/share/babidiboo-e2e), TUN2SOCKS (default $BABI_E2E_HOME/bin/tun2socks, fetched on first use).
set -euo pipefail

SELF=$(realpath "${BASH_SOURCE[0]}")
TUN2SOCKS_VERSION=v2.7.0
TUN2SOCKS_SHA256=a612baa287a3b6de6221f74fd02b442a50888508227ecf51e1288a5ccbb77381

die() {
  echo "netns: $*" >&2
  exit 1
}

if [[ "${1:-}" != --inside ]]; then
  [[ "$(uname -s)" == Linux ]] || die "runs on Linux only"
  PROOF=
  if [[ "${1:-}" == --proof ]]; then
    PROOF=$(realpath -m "${2:?--proof needs a file}")
    shift 2
  fi
  [[ "${1:-}" == -- ]] && shift
  [[ $# -gt 0 ]] || die "usage: BABI_E2E_SOCKS=<ip:port> $0 [--proof file.json] -- <command> [args...]"
  SOCKS=${BABI_E2E_SOCKS:-}
  [[ "$SOCKS" =~ ^[0-9.]+:[0-9]+$ ]] || die "set BABI_E2E_SOCKS to the Mullvad SOCKS5 proxy as ip:port"
  DNS=${BABI_E2E_DNS:-9.9.9.9}
  [[ "$DNS" =~ ^[0-9.]+$ ]] || die "BABI_E2E_DNS must be an IPv4 address"
  E2E_HOME=${BABI_E2E_HOME:-$HOME/.local/share/babidiboo-e2e}
  for tool in pasta unshare ip curl; do command -v "$tool" >/dev/null || die "$tool is missing"; done
  TUN2SOCKS=${TUN2SOCKS:-$E2E_HOME/bin/tun2socks}
  if [[ ! -x "$TUN2SOCKS" ]]; then
    echo "== fetching tun2socks $TUN2SOCKS_VERSION into $(dirname "$TUN2SOCKS")"
    mkdir -p "$(dirname "$TUN2SOCKS")"
    zip=$(mktemp)
    curl -fsSL -m 120 -o "$zip" "https://github.com/xjasonlyu/tun2socks/releases/download/$TUN2SOCKS_VERSION/tun2socks-linux-amd64.zip"
    echo "$TUN2SOCKS_SHA256  $zip" | sha256sum -c --quiet - || die "tun2socks download does not match its checksum"
    unzip -p "$zip" tun2socks-linux-amd64 >"$TUN2SOCKS"
    chmod 755 "$TUN2SOCKS"
    rm -f "$zip"
  fi
  # No forwarded ports, IPv4 only. A new PID namespace: when the command ends, all it started dies.
  exec pasta --config-net --quiet --ipv4-only -t none -u none -T none -U none -- \
    unshare --mount --pid --fork --mount-proc --propagation private \
    bash "$SELF" --inside "$SOCKS" "$DNS" "$(realpath "$TUN2SOCKS")" "$PROOF" "$@"
fi

# ── inside the namespace ─────────────────────────────────────────────────────
SOCKS=$2 DNS=$3 TUN2SOCKS=$4 PROOF=$5
shift 5
SOCKS_IP=${SOCKS%:*}

# Private /tmp: X lock files and sockets, D-Bus sockets and Electron's temp files vanish with us.
mount -t tmpfs -o mode=1777 tmpfs /tmp
WORK=$(mktemp -d)

DEV=$(ip -4 route show default | awk '{print $5; exit}')
GW=$(ip -4 route show default | awk '{print $3; exit}')
[[ -n "$DEV" && -n "$GW" ]] || die "no default route in the namespace"
ip link set lo up
ip tuntap add mode tun dev tun0
ip addr add 198.18.0.1/15 dev tun0
ip link set tun0 up
# Nothing but the proxy is reached around the tunnel: not even the local network.
ip -4 route flush dev "$DEV"
ip route add "$GW/32" dev "$DEV"
ip route add "$SOCKS_IP/32" via "$GW" dev "$DEV"
ip route add default dev tun0
ip -6 route flush table all 2>/dev/null || true
"$TUN2SOCKS" --device tun://tun0 --proxy "socks5://$SOCKS" --loglevel warn >"$WORK/tun2socks.log" 2>&1 &
T2S=$!
sleep 1
kill -0 "$T2S" 2>/dev/null || die "tun2socks stopped: $(cat "$WORK/tun2socks.log")"

# Routes now: the tunnel by default, the proxy (and the gateway that reaches it) around it.
ROUTES=$(ip -4 route show)
[[ "$(ip -4 route show default)" == "default dev tun0"* ]] || die "default route is not the tunnel: $ROUTES"
[[ "$(ip -4 route show dev "$DEV" | awk '{print $1}' | sort | tr '\n' ' ')" == "$(printf '%s\n%s\n' "$GW" "$SOCKS_IP" | sort | tr '\n' ' ')" ]] ||
  die "unexpected routes around the tunnel: $ROUTES"

# DNS over UDP through the tunnel, IPv4 answers only (there is no IPv6 route); no systemd-resolved, no mDNS.
printf 'nameserver %s\noptions no-aaaa timeout:5 attempts:2\n' "$DNS" >"$WORK/resolv.conf"
if [[ -d /run/systemd/resolve ]]; then
  mount -t tmpfs tmpfs /run/systemd/resolve
  cp "$WORK/resolv.conf" /run/systemd/resolve/stub-resolv.conf
  cp "$WORK/resolv.conf" /run/systemd/resolve/resolv.conf
fi
RESOLV=$(readlink -f /etc/resolv.conf)
[[ -e "$RESOLV" ]] || touch "$RESOLV"
mount --bind "$WORK/resolv.conf" "$RESOLV"
printf 'passwd: files\ngroup: files\nshadow: files\nhosts: files dns\n' >"$WORK/nsswitch.conf"
mount --bind "$WORK/nsswitch.conf" /etc/nsswitch.conf

echo "== netns: egress must be Mullvad (plain request, no proxy flags)"
EXIT=$(curl -s -m 30 -A 'babidiboo-e2e (+netns check)' https://am.i.mullvad.net/json || true)
echo "   $EXIT"
grep -q '"mullvad_exit_ip":true' <<<"$EXIT" || die "egress is not a Mullvad exit: nothing started"
MULLVAD_IP=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).ip)' "$EXIT")
# UDP probe: HTTP/3 rides UDP 443. Through a proxy without UDP ASSOCIATE it gets no answer (UDP is
# dropped here, never sent another way); when it answers, it must come from the same Mullvad exit.
UDP_IP=$(curl -s -m 15 --http3-only https://www.cloudflare.com/cdn-cgi/trace 2>/dev/null | sed -n 's/^ip=//p' || true)
if [[ -z "$UDP_IP" ]]; then
  echo "   UDP: no way out (proxy relays no UDP): DHT, uTP and udp:// trackers get no answers"
elif [[ "$UDP_IP" == "$MULLVAD_IP" ]]; then
  echo "   UDP: relayed by the proxy, leaves from the same Mullvad exit ($UDP_IP)"
else
  die "UDP leaves from $UDP_IP, not the Mullvad exit $MULLVAD_IP: nothing started"
fi
if [[ -n "$PROOF" ]]; then
  node -e 'const [file, at, exit, udp, routes] = process.argv.slice(1); require("fs").writeFileSync(file, `${JSON.stringify({ checkedAt: at, amIMullvad: JSON.parse(exit), udpExitIp: udp || null, routes: routes.split("\n") }, null, 2)}\n`)' \
    "$PROOF" "$(date -u +%FT%TZ)" "$EXIT" "$UDP_IP" "$ROUTES"
fi

export BABI_E2E_NETNS=1
set +e
"$@"
STATUS=$?
set -e
kill "$T2S" 2>/dev/null || true
exit $STATUS
