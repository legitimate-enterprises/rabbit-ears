// Package mail composes the server's email and sends it over SMTP, always
// encrypted.
package mail

import (
	"bytes"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"html/template"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"strconv"
	"strings"
	"time"
)

// Server is the mail server a message goes through, and who it is from.
type Server struct {
	Host string
	Port int
	// StartTLS upgrades a plain connection, as on port 587; otherwise TLS
	// starts with the first byte, as on 465.
	StartTLS           bool
	Username, Password string
	// From is the sender's bare address; Name, the server's name, is shown
	// as theirs.
	From, Name string
}

// Message is one email: a heading, then each part it has, in this order.
type Message struct {
	To      string
	Subject string
	Heading string
	Text    string
	// Lead introduces List.
	Lead string
	List []string
	// Button links to URL; Paste also shows URL to paste.
	Button, URL string
	Paste       bool
	// Fine is the fine print, last.
	Fine []string
}

//go:embed logo.png
var logo []byte

// ErrHeader refuses a header value that could break out of its header.
var ErrHeader = errors.New("a line break or malformed address in a mail header")

var page = template.Must(template.New("mail").Parse(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{{.Subject}}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<div style="padding:24px 16px;background:#ffffff;color:#1c1c1e;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<div style="max-width:440px;margin:0 auto">
<div style="font-weight:700;font-size:15px;margin:0 0 18px"><img src="cid:logo" width="36" height="36" alt="Rabbit Ears" style="vertical-align:middle;margin-right:8px;border:0">{{.Name}}</div>
<h1 style="font-size:19px;line-height:1.3;margin:0 0 8px;color:#1c1c1e">{{.Heading}}</h1>
{{with .Text}}<p style="margin:0 0 14px">{{.}}</p>
{{end}}{{with .Lead}}<p style="margin:0 0 6px">{{.}}</p>
{{end}}{{with .List}}<ul style="margin:0 0 16px;padding-left:20px">{{range .}}<li style="margin:3px 0">{{.}}</li>{{end}}</ul>
{{end}}{{if .URL}}<a href="{{.URL}}" style="display:inline-block;background:#1c1c1e;color:#f4b63f;border-radius:8px;padding:9px 18px;font-weight:600;text-decoration:none;margin:2px 0 16px">{{.Button}}</a>
{{end}}{{if .Paste}}<p style="font-size:12.5px;color:#6b6b70;margin:0">Or paste this into your browser:<br><span style="word-break:break-all">{{.URL}}</span></p>
{{end}}{{range $i, $f := .Fine}}{{if or $i $.Paste}}<p style="font-size:12.5px;color:#6b6b70;margin:6px 0 0">{{else}}<p style="font-size:12.5px;color:#6b6b70;margin:0">{{end}}{{$f}}</p>
{{end}}</div>
</div>
</body></html>
`))

// text is m as plain text.
func (m Message) text() string {
	var b strings.Builder
	b.WriteString(m.Heading + "\n\n")
	if m.Text != "" {
		b.WriteString(m.Text + "\n\n")
	}
	if m.Lead != "" {
		b.WriteString(m.Lead + "\n")
	}
	for _, v := range m.List {
		b.WriteString("- " + v + "\n")
	}
	if len(m.List) > 0 {
		b.WriteString("\n")
	}
	if m.URL != "" {
		b.WriteString(m.Button + ": " + m.URL + "\n\n")
	}
	for _, v := range m.Fine {
		b.WriteString(v + "\n")
	}
	return b.String()
}

// Compose renders m from s as a MIME message: plain text and HTML
// alternatives, with the logo the HTML shows attached inline.
func (m Message) Compose(s Server, now time.Time) ([]byte, error) {
	from, err := bare(s.From)
	if err != nil {
		return nil, err
	}
	to, err := bare(m.To)
	if err != nil {
		return nil, err
	}
	if strings.ContainsAny(s.Name+m.Subject, "\r\n") {
		return nil, ErrHeader
	}
	var html bytes.Buffer
	if err := page.Execute(&html, struct {
		Message
		Name string
	}{m, s.Name}); err != nil {
		return nil, err
	}
	var alt bytes.Buffer
	aw := multipart.NewWriter(&alt)
	for _, p := range []struct{ typ, body string }{{"text/plain", m.text()}, {"text/html", html.String()}} {
		w, err := aw.CreatePart(textproto.MIMEHeader{"Content-Type": {p.typ + "; charset=utf-8"},
			"Content-Transfer-Encoding": {"quoted-printable"}})
		if err != nil {
			return nil, err
		}
		qp := quotedprintable.NewWriter(w)
		if _, err := qp.Write([]byte(p.body)); err != nil {
			return nil, err
		}
		if err := qp.Close(); err != nil {
			return nil, err
		}
	}
	if err := aw.Close(); err != nil {
		return nil, err
	}
	var out bytes.Buffer
	rw := multipart.NewWriter(&out)
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	_, domain, _ := strings.Cut(from, "@")
	fmt.Fprintf(&out, "From: %s\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%s@%s>\r\nMIME-Version: 1.0\r\n"+
		"Content-Type: multipart/related; type=\"multipart/alternative\"; boundary=%s\r\n\r\n",
		(&mail.Address{Name: s.Name, Address: from}).String(), (&mail.Address{Address: to}).String(),
		mime.QEncoding.Encode("utf-8", m.Subject), now.Format(time.RFC1123Z), hex.EncodeToString(id), domain, rw.Boundary())
	w, err := rw.CreatePart(textproto.MIMEHeader{"Content-Type": {"multipart/alternative; boundary=" + aw.Boundary()}})
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(alt.Bytes()); err != nil {
		return nil, err
	}
	if w, err = rw.CreatePart(textproto.MIMEHeader{"Content-Type": {"image/png"}, "Content-Transfer-Encoding": {"base64"},
		"Content-ID": {"<logo>"}, "Content-Disposition": {`inline; filename="logo.png"`}}); err != nil {
		return nil, err
	}
	enc := base64.StdEncoding.EncodeToString(logo)
	for len(enc) > 76 {
		if _, err := w.Write([]byte(enc[:76] + "\r\n")); err != nil {
			return nil, err
		}
		enc = enc[76:]
	}
	if _, err := w.Write([]byte(enc + "\r\n")); err != nil {
		return nil, err
	}
	if err := rw.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// Bare reports whether s is an email address alone, with no display name.
func Bare(s string) bool {
	a, err := mail.ParseAddress(s)
	return err == nil && a.Name == "" && a.Address == s
}

// bare returns s if it is an email address alone, else ErrHeader.
func bare(s string) (string, error) {
	if !Bare(s) {
		return "", ErrHeader
	}
	return s, nil
}

// Every connection is bounded: dialing and the TLS handshake by
// dialTimeout, the whole exchange after it by exchangeTimeout.
const (
	dialTimeout     = 10 * time.Second
	exchangeTimeout = 30 * time.Second
)

// SMTP sends messages, over TLS from the first byte or after STARTTLS,
// never unencrypted.
type SMTP struct {
	// roots verifies the mail server's certificate; nil, the system's.
	roots *x509.CertPool
}

// Send composes m and delivers it through s. A mail server that does not
// offer STARTTLS when s asks for it is refused before anything is sent.
func (c *SMTP) Send(s Server, m Message) error {
	msg, err := m.Compose(s, time.Now())
	if err != nil {
		return err
	}
	addr := net.JoinHostPort(s.Host, strconv.Itoa(s.Port))
	conf := &tls.Config{ServerName: s.Host, RootCAs: c.roots, MinVersion: tls.VersionTLS12}
	d := &net.Dialer{Timeout: dialTimeout}
	var conn net.Conn
	if s.StartTLS {
		conn, err = d.Dial("tcp", addr)
	} else {
		conn, err = tls.DialWithDialer(d, "tcp", addr, conf)
	}
	if err != nil {
		return err
	}
	if err := conn.SetDeadline(time.Now().Add(exchangeTimeout)); err != nil {
		_ = conn.Close()
		return err
	}
	cl, err := smtp.NewClient(conn, s.Host)
	if err != nil {
		_ = conn.Close()
		return err
	}
	defer func() { _ = cl.Close() }()
	if s.StartTLS {
		if ok, _ := cl.Extension("STARTTLS"); !ok {
			return errors.New("the mail server does not offer STARTTLS")
		}
		if err := cl.StartTLS(conf); err != nil {
			return err
		}
	}
	if s.Username != "" {
		if err := cl.Auth(smtp.PlainAuth("", s.Username, s.Password, s.Host)); err != nil {
			return err
		}
	}
	if err := cl.Mail(s.From); err != nil {
		return err
	}
	if err := cl.Rcpt(m.To); err != nil {
		return err
	}
	w, err := cl.Data()
	if err != nil {
		return err
	}
	if _, err := w.Write(msg); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return cl.Quit()
}
