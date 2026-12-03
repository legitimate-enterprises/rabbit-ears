package mail

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"net/textproto"
	"strconv"
	"strings"
	"testing"
	"time"
)

// parts reads a composed message into its headers and its leaf parts by
// content type, each decoded.
func parts(t *testing.T, raw []byte) (mail.Header, map[string]*multipart.Part, map[string][]byte) {
	t.Helper()
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	heads, bodies := map[string]*multipart.Part{}, map[string][]byte{}
	var walk func(ctype string, r io.Reader)
	walk = func(ctype string, r io.Reader) {
		mt, params, err := mime.ParseMediaType(ctype)
		if err != nil {
			t.Fatal(err)
		}
		mr := multipart.NewReader(r, params["boundary"])
		for {
			p, err := mr.NextPart()
			if errors.Is(err, io.EOF) {
				return
			}
			if err != nil {
				t.Fatalf("%s: %v", mt, err)
			}
			ct := p.Header.Get("Content-Type")
			if strings.HasPrefix(ct, "multipart/") {
				walk(ct, p)
				continue
			}
			body, err := io.ReadAll(p)
			if err != nil {
				t.Fatal(err)
			}
			if p.Header.Get("Content-Transfer-Encoding") == "base64" {
				if body, err = base64.StdEncoding.DecodeString(strings.ReplaceAll(string(body), "\r\n", "")); err != nil {
					t.Fatal(err)
				}
			}
			mt, _, _ := mime.ParseMediaType(ct)
			heads[mt], bodies[mt] = p, body
		}
	}
	walk(msg.Header.Get("Content-Type"), msg.Body)
	return msg.Header, heads, bodies
}

var den = Server{Host: "smtp.example.com", Port: 465, From: "tv@example.com", Name: `Tom & "Jerry's" <Den>`}

// Headers carry the server's name as the sender's and encode what is not
// ASCII; both alternatives say the same, the HTML escaping every name, and
// the logo it shows rides inline.
func TestComposeHeadersAlternativesAndLogo(t *testing.T) {
	m := Invite("marcus@example.com", den.Name, "<b>Helga</b> Ø", "https://tv.example.com/join/K7QF-2MXD")
	raw, err := m.Compose(den, time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	h, heads, bodies := parts(t, raw)
	from, err := mail.ParseAddress(h.Get("From"))
	if err != nil || from.Name != den.Name || from.Address != den.From {
		t.Fatalf("From %q: %+v %v", h.Get("From"), from, err)
	}
	if to, err := mail.ParseAddress(h.Get("To")); err != nil || to.Address != "marcus@example.com" {
		t.Fatalf("To %q", h.Get("To"))
	}
	subject, err := new(mime.WordDecoder).DecodeHeader(h.Get("Subject"))
	if err != nil || subject != `<b>Helga</b> Ø invited you to Tom & "Jerry's" <Den>` {
		t.Fatalf("Subject %q %v", subject, err)
	}
	if _, err := h.Date(); err != nil || !strings.HasSuffix(h.Get("Message-ID"), "@example.com>") || h.Get("MIME-Version") != "1.0" {
		t.Fatalf("headers %v", h)
	}
	text, html := string(bodies["text/plain"]), string(bodies["text/html"])
	for _, want := range []string{subject, "Join " + den.Name + ": https://tv.example.com/join/K7QF-2MXD"} {
		if !strings.Contains(text, want) {
			t.Errorf("text lacks %q:\n%s", want, text)
		}
	}
	for _, want := range []string{"&lt;b&gt;Helga&lt;/b&gt;", "Tom &amp; &#34;Jerry&#39;s&#34; &lt;Den&gt;",
		`href="https://tv.example.com/join/K7QF-2MXD"`, `src="cid:logo"`, "Or paste this into your browser:"} {
		if !strings.Contains(html, want) {
			t.Errorf("html lacks %q:\n%s", want, html)
		}
	}
	for _, bad := range []string{"<b>Helga", "<Den>", "<script", "<link", "<style", "http://", "src=\"http"} {
		if strings.Contains(html, bad) {
			t.Errorf("html holds %q", bad)
		}
	}
	png := heads["image/png"]
	if png == nil || png.Header.Get("Content-ID") != "<logo>" || !strings.HasPrefix(png.Header.Get("Content-Disposition"), "inline") ||
		!bytes.Equal(bodies["image/png"], logo) {
		t.Fatalf("logo part %+v", png)
	}
	if ct := h.Get("Content-Type"); !strings.HasPrefix(ct, "multipart/related") {
		t.Fatalf("top Content-Type %q", ct)
	}
}

// No value taken into a header can start a header of its own.
func TestComposeRefusesHeaderInjection(t *testing.T) {
	m := Test("marcus@example.com", "Den")
	for name, c := range map[string]struct {
		s Server
		m Message
	}{
		"subject": {den, Message{To: m.To, Subject: "Hi\r\nBcc: x@example.com", Heading: "x"}},
		"name":    {Server{From: den.From, Name: "Den\r\nBcc: x@example.com"}, m},
		"to":      {den, Message{To: "marcus@example.com\r\nBcc: x@example.com", Subject: "x"}},
		"to name": {den, Message{To: "Marcus <marcus@example.com>", Subject: "x"}},
		"from":    {Server{From: "tv@example.com\nBcc: x@example.com", Name: "Den"}, m},
	} {
		if _, err := c.m.Compose(c.s, time.Now()); !errors.Is(err, ErrHeader) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestMessagesSayWhatTheMockupsSay(t *testing.T) {
	exp := time.Date(2027, 1, 2, 23, 30, 0, 0, time.FixedZone("x", -5*3600)) // Jan 3 in UTC
	for _, c := range []struct {
		m             Message
		subject, fine string
	}{
		{Invite("a@x.test", "Home Theater", "", "u"), "You're invited to Home Theater", ""},
		{Reset("a@x.test", "Home Theater", "u"), "Reset your Home Theater password", "If that wasn't you, ignore this email."},
		{FriendRequest("a@x.test", "Home Theater", "Helga", "u", exp), "Helga sent you a friend request", "The request expires on January 3, 2027."},
		{ProfileOffer("a@x.test", "Helga", "Mia", "u", exp), "Helga offered to share Mia with your household", "The offer expires on January 3, 2027."},
	} {
		if c.m.Subject != c.subject || c.fine != "" && c.m.Fine[len(c.m.Fine)-1] != c.fine {
			t.Errorf("%+v", c.m)
		}
	}
	if o := ProfileOffer("a@x.test", "Helga", "Mia", "u", exp); o.Heading != "Can Mia join your household?" ||
		o.Lead != "Accepting this request from Helga means Mia:" || len(o.List) != 3 {
		t.Errorf("%+v", o)
	}
}

// fake is an SMTP server that takes one message, over TLS from the first
// byte or, when it offers it, after STARTTLS, and needs user and pass when
// user is set.
type fake struct {
	addr  string
	offer bool
	user  string
	pass  string
	got   chan delivery
}

type delivery struct {
	from, to string
	data     []byte
	tls      bool
	err      error
}

// tlsFake starts a fake whose certificate the returned pool trusts; with
// startTLS it listens in the clear, offering STARTTLS when offer is set.
func tlsFake(t *testing.T, startTLS, offer bool, user, pass string) (*fake, *x509.CertPool) {
	t.Helper()
	srv := httptest.NewUnstartedServer(nil)
	srv.StartTLS()
	t.Cleanup(srv.Close)
	conf := &tls.Config{Certificates: srv.TLS.Certificates, MinVersion: tls.VersionTLS12}
	roots := srv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	var ln net.Listener
	var err error
	if startTLS {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	} else {
		ln, err = tls.Listen("tcp", "127.0.0.1:0", conf)
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	f := &fake{addr: ln.Addr().String(), offer: offer, user: user, pass: pass, got: make(chan delivery, 1)}
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		f.got <- f.serve(conn, conf)
	}()
	return f, roots
}

func (f *fake) serve(conn net.Conn, conf *tls.Config) delivery {
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	_, secure := conn.(*tls.Conn)
	tp := textproto.NewConn(conn)
	var d delivery
	reply := func(s string) { _ = tp.PrintfLine("%s", s) }
	reply("220 fake ESMTP")
	authed := f.user == ""
	for {
		line, err := tp.ReadLine()
		if err != nil {
			d.err = err
			return d
		}
		verb, arg, _ := strings.Cut(line, " ")
		switch strings.ToUpper(verb) {
		case "EHLO":
			lines := []string{"250-fake"}
			if f.offer && !secure {
				lines = append(lines, "250-STARTTLS")
			}
			if secure {
				lines = append(lines, "250-AUTH PLAIN")
			}
			for _, l := range append(lines, "250 8BITMIME") {
				reply(l)
			}
		case "STARTTLS":
			reply("220 go ahead")
			c := tls.Server(conn, conf)
			if d.err = c.Handshake(); d.err != nil {
				return d
			}
			conn, secure, tp = c, true, textproto.NewConn(c)
		case "AUTH":
			b, _ := base64.StdEncoding.DecodeString(strings.TrimPrefix(arg, "PLAIN "))
			if string(b) == "\x00"+f.user+"\x00"+f.pass {
				authed = true
				reply("235 ok")
			} else {
				reply("535 5.7.8 authentication failed")
			}
		case "MAIL":
			if !authed {
				reply("530 5.7.0 authentication required")
				continue
			}
			d.from, _, _ = strings.Cut(strings.TrimPrefix(arg, "FROM:<"), ">")
			reply("250 ok")
		case "RCPT":
			d.to, _, _ = strings.Cut(strings.TrimPrefix(arg, "TO:<"), ">")
			reply("250 ok")
		case "DATA":
			reply("354 go ahead")
			if d.data, d.err = tp.ReadDotBytes(); d.err != nil {
				return d
			}
			d.tls = secure
			reply("250 queued")
		case "QUIT":
			reply("221 bye")
			return d
		default:
			reply("502 unknown")
		}
	}
}

func (f *fake) server(startTLS bool, user, pass string) Server {
	host, port, _ := net.SplitHostPort(f.addr)
	n, _ := strconv.Atoi(port)
	return Server{Host: host, Port: n, StartTLS: startTLS, Username: user, Password: pass, From: "tv@example.com", Name: "Den"}
}

func (f *fake) wait(t *testing.T) delivery {
	t.Helper()
	select {
	case d := <-f.got:
		return d
	case <-time.After(10 * time.Second):
		t.Fatal("the fake mail server saw no connection")
		return delivery{}
	}
}

// A message reaches the mail server encrypted, with the sign-in it needs,
// whichever way TLS starts.
func TestSendDelivers(t *testing.T) {
	for _, startTLS := range []bool{false, true} {
		f, roots := tlsFake(t, startTLS, true, "tv", "s3cret")
		c := &SMTP{roots: roots}
		if err := c.Send(f.server(startTLS, "tv", "s3cret"), Test("marcus@example.com", "Den")); err != nil {
			t.Fatalf("startTLS %v: %v", startTLS, err)
		}
		d := f.wait(t)
		if d.err != nil || !d.tls || d.from != "tv@example.com" || d.to != "marcus@example.com" ||
			!bytes.Contains(d.data, []byte("Subject: Test email from Den")) {
			t.Fatalf("startTLS %v: %+v %s", startTLS, d, d.data)
		}
	}
}

// What went wrong comes back as the mail server or TLS said it, for the
// admin to fix the settings by.
func TestSendFailures(t *testing.T) {
	f, roots := tlsFake(t, false, false, "tv", "s3cret")
	err := (&SMTP{roots: roots}).Send(f.server(false, "tv", "wrong"), Test("marcus@example.com", "Den"))
	if err == nil || !strings.Contains(err.Error(), "535") {
		t.Fatalf("wrong password: %v", err)
	}
	f.wait(t)

	f, _ = tlsFake(t, false, false, "", "")
	if err := (&SMTP{}).Send(f.server(false, "", ""), Test("marcus@example.com", "Den")); err == nil ||
		!strings.Contains(err.Error(), "certificate") {
		t.Fatalf("an untrusted certificate: %v", err)
	}
	f.wait(t)

	// A server without STARTTLS gets nothing in the clear, a password least
	// of all.
	plain, roots := tlsFake(t, true, false, "tv", "s3cret")
	if err := (&SMTP{roots: roots}).Send(plain.server(true, "tv", "s3cret"), Test("marcus@example.com", "Den")); err == nil ||
		!strings.Contains(err.Error(), "STARTTLS") {
		t.Fatalf("no STARTTLS offered: %v", err)
	}
	if d := plain.wait(t); d.from != "" || d.data != nil {
		t.Fatalf("sent in the clear: %+v", d)
	}
}
