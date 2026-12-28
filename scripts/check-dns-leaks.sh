#!/usr/bin/env bash
# DNS leak check (SPEC › Private DNS): fails when anything in a packaged babidiboo build, the app or
# a program it starts, asks the computer's DNS for a name.
#
# The AppImage runs in its own network and mount namespace (pasta + unshare, no root needed) where:
#   - the computer's DNS (/etc/resolv.conf) is a fake server on 127.0.0.1:53 that logs and refuses
#     every question (scripts/dns-leak/fake-dns.mjs);
#   - every connection leaves through tun2socks into one proxy, nothing else: either the Mullvad
#     SOCKS5 proxy (a Mullvad exit, checked on am.i.mullvad.net before anything starts), or an HTTP
#     proxy whose exit must belong to DNS_LEAK_EXIT_ORG (e.g. the Scaleway Squid pool). An HTTP
#     proxy carries TCP only (Squid: port 443 only), so skip the torrent step there
#     (DNS_LEAK_SKIP=torrent).
# Then scripts/dns-leak/run.mjs drives the app: update check, recommended sites, a TMDB search and
# poster, one indexer search behind the Cloudflare check (1337x) and the public ones, a legal
# test torrent (Big Buck Bunny, or Sintel when nobody shares it) until it talks to trackers and the
# DHT, then removed, one short
# Creative Commons song through yt-dlp, and the sign-up window on AllDebrid's, Real-Debrid's and
# C411's own pages (looked at, never filled in). Passes only when every activity worked AND the fake DNS
# server got zero questions. The 1337x check is the one exception: a script cannot pass a human
# check (Cloudflare answers "failed" to scripted clicks), so once the check window reached
# Cloudflare's widget that step is reported as NEEDS A PERSON instead of failing the run.
#
# Linux only. Needs: pasta (passt), iproute2, curl, node, xvfb-run, dbus-run-session, tun2socks
# (github.com/xjasonlyu/tun2socks; TUN2SOCKS=/path if not on PATH), `pnpm install` done here.
#
#   DNS_LEAK_SOCKS=<mullvad-ip>:1080 scripts/check-dns-leaks.sh [dist/babidiboo-<version>.AppImage]
#   DNS_LEAK_PROXY=http://<proxy-ip>:3128 DNS_LEAK_EXIT_ORG='Scaleway SAS' DNS_LEAK_SKIP=torrent \
#     scripts/check-dns-leaks.sh [dist/babidiboo-<version>.AppImage]
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SELF="$ROOT/scripts/check-dns-leaks.sh"

die() {
  echo "check-dns-leaks: $*" >&2
  exit 1
}

if [[ "${1:-}" != --inside ]]; then
  [[ "$(uname -s)" == Linux ]] || die "runs on Linux only"
  if [[ -n "${DNS_LEAK_PROXY:-}" ]]; then
    PROXY=$DNS_LEAK_PROXY
    [[ "$PROXY" =~ ^http://[0-9.]+:[0-9]+$ ]] || die "DNS_LEAK_PROXY must be http://ip:port"
    [[ -n "${DNS_LEAK_EXIT_ORG:-}" ]] || die "set DNS_LEAK_EXIT_ORG to the organization the proxy exit must belong to (e.g. 'Scaleway SAS')"
  else
    [[ "${DNS_LEAK_SOCKS:-}" =~ ^[0-9.]+:[0-9]+$ ]] || die "set DNS_LEAK_SOCKS to the Mullvad SOCKS5 proxy as ip:port (e.g. 10.64.0.1:1080), or DNS_LEAK_PROXY to an HTTP proxy"
    PROXY=socks5://$DNS_LEAK_SOCKS
  fi
  APPIMAGE=${1:-$(ls -t "$ROOT"/dist/*.AppImage 2>/dev/null | head -n 1)}
  [[ -f "$APPIMAGE" ]] || die "no AppImage given and none in dist/ (pnpm dist:linux AppImage)"
  APPIMAGE=$(realpath "$APPIMAGE")
  TUN2SOCKS=${TUN2SOCKS:-$(command -v tun2socks || true)}
  [[ -x "$TUN2SOCKS" ]] || die "tun2socks not found: set TUN2SOCKS=/path/to/tun2socks"
  for tool in pasta ip curl node xvfb-run dbus-run-session; do command -v "$tool" >/dev/null || die "$tool is missing"; done
  [[ -d "$ROOT/node_modules/playwright-core" ]] || die "run pnpm install first (playwright-core)"

  WORK=$(mktemp -d -t babidiboo-dns-leaks.XXXXXX)
  echo "== work folder: $WORK"
  (cd "$WORK" && "$APPIMAGE" --appimage-extract >/dev/null) || die "could not unpack $APPIMAGE"
  BINARY=$(find "$WORK/squashfs-root" -maxdepth 1 -type f -name 'babidiboo*' -perm -u+x | head -n 1)
  [[ -n "$BINARY" ]] || die "no app binary in the AppImage"
  set +e
  # No forwarded ports either way: with "auto" pasta would hold the host's own DNS port (53) here.
  pasta --config-net --quiet -t none -u none -T none -U none -- unshare --mount bash "$SELF" --inside "$WORK" "$APPIMAGE" "$BINARY" "$PROXY" "$(realpath "$TUN2SOCKS")"
  status=$?
  set -e
  echo "== work folder kept for reading: $WORK"
  exit $status
fi

# ── inside the namespace ─────────────────────────────────────────────────────
WORK=$2 APPIMAGE=$3 BINARY=$4 PROXY=$5 TUN2SOCKS=$6
PROXY_IP=${PROXY#*://}
PROXY_IP=${PROXY_IP%:*}
QUERIES="$WORK/dns-queries.jsonl"
: >"$QUERIES"

echo "== network: everything through tun2socks → $PROXY"
DEV=$(ip -4 route show default | awk '{print $5; exit}')
GW=$(ip -4 route show default | awk '{print $3; exit}')
[[ -n "$DEV" && -n "$GW" ]] || die "no default route in the namespace"
ip link set lo up
ip tuntap add mode tun dev tun0
ip addr add 198.18.0.1/15 dev tun0
ip link set tun0 up
ip route add "$PROXY_IP/32" via "$GW" dev "$DEV"
ip route replace default dev tun0
# No IPv6 at all: it could not go through the tunnel.
ip -6 route flush default 2>/dev/null || true
# Double dashes: tun2socks 2.6+ reads -loglevel as the short flags -l -o -g…; older ones take both.
"$TUN2SOCKS" --device tun0 --proxy "$PROXY" --loglevel error >"$WORK/tun2socks.log" 2>&1 &
T2S=$!
FAKE=
cleanup() {
  [[ -n "$FAKE" ]] && kill "$FAKE" 2>/dev/null
  kill "$T2S" 2>/dev/null
  true
}
trap cleanup EXIT
sleep 2
kill -0 "$T2S" 2>/dev/null || die "tun2socks stopped: $(cat "$WORK/tun2socks.log")"

echo "== the computer's DNS: a logging fake server on 127.0.0.1:53"
node "$ROOT/scripts/dns-leak/fake-dns.mjs" "$QUERIES" >"$WORK/fake-dns.log" 2>&1 &
FAKE=$!
# Wait for both sockets: node can take seconds to start on a busy disk.
for _ in $(seq 120); do
  grep -q listening "$WORK/fake-dns.log" && break
  kill -0 "$FAKE" 2>/dev/null || break
  sleep 0.25
done
grep -q listening "$WORK/fake-dns.log" || die "the fake DNS server did not start: $(cat "$WORK/fake-dns.log")"
printf 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n' >"$WORK/resolv.conf"
# systemd-resolved: hide its socket (nss-resolve would skip resolv.conf) and its stub file.
if [[ -d /run/systemd/resolve ]]; then
  mount -t tmpfs tmpfs /run/systemd/resolve
  cp "$WORK/resolv.conf" /run/systemd/resolve/stub-resolv.conf
  cp "$WORK/resolv.conf" /run/systemd/resolve/resolv.conf
fi
RESOLV=$(readlink -f /etc/resolv.conf)
[[ -e "$RESOLV" ]] || touch "$RESOLV"
mount --bind "$WORK/resolv.conf" "$RESOLV"
# Only the hosts file and the fake server answer names: no mDNS, no resolved, no other module.
printf 'passwd: files\ngroup: files\nshadow: files\nhosts: files dns\n' >"$WORK/nsswitch.conf"
mount --bind "$WORK/nsswitch.conf" /etc/nsswitch.conf

# The fake server must really be the computer's DNS here, or a zero proves nothing.
getent hosts canary.dns-leak-check.invalid >/dev/null && die "the canary name resolved: the fake DNS server is not in charge"
grep -q '"canary.dns-leak-check.invalid"' "$QUERIES" || die "the fake DNS server did not see the canary lookup"
echo "   canary lookup seen by the fake server: ok"
: >"$QUERIES"

echo "== egress must be the proxy's exit (same road the app takes)"
MULLVAD_IP=$(curl -s -m 30 -H 'accept: application/dns-json' 'https://1.1.1.1/dns-query?name=am.i.mullvad.net&type=A' |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let a;try{a=(JSON.parse(s).Answer||[]).find(x=>x.type===1)}catch{}process.stdout.write(a?a.data:"")})')
[[ -n "$MULLVAD_IP" ]] || die "could not look up am.i.mullvad.net over DoH through the tunnel"
EXIT=$(curl -s -m 30 --resolve "am.i.mullvad.net:443:$MULLVAD_IP" https://am.i.mullvad.net/json)
echo "   $EXIT"
if [[ "$PROXY" == socks5://* ]]; then
  grep -q '"mullvad_exit_ip":true' <<<"$EXIT" || die "the tunnel does not leave through Mullvad: nothing started"
else
  ORG=$(node -e 'try{process.stdout.write(JSON.parse(process.argv[1]).organization||"")}catch{}' "$EXIT")
  [[ "$ORG" == "$DNS_LEAK_EXIT_ORG" ]] || die "the tunnel leaves through '$ORG', not $DNS_LEAK_EXIT_ORG: nothing started"
fi
[[ ! -s "$QUERIES" ]] || die "the checks above asked the computer's DNS (script bug)"

echo "== app session"
# Only the virtual screen: with WAYLAND_DISPLAY set, Electron draws on the person's own desktop
# (its socket is a file, so it reaches in here) and pops the 1337x check up in front of them.
unset WAYLAND_DISPLAY
set +e
dbus-run-session -- xvfb-run -a -s '-screen 0 1400x900x24' node "$ROOT/scripts/dns-leak/run.mjs" --app "$BINARY" --appimage "$APPIMAGE" --work "$WORK"
RUN=$?
set -e

echo "== verdict"
COUNT=$(grep -c . "$QUERIES" || true)
echo "questions the computer's DNS received: $COUNT"
if [[ "$COUNT" -gt 0 ]]; then
  node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse);const n={};for(const q of l)n[`${q.name} ${q.type}`]=(n[`${q.name} ${q.type}`]||0)+1;for(const [k,v] of Object.entries(n))console.log(`  ${v}× ${k}`)' "$QUERIES"
fi
if [[ "$COUNT" -eq 0 && "$RUN" -eq 0 ]]; then
  echo "PASS: every activity worked (NEEDS A PERSON lines above: try those by hand) and nothing asked the computer's DNS"
  exit 0
fi
[[ "$RUN" -eq 0 ]] || echo "FAIL: an activity did not work (EVIDENCE lines above)"
[[ "$COUNT" -eq 0 ]] || echo "FAIL: $COUNT lookups reached the computer's DNS"
exit 1
