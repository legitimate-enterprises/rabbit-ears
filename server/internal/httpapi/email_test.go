package httpapi_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mail"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
)

// outbox stands in for the mail server: it keeps what is sent and answers
// err.
type outbox struct {
	mu   sync.Mutex
	sent []mail.Message
	from []mail.Server
	err  error
	// later counts the sends run off the request path.
	later int
}

func (o *outbox) Send(s mail.Server, m mail.Message) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.sent, o.from = append(o.sent, m), append(o.from, s)
	return o.err
}

// take returns what was sent since the last take.
func (o *outbox) take() []mail.Message {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := o.sent
	o.sent = nil
	return out
}

// mailing gives the server a public address and turns email on, sending
// into the returned outbox, with what runs off the request path run in
// place.
func (e *env) mailing() *outbox {
	e.t.Helper()
	o := &outbox{}
	e.svc.Mail.Sender = o
	e.svc.Mail.Go = func(f func()) { o.later++; f() }
	e.svc.PublicURL = publicURL
	e.emailSettings(200, map[string]any{"enabled": true, "host": "smtp.example.com", "from": "tv@example.com",
		"username": "tv", "password": "s3cret"})
	return o
}

func (e *env) emailSettings(want int, email map[string]any) (api.Settings, []byte) {
	e.t.Helper()
	var s api.Settings
	raw := e.expect(want, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Home Theater", "email": email}, &s)
	return s, raw
}

func onlyOne(t *testing.T, sent []mail.Message) mail.Message {
	t.Helper()
	if len(sent) != 1 {
		t.Fatalf("%d messages sent, want 1: %+v", len(sent), sent)
	}
	return sent[0]
}

// Email starts off; its password is only ever written, an absent one keeps
// the saved one, and sending needs a host and From that are well formed.
func TestEmailSettings(t *testing.T) {
	e := newEnv(t)
	var s api.Settings
	e.expect(200, "GET", "/settings", e.admin.token, nil, &s)
	if want := (api.EmailSettings{Port: 465, Encryption: api.Tls}); s.Email != want {
		t.Fatalf("%+v", s.Email)
	}
	e.expect(403, "PUT", "/settings", e.plain.token, map[string]any{"serverName": "X", "email": map[string]any{"enabled": true}}, nil)
	for field, email := range map[string]map[string]any{
		"email.host": {"enabled": true, "from": "tv@example.com"},
		"email.from": {"enabled": true, "host": "smtp.example.com", "from": "TV <tv@example.com>"},
		"port":       {"port": 70000},
		"encryption": {"encryption": "ssl"},
	} {
		if _, raw := e.emailSettings(400, email); !bytes.Contains(raw, []byte(field)) {
			t.Errorf("%v: %s", email, raw)
		}
	}

	s, raw := e.emailSettings(200, map[string]any{"enabled": true, "host": " smtp.example.com ", "port": 587, "encryption": "starttls",
		"username": "tv", "password": "s3cret", "from": "tv@example.com"})
	got := s.Email
	if !got.Enabled || *got.Host != "smtp.example.com" || got.Port != 587 || got.Encryption != api.Starttls ||
		*got.Username != "tv" || !got.HasPassword || !got.PasswordSet || string(*got.From) != "tv@example.com" {
		t.Fatalf("%+v", got)
	}
	read := e.expect(200, "GET", "/settings", e.admin.token, nil, nil)
	if bytes.Contains(raw, []byte("s3cret")) || bytes.Contains(read, []byte("s3cret")) {
		t.Fatalf("the password was served: %s", read)
	}
	// Clearing what sending needs while it is on is refused, and changes
	// nothing.
	e.emailSettings(400, map[string]any{"host": ""})
	e.emailSettings(200, map[string]any{"port": 465, "encryption": "tls"})
	info, err := e.svc.Server.Get()
	must(t, err)
	if info.Email.Password != "s3cret" || info.Email.Host != "smtp.example.com" || info.Email.Port != 465 {
		t.Fatalf("an absent password keeps the saved one: %+v", info.Email)
	}
	if s, _ = e.emailSettings(200, map[string]any{"enabled": false, "password": ""}); s.Email.HasPassword || s.Email.PasswordSet || s.Email.Enabled {
		t.Fatalf("empty removes the password: %+v", s.Email)
	}
	// Other settings leave email as it is.
	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den", "gravatar": true}, &s)
	if *s.Email.Host != "smtp.example.com" {
		t.Fatalf("%+v", s.Email)
	}
}

// The test message goes to the admin at once, on or off, and a failure
// comes back saying what the mail server answered.
func TestSendTestEmail(t *testing.T) {
	e := newEnv(t)
	o := &outbox{}
	e.svc.Mail.Sender = o
	raw := e.expect(409, "POST", "/settings/email/test", e.admin.token, nil, nil)
	if !bytes.Contains(raw, []byte("mail server")) {
		t.Fatalf("%s", raw)
	}
	e.expect(403, "POST", "/settings/email/test", e.plain.token, nil, nil)
	e.emailSettings(200, map[string]any{"host": "smtp.example.com", "port": 587, "encryption": "starttls", "from": "tv@example.com",
		"username": "tv", "password": "s3cret"})
	e.expect(204, "POST", "/settings/email/test", e.admin.token, nil, nil)
	m := onlyOne(t, o.take())
	if m.To != e.admin.account.Email || m.Subject != "Test email from Home Theater" {
		t.Fatalf("%+v", m)
	}
	if s := o.from[0]; s != (mail.Server{Host: "smtp.example.com", Port: 587, StartTLS: true, Username: "tv", Password: "s3cret",
		From: "tv@example.com", Name: "Home Theater"}) {
		t.Fatalf("%+v", s)
	}
	o.err = errors.New("535 5.7.8 authentication failed")
	raw = e.expect(409, "POST", "/settings/email/test", e.admin.token, nil, nil)
	if !bytes.Contains(raw, []byte("535 5.7.8 authentication failed")) {
		t.Fatalf("%s", raw)
	}
}

// An invite is mailed whenever a code is minted for a pending adult, off
// the request path, from the inviter named as the join page names them.
func TestInvitesAreMailed(t *testing.T) {
	e := newEnv(t)
	o := e.mailing()
	_, j := e.addAdult("bea@example.test", 0)
	m := onlyOne(t, o.take())
	if m.To != "bea@example.test" || m.Subject != e.admin.account.Name+" invited you to Home Theater" ||
		m.URL != publicURL+"/join/"+j.Code || m.Button != "Join Home Theater" || o.later == 0 {
		t.Fatalf("%+v", m)
	}

	var inv api.HouseholdInvite
	e.expect(201, "POST", "/household/adults", e.plain.token, map[string]any{"name": "Cy", "email": "cy@example.test"}, &inv)
	if m := onlyOne(t, o.take()); m.To != "cy@example.test" || m.URL != publicURL+"/join/"+inv.JoinCode.Code ||
		m.Subject != e.plain.account.Name+" invited you to Home Theater" {
		t.Fatalf("%+v", m)
	}
	var again api.HouseholdInvite
	e.expect(201, "POST", "/profiles/"+itoa(inv.Account.Id)+"/join-code", e.plain.token, nil, &again)
	if m := onlyOne(t, o.take()); m.URL != publicURL+"/join/"+again.JoinCode.Code {
		t.Fatalf("%+v", m)
	}
	k := e.kid(e.plain, "Mia")
	e.expect(201, "POST", "/profiles/"+itoa(k.Id)+"/make-adult", e.plain.token, map[string]any{"email": "mia@example.test"}, nil)
	if m := onlyOne(t, o.take()); m.To != "mia@example.test" {
		t.Fatalf("%+v", m)
	}

	// Off, or with no public address for the link, nothing is sent and the
	// invite is made as ever.
	e.svc.PublicURL = ""
	e.addAdult("dee@example.test", 0)
	e.svc.PublicURL = publicURL
	e.emailSettings(200, map[string]any{"enabled": false})
	e.addAdult("eve@example.test", 0)
	if sent := o.take(); len(sent) != 0 {
		t.Fatalf("sent while unable: %+v", sent)
	}
}

// A new friend request or profile offer is mailed to the adult who holds
// its email, and to no one else; what the sender sees is as it was.
func TestRequestsAndOffersAreMailedToAccountsOnly(t *testing.T) {
	e := newEnv(t)
	o := e.mailing()
	_, unknown := e.sendFriend(e.plain.token, "nobody@example.test")
	if sent := o.take(); len(sent) != 0 {
		t.Fatalf("mailed an address with no account: %+v", sent)
	}
	_, known := e.sendFriend(e.plain.token, "ADMIN@example.test")
	m := onlyOne(t, o.take())
	var q api.OutgoingFriendRequest
	must(t, json.Unmarshal(known, &q))
	if m.To != e.admin.account.Email || m.Subject != e.plain.account.Name+" sent you a friend request" ||
		m.URL != publicURL+"/#/preferences/friends" || o.later == 0 ||
		m.Fine[0] != "The request expires on "+q.ExpiresAt.UTC().Format("January 2, 2006")+"." {
		t.Fatalf("%+v", m)
	}
	if shape(t, unknown) != shape(t, known) {
		t.Fatalf("the sender can tell: %s vs %s", unknown, known)
	}
	e.sendFriend(e.plain.token, e.admin.account.Email)
	if sent := o.take(); len(sent) != 0 {
		t.Fatalf("mailed a repeat: %+v", sent)
	}

	k := e.kid(e.plain, "Mia")
	e.offer(202, e.plain.token, k.Id, e.admin.account.Email)
	m = onlyOne(t, o.take())
	if m.To != e.admin.account.Email || m.Subject != e.plain.account.Name+" offered to share Mia with your household" ||
		m.Heading != "Can Mia join your household?" || m.URL != publicURL+"/#/household" {
		t.Fatalf("%+v", m)
	}
	e.offer(202, e.plain.token, k.Id, e.admin.account.Email)
	e.offer(202, e.plain.token, k.Id, "nobody@example.test")
	if sent := o.take(); len(sent) != 0 {
		t.Fatalf("mailed a repeat or an address with no account: %+v", sent)
	}

	// A pending or revoked holder is mailed nothing, nor is anyone while
	// sending is unable.
	e.addAdult("bea@example.test", 0)
	o.take()
	e.sendFriend(e.plain.token, "bea@example.test")
	cy := e.adult("cy@example.test", false)
	now := time.Now().UTC()
	cy.account.RevokedAt = &now
	must(t, e.svc.Accounts.Repo().Update(cy.account, nil))
	e.sendFriend(e.plain.token, "cy@example.test")
	e.svc.PublicURL = ""
	dee := e.adult("dee@example.test", false)
	e.sendFriend(e.plain.token, dee.account.Email)
	e.svc.PublicURL = publicURL
	e.emailSettings(200, map[string]any{"enabled": false})
	e.offer(202, e.plain.token, k.Id, dee.account.Email)
	if sent := o.take(); len(sent) != 0 {
		t.Fatalf("mailed %+v", sent)
	}
}

// shape is the members a response holds: all a sender could compare
// beyond the values they chose or that differ every time.
func shape(t *testing.T, raw []byte) string {
	t.Helper()
	var m map[string]any
	must(t, json.Unmarshal(raw, &m))
	return fmt.Sprint(slices.Sorted(maps.Keys(m)))
}

func (e *env) requestReset(want int, email string) {
	e.t.Helper()
	if raw := e.expect(want, "POST", "/auth/password-resets", "", map[string]any{"email": email}, nil); want == 202 && len(raw) != 0 {
		e.t.Fatalf("a body: %s", raw)
	}
}

// resetToken is the token of the one reset link sent.
func resetToken(t *testing.T, o *outbox, to string) string {
	t.Helper()
	m := onlyOne(t, o.take())
	token, ok := strings.CutPrefix(m.URL, publicURL+"/reset/")
	if m.To != to || !ok || len(token) != 43 || m.Subject != "Reset your Home Theater password" {
		t.Fatalf("%+v", m)
	}
	return token
}

// A reset is mailed only to an adult who could have their password set,
// answering alike for every address, and its link works once, within the
// hour, as the newest; redeeming signs out every device of theirs.
func TestPasswordReset(t *testing.T) {
	e := newEnv(t)
	e.requestReset(409, e.plain.account.Email)
	var h api.Health
	e.expect(200, "GET", "/health", "", nil, &h)
	if h.PasswordReset {
		t.Fatal("offered while email is off")
	}
	o := e.mailing()
	e.expect(200, "GET", "/health", "", nil, &h)
	if !h.PasswordReset {
		t.Fatal("not offered while email is on")
	}

	e.requestReset(202, "nobody@example.test")
	e.addAdult("bea@example.test", 0)
	o.take()
	e.requestReset(202, "bea@example.test")
	if sent := o.take(); len(sent) != 0 || o.later < 2 {
		t.Fatalf("mailed an address no one who may reset holds: %+v", sent)
	}

	e.requestReset(202, strings.ToUpper(e.plain.account.Email))
	first := resetToken(t, o, e.plain.account.Email)
	var stored string
	must(t, e.db.QueryRow(`SELECT token_hash FROM password_reset`).Scan(&stored))
	if stored != service.HashToken(first) {
		t.Fatalf("stored %q, not the token's hash", stored)
	}
	e.requestReset(202, e.plain.account.Email)
	second := resetToken(t, o, e.plain.account.Email)
	redeem := func(want int, token string) api.SignInResult {
		t.Helper()
		var res api.SignInResult
		e.expect(want, "POST", "/auth/password-resets/"+token, "", device("password", "brand new pw"), &res)
		return res
	}
	redeem(404, first)
	e.expect(400, "POST", "/auth/password-resets/"+second, "", device("password", "short"), nil)
	e.expect(400, "POST", "/auth/password-resets/not-a-token", "", device("password", "brand new pw"), nil)

	other, _, err := e.svc.Devices.Register(e.plain.account.ID, e.plain.household.ID, "Phone", "ios")
	must(t, err)
	res := redeem(201, second)
	if res.Me.Account.Id != e.plain.account.ID || res.Token == "" {
		t.Fatalf("%+v", res.Me)
	}
	for _, old := range []string{e.plain.token, other} {
		e.expect(401, "GET", "/me", old, nil, nil)
	}
	e.expect(200, "GET", "/me", res.Token, nil, nil)
	e.expect(201, "POST", "/auth/sign-in", "", device("email", e.plain.account.Email, "password", "brand new pw"), nil)
	redeem(404, second)

	e.requestReset(202, e.plain.account.Email)
	expired := resetToken(t, o, e.plain.account.Email)
	_, err = e.db.Exec(`UPDATE password_reset SET expires_at = ?`, time.Now().Add(-time.Second).UnixMilli())
	must(t, err)
	redeem(404, expired)
	if n, err := e.svc.Auth.ExpireResets(); err != nil || n != 1 {
		t.Fatalf("swept %d %v", n, err)
	}
}

// A reset link is minted within the hour, and of two redeems at once one
// signs in.
func TestPasswordResetRedeemsOnce(t *testing.T) {
	e := newEnv(t)
	o := e.mailing()
	before := time.Now()
	e.requestReset(202, e.plain.account.Email)
	token := resetToken(t, o, e.plain.account.Email)
	var exp int64
	must(t, e.db.QueryRow(`SELECT expires_at FROM password_reset`).Scan(&exp))
	if d := time.UnixMilli(exp).Sub(before); d < time.Hour-time.Second || d > time.Hour+time.Minute {
		t.Fatalf("expires in %s", d)
	}
	codes := make(chan int, 2)
	for range 2 {
		go func() {
			b, _ := json.Marshal(device("password", "brand new pw"))
			res, err := http.Post(e.url+"/auth/password-resets/"+token, "application/json", bytes.NewReader(b))
			if err != nil {
				codes <- 0
				return
			}
			_ = res.Body.Close()
			codes <- res.StatusCode
		}()
	}
	if a, b := <-codes, <-codes; a+b != 201+404 {
		t.Fatalf("answered %d and %d", a, b)
	}
}

// Requests for resets count as failed sign-ins from their source, and per
// email apart from sign-in; unusable links count as acceptJoin's do.
func TestPasswordResetsAreLimited(t *testing.T) {
	e := newEnv(t)
	e.mailing()
	post := func(path, forwardedFor string, body any) int {
		b, err := json.Marshal(body)
		must(t, err)
		req, err := http.NewRequest("POST", e.url+path, bytes.NewReader(b))
		must(t, err)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-For", forwardedFor)
		res, err := http.DefaultClient.Do(req)
		must(t, err)
		_ = res.Body.Close()
		return res.StatusCode
	}
	for i := range 10 {
		if got := post("/auth/password-resets", "203.0.113.5", map[string]any{"email": fmt.Sprintf("x%d@example.test", i)}); got != 202 {
			t.Fatalf("request %d = %d", i, got)
		}
	}
	if got := post("/auth/password-resets", "203.0.113.5", map[string]any{"email": "y@example.test"}); got != 429 {
		t.Fatalf("source past the limit = %d", got)
	}
	for i := range 10 {
		post("/auth/password-resets", fmt.Sprintf("198.51.100.%d", i), map[string]any{"email": e.admin.account.Email})
	}
	if got := post("/auth/password-resets", "198.51.100.99", map[string]any{"email": e.admin.account.Email}); got != 429 {
		t.Fatalf("email past the limit = %d", got)
	}
	if got := post("/auth/sign-in", "198.51.100.99", device("email", e.admin.account.Email, "password", "wrongwrong")); got != 401 {
		t.Fatalf("requests locked the email's sign-in: %d", got)
	}
	bad := strings.Repeat("A", 43)
	for range 10 {
		post("/auth/password-resets/"+bad, "192.0.2.1", device("password", "brand new pw"))
	}
	if got := post("/auth/password-resets/"+bad, "192.0.2.1", device("password", "brand new pw")); got != 429 {
		t.Fatalf("unusable links past the limit = %d", got)
	}
}
