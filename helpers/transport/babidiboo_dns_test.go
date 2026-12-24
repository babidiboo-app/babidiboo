// babidiboo: run by scripts/build-transport.mjs inside lyrebird's cmd/lyrebird (go test -run BabidibooDNS).
package main

import (
	"context"
	"crypto/tls"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestBabidibooDNSParsesServers(t *testing.T) {
	got := parseDoHServers("https://dns.mullvad.net/dns-query@194.242.2.2 https://9.9.9.10/dns-query https://named.example/dns-query http://1.1.1.1/dns-query https://[2620:fe::10]:8443/q")
	want := []dohServer{
		{url: "https://dns.mullvad.net/dns-query", dial: "194.242.2.2:443"},
		{url: "https://9.9.9.10/dns-query", dial: "9.9.9.10:443"},
		{url: "https://[2620:fe::10]:8443/q", dial: "[2620:fe::10]:8443"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("server %d: got %v, want %v", i, got[i], want[i])
		}
	}
}

// answerA answers every A question with 192.0.2.7 and records the names asked.
func answerA(t *testing.T, asked *[]string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/dns-message" {
			t.Errorf("unexpected request %s %s", r.Method, r.Header.Get("Content-Type"))
		}
		q, _ := io.ReadAll(r.Body)
		// Header (12 bytes), then the question name.
		name, offset := "", 12
		for q[offset] != 0 {
			n := int(q[offset])
			name += string(q[offset+1:offset+1+n]) + "."
			offset += n + 1
		}
		qtype := binary.BigEndian.Uint16(q[offset+1:])
		*asked = append(*asked, name)
		answer := append([]byte{}, q[:offset+5]...)
		answer[2] |= 0x80 // response
		if qtype == 1 {
			binary.BigEndian.PutUint16(answer[6:], 1) // one answer
			answer = append(answer, 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 7)
		}
		w.Header().Set("Content-Type", "application/dns-message")
		_, _ = w.Write(answer)
	}
}

func testClient(server *httptest.Server) *dohClient {
	u, _ := url.Parse(server.URL)
	client := newDoHClient([]dohServer{{url: server.URL + "/dns-query", dial: u.Host}})
	client.http.Transport.(*http.Transport).TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	return client
}

func TestBabidibooDNSResolvesThroughDoH(t *testing.T) {
	var asked []string
	server := httptest.NewTLSServer(answerA(t, &asked))
	defer server.Close()

	resolver := privateResolver(testClient(server))
	addrs, err := resolver.LookupIP(context.Background(), "ip4", "stun.example.org")
	if err != nil {
		t.Fatal(err)
	}
	if len(addrs) != 1 || !addrs[0].Equal(net.ParseIP("192.0.2.7")) {
		t.Fatalf("got %v", addrs)
	}
	if len(asked) == 0 || asked[0] != "stun.example.org." {
		t.Fatalf("asked %v", asked)
	}
}

func TestBabidibooDNSWithoutServersFailsInsteadOfAskingTheSystem(t *testing.T) {
	resolver := privateResolver(newDoHClient(nil))
	if _, err := resolver.LookupIP(context.Background(), "ip4", "stun.example.org"); err == nil {
		t.Fatal("a lookup without DoH servers succeeded")
	}
}

func TestBabidibooDNSIsTheDefaultResolver(t *testing.T) {
	if !net.DefaultResolver.PreferGo || net.DefaultResolver.Dial == nil {
		t.Fatal("init did not install the private resolver")
	}
}
