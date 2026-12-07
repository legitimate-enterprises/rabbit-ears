package main

import (
	"bufio"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/serverinfo"
)

// sniffTimeout bounds how long a new connection may stay silent, matching
// the server's ReadHeaderTimeout.
var sniffTimeout = 10 * time.Second

// tlsHandshake is the first byte of every TLS connection: a handshake record.
const tlsHandshake = 0x16

// tlsConfig serves the server's own key, once first run has made it; before
// then a TLS handshake fails and plain HTTP still serves.
func tlsConfig(key func() (*serverinfo.Key, error)) *tls.Config {
	var mu sync.Mutex
	var cert *tls.Certificate
	return &tls.Config{NextProtos: []string{"http/1.1"}, GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
		mu.Lock()
		defer mu.Unlock()
		if cert == nil {
			k, err := key()
			if errors.Is(err, db.ErrNotFound) {
				return nil, errors.New("no TLS key until first run")
			}
			if err != nil {
				return nil, err
			}
			c, err := k.TLS()
			if err != nil {
				return nil, err
			}
			cert = &c
		}
		return cert, nil
	}}
}

// serveBoth serves srv on ln until either side stops: TLS with cfg on the
// connections that open with a TLS handshake, plain HTTP on the rest.
// Shutdown and Close reach both, as they do every listener srv serves.
func serveBoth(srv *http.Server, ln net.Listener, cfg *tls.Config) error {
	plain, secure := split(ln)
	served := make(chan error, 2)
	go func() { served <- srv.Serve(plain) }()
	go func() { served <- srv.Serve(tls.NewListener(secure, cfg)) }()
	return <-served
}

// split divides ln's connections by their first byte between two listeners
// that share its address. Closing either closes ln.
func split(ln net.Listener) (plain, secure net.Listener) {
	s := &splitter{ln: ln, done: make(chan struct{})}
	p, t := &half{s, make(chan net.Conn)}, &half{s, make(chan net.Conn)}
	go s.run(p.conns, t.conns)
	return p, t
}

type splitter struct {
	ln   net.Listener
	once sync.Once
	done chan struct{}
}

func (s *splitter) close() error {
	var err error
	s.once.Do(func() { err = s.ln.Close(); close(s.done) })
	return err
}

func (s *splitter) run(plain, secure chan<- net.Conn) {
	for {
		c, err := s.ln.Accept()
		if errors.Is(err, net.ErrClosed) {
			_ = s.close()
			return
		}
		if err != nil {
			// Out of descriptors and the like pass; http.Server backs off the same way.
			time.Sleep(50 * time.Millisecond)
			continue
		}
		go s.sort(c, plain, secure)
	}
}

// sort hands c to the listener its first byte picks. Peeking runs per
// connection, so a silent client never holds up the accepting.
func (s *splitter) sort(c net.Conn, plain, secure chan<- net.Conn) {
	r := bufio.NewReader(c)
	_ = c.SetReadDeadline(time.Now().Add(sniffTimeout))
	first, err := r.Peek(1)
	_ = c.SetReadDeadline(time.Time{})
	if err != nil {
		_ = c.Close()
		return
	}
	to := plain
	if first[0] == tlsHandshake {
		to = secure
	}
	select {
	case to <- &peeked{c, r}:
	case <-s.done:
		_ = c.Close()
	}
}

type half struct {
	s     *splitter
	conns chan net.Conn
}

func (h *half) Accept() (net.Conn, error) {
	select {
	case c := <-h.conns:
		return c, nil
	case <-h.s.done:
		return nil, net.ErrClosed
	}
}

func (h *half) Close() error   { return h.s.close() }
func (h *half) Addr() net.Addr { return h.s.ln.Addr() }

// peeked is a connection whose first bytes were read ahead into r.
type peeked struct {
	net.Conn
	r *bufio.Reader
}

func (p *peeked) Read(b []byte) (int, error) { return p.r.Read(b) }

// ReadFrom keeps the connection's own ReadFrom, sendfile on TCP, for files
// served over plain HTTP.
func (p *peeked) ReadFrom(r io.Reader) (int64, error) { return io.Copy(p.Conn, r) }
