package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/serverinfo"
)

// oneHandlerBothWays serves h on one port both ways with the key of a set-up
// server, and returns the address, a client for each scheme, the key, and the
// server's shutdown.
func oneHandlerBothWays(t *testing.T, ctx context.Context, h http.Handler) (addr string, plain, secure *http.Client, k *serverinfo.Key,
	shutdown func() error) {
	t.Helper()
	info := serverinfo.New(dbtest.Open(t))
	if err := info.Save("Den"); err != nil {
		t.Fatal(err)
	}
	k, err := info.Key()
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := newServer(ctx, h)
	served := make(chan error, 1)
	go func() { served <- serveBoth(srv, ln, tlsConfig(info.Key)) }()
	t.Cleanup(func() { _ = srv.Close() })
	// A client that knows only the pin, as an app does.
	pinned := &tls.Config{InsecureSkipVerify: true, //nolint:gosec // the pin below is the verification
		VerifyConnection: func(cs tls.ConnectionState) error {
			sum := sha256.Sum256(cs.PeerCertificates[0].RawSubjectPublicKeyInfo)
			if hex.EncodeToString(sum[:]) != k.SPKISHA256() {
				return errors.New("pin mismatch")
			}
			return nil
		}}
	plain = &http.Client{Timeout: 10 * time.Second}
	secure = &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{TLSClientConfig: pinned}}
	return ln.Addr().String(), plain, secure, k, func() error {
		sctx, stop := context.WithTimeout(context.Background(), 2*time.Second)
		defer stop()
		if err := srv.Shutdown(sctx); err != nil {
			return err
		}
		if err := <-served; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}

func get(t *testing.T, c *http.Client, url string, header ...string) (int, []byte) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	b, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, b
}

func TestOnePortServesTLSAndPlainHTTP(t *testing.T) {
	film := bytes.Repeat([]byte("0123456789"), 100_000)
	mux := http.NewServeMux()
	mux.HandleFunc("/scheme", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, map[bool]string{false: "http", true: "https"}[r.TLS != nil])
	})
	mux.HandleFunc("/film", func(w http.ResponseWriter, r *http.Request) {
		http.ServeContent(w, r, "film.bin", time.Time{}, bytes.NewReader(film))
	})
	mux.HandleFunc("/stream", func(w http.ResponseWriter, _ *http.Request) {
		for range 5 {
			_, _ = w.Write([]byte("x"))
			w.(http.Flusher).Flush()
			time.Sleep(200 * time.Millisecond)
		}
	})
	addr, plain, secure, _, shutdown := oneHandlerBothWays(t, context.Background(), mux)
	for scheme, c := range map[string]*http.Client{"http": plain, "https": secure} {
		base := scheme + "://" + addr
		if code, b := get(t, c, base+"/scheme"); code != http.StatusOK || string(b) != scheme {
			t.Errorf("%s: %d %q", scheme, code, b)
		}
		if code, b := get(t, c, base+"/film", "Range", "bytes=123456-123499"); code != http.StatusPartialContent || !bytes.Equal(b, film[123456:123500]) {
			t.Errorf("%s range: %d %q", scheme, code, b)
		}
		if code, b := get(t, c, base+"/film"); code != http.StatusOK || !bytes.Equal(b, film) {
			t.Errorf("%s whole: %d, %d bytes", scheme, code, len(b))
		}
		start := time.Now()
		if code, b := get(t, c, base+"/stream"); code != http.StatusOK || string(b) != "xxxxx" || time.Since(start) < time.Second {
			t.Errorf("%s stream: %d %q in %v", scheme, code, b, time.Since(start))
		}
	}
	if err := shutdown(); err != nil {
		t.Fatal(err)
	}
}

func TestTLSServesThePinnedKey(t *testing.T) {
	addr, _, _, k, _ := oneHandlerBothWays(t, context.Background(), http.NotFoundHandler())
	c, err := tls.Dial("tcp", addr, &tls.Config{InsecureSkipVerify: true}) //nolint:gosec // reads the served certificate
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	served := c.ConnectionState().PeerCertificates
	sum := sha256.Sum256(served[0].RawSubjectPublicKeyInfo)
	if len(served) != 1 || !bytes.Equal(served[0].Raw, k.Certificate) || hex.EncodeToString(sum[:]) != k.SPKISHA256() {
		t.Fatal("the handshake serves another key than the one pinned")
	}
}

// Held polls on either scheme answer at shutdown instead of holding the drain.
func TestShutdownEndsHeldRequestsOnBothSchemes(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	held := make(chan struct{}, 2)
	addr, plain, secure, _, shutdown := oneHandlerBothWays(t, ctx, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		held <- struct{}{}
		<-r.Context().Done()
		w.WriteHeader(http.StatusNoContent)
	}))
	answered := make(chan int, 2)
	for scheme, c := range map[string]*http.Client{"http": plain, "https": secure} {
		go func() {
			res, err := c.Get(scheme + "://" + addr + "/events")
			if err != nil {
				answered <- 0
				return
			}
			_ = res.Body.Close()
			answered <- res.StatusCode
		}()
	}
	<-held
	<-held
	cancel()
	if err := shutdown(); err != nil {
		t.Fatalf("draining waited out a held request: %v", err)
	}
	for range 2 {
		if code := <-answered; code != http.StatusNoContent {
			t.Fatalf("a held request was cut, not answered: %d", code)
		}
	}
}

// A connection that never says anything is dropped, as one that never
// finishes its request header is.
func TestSilentConnectionIsDropped(t *testing.T) {
	sniffTimeout = 100 * time.Millisecond
	t.Cleanup(func() { sniffTimeout = newServer(context.Background(), nil).ReadHeaderTimeout })
	addr, _, _, _, _ := oneHandlerBothWays(t, context.Background(), http.NotFoundHandler())
	c, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := c.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("still open: %v", err)
	}
}
