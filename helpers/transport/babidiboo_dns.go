// babidiboo: dropped into lyrebird's cmd/lyrebird by scripts/build-transport.mjs (package main).
//
// Every name the transport looks up (snowflake's broker front and STUN servers) goes to the app's
// private DNS servers over HTTPS, never to the computer's resolver: Go's resolver is told to send
// its questions here, and each question is posted as is to the first DoH server that answers
// (RFC 8484). The app passes its servers in BABIDIBOO_DOH, space separated, a server named by host
// name followed by "@<its address>" (that address is dialled, the name is checked in its
// certificate). Without the variable every lookup fails: the transport never falls back to the
// system. obfs4 bridges are IP addresses and look nothing up.
package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// dohServer is one DoH endpoint: the URL to post to and the address to dial for its host.
type dohServer struct {
	url  string
	dial string
}

const dohTimeout = 10 * time.Second

// parseDoHServers reads BABIDIBOO_DOH. A server named by host name without an address is skipped:
// looking its name up would need a resolver.
func parseDoHServers(value string) []dohServer {
	var servers []dohServer
	for _, field := range strings.Fields(value) {
		raw, address, _ := strings.Cut(field, "@")
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" {
			continue
		}
		host := u.Hostname()
		if net.ParseIP(host) == nil {
			if net.ParseIP(address) == nil {
				continue
			}
			host = address
		}
		port := u.Port()
		if port == "" {
			port = "443"
		}
		servers = append(servers, dohServer{url: raw, dial: net.JoinHostPort(host, port)})
	}
	return servers
}

// dohClient posts DNS messages to the servers in order.
type dohClient struct {
	servers []dohServer
	http    *http.Client
}

func newDoHClient(servers []dohServer) *dohClient {
	dialAddress := make(map[string]string, len(servers))
	for _, s := range servers {
		u, _ := url.Parse(s.url)
		port := u.Port()
		if port == "" {
			port = "443"
		}
		dialAddress[net.JoinHostPort(u.Hostname(), port)] = s.dial
	}
	dialer := &net.Dialer{Timeout: dohTimeout}
	transport := &http.Transport{
		// Never an HTTPS_PROXY from the environment, and never a lookup: only the known addresses.
		Proxy: nil,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			target, ok := dialAddress[address]
			if !ok {
				return nil, fmt.Errorf("babidiboo dns: %s is not a DoH server", address)
			}
			return dialer.DialContext(ctx, network, target)
		},
		ForceAttemptHTTP2:   true,
		TLSHandshakeTimeout: dohTimeout,
		MaxIdleConns:        4,
		IdleConnTimeout:     60 * time.Second,
	}
	return &dohClient{servers: servers, http: &http.Client{Transport: transport, Timeout: dohTimeout}}
}

// exchange sends one DNS message and returns the first server's answer (an NXDOMAIN is an answer).
func (c *dohClient) exchange(ctx context.Context, query []byte) ([]byte, error) {
	if len(c.servers) == 0 {
		return nil, errors.New("babidiboo dns: no private DNS server given (BABIDIBOO_DOH)")
	}
	var last error
	for _, s := range c.servers {
		answer, err := c.post(ctx, s.url, query)
		if err == nil {
			return answer, nil
		}
		last = err
	}
	return nil, last
}

func (c *dohClient) post(ctx context.Context, server string, query []byte) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, server, bytes.NewReader(query))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/dns-message")
	request.Header.Set("Accept", "application/dns-message")
	response, err := c.http.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("babidiboo dns: %s answered %s", server, response.Status)
	}
	return io.ReadAll(io.LimitReader(response.Body, 65535))
}

// dohConn is what Go's resolver dials. It is a stream (not a PacketConn), so the resolver frames
// each question with a two-byte length, as over TCP; each complete question is answered at once.
type dohConn struct {
	ctx    context.Context
	client *dohClient
	mu     sync.Mutex
	in     []byte
	out    bytes.Buffer
}

func (c *dohConn) Write(b []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.in = append(c.in, b...)
	for len(c.in) >= 2 {
		size := int(binary.BigEndian.Uint16(c.in))
		if len(c.in) < 2+size {
			break
		}
		query := c.in[2 : 2+size]
		answer, err := c.client.exchange(c.ctx, query)
		c.in = c.in[2+size:]
		if err != nil {
			return 0, err
		}
		var length [2]byte
		binary.BigEndian.PutUint16(length[:], uint16(len(answer)))
		c.out.Write(length[:])
		c.out.Write(answer)
	}
	return len(b), nil
}

func (c *dohConn) Read(b []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.out.Len() == 0 {
		return 0, io.EOF
	}
	return c.out.Read(b)
}

func (c *dohConn) Close() error                     { return nil }
func (c *dohConn) LocalAddr() net.Addr              { return dohAddr{} }
func (c *dohConn) RemoteAddr() net.Addr             { return dohAddr{} }
func (c *dohConn) SetDeadline(time.Time) error      { return nil }
func (c *dohConn) SetReadDeadline(time.Time) error  { return nil }
func (c *dohConn) SetWriteDeadline(time.Time) error { return nil }

type dohAddr struct{}

func (dohAddr) Network() string { return "babidiboo-doh" }
func (dohAddr) String() string  { return "babidiboo-doh" }

// privateResolver is a Go resolver whose every question goes to client.
func privateResolver(client *dohClient) *net.Resolver {
	return &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return &dohConn{ctx: ctx, client: client}, nil
		},
	}
}

func init() {
	net.DefaultResolver = privateResolver(newDoHClient(parseDoHServers(os.Getenv("BABIDIBOO_DOH"))))
}
