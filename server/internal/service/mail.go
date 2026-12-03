package service

import (
	"database/sql"
	"errors"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/joincode"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mail"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/serverinfo"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Mail errors.
var (
	ErrMailOff   = errors.New("this server sends no email")
	ErrMailUnset = errors.New("save the mail server and From first")
	ErrNoAddress = errors.New("your account has no email to send to")
)

// SendError is what the mail server or TLS answered to a test message.
type SendError struct{ Err error }

func (e *SendError) Error() string { return "could not send: " + e.Err.Error() }

func (e *SendError) Unwrap() error { return e.Err }

// Sender delivers one message through a mail server; *mail.SMTP is the
// real one.
type Sender interface {
	Send(mail.Server, mail.Message) error
}

// The pages an email links to, after the public address.
const (
	friendsPage   = "/#/preferences/friends"
	householdPage = "/#/household"
)

// MailService sends the server's email, only while an admin has turned it
// on and the server has a public address for its links. What people's
// actions send is decided and sent off the request path, so how long a
// request takes never tells whether an address holds an account, and a
// failure is logged, never answered.
type MailService struct {
	d *sql.DB
	// public is Services.PublicURL, read at each send.
	public *string
	Sender Sender
	// Go runs a send off the request path; tests run it in place.
	Go func(func())
}

// NewMailService returns a MailService over d sending through SMTP.
func NewMailService(d *sql.DB, public *string) *MailService {
	return &MailService{d: d, public: public, Sender: &mail.SMTP{}, Go: func(f func()) { go f() }}
}

// on returns the server row and whether mail goes; none goes before first
// run.
func (m *MailService) on() (*serverinfo.Info, bool, error) {
	info, err := serverinfo.New(m.d).Get()
	if errors.Is(err, db.ErrNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return info, info.Email.Enabled && *m.public != "", nil
}

// Available reports whether mail goes.
func (m *MailService) Available() (bool, error) {
	_, ok, err := m.on()
	return ok, err
}

func server(info *serverinfo.Info) mail.Server {
	e := info.Email
	return mail.Server{Host: e.Host, Port: e.Port, StartTLS: e.Encryption == serverinfo.STARTTLS, Username: e.Username,
		Password: e.Password, From: e.From, Name: info.Name}
}

// later, off the request path and only while mail goes, sends what compose
// makes of the server row and public address; a nil message sends
// nothing. what names the message in the log.
func (m *MailService) later(what string, compose func(info *serverinfo.Info, public string) (*mail.Message, error)) {
	m.Go(func() {
		err := func() error {
			info, ok, err := m.on()
			if err != nil || !ok {
				return err
			}
			msg, err := compose(info, *m.public)
			if err != nil || msg == nil {
				return err
			}
			return m.Sender.Send(server(info), *msg)
		}()
		if err != nil {
			logstore.Log("mail").Warn("Could not send "+what, "err", err)
		}
	})
}

// Test sends the test message to to through the saved mail server, on or
// off, before returning; a failure is a *SendError saying why.
func (m *MailService) Test(to string) error {
	info, err := serverinfo.New(m.d).Get()
	switch {
	case err != nil:
		return err
	case info.Email.Host == "" || info.Email.From == "":
		return ErrMailUnset
	case to == "":
		return ErrNoAddress
	}
	if err := m.Sender.Send(server(info), mail.Test(to, info.Name)); err != nil {
		return &SendError{err}
	}
	return nil
}

// Invite mails a pending adult the join link of j, when they have an
// email.
func (m *MailService) Invite(a *account.Account, j *joincode.JoinCode) {
	if a.Email == "" {
		return
	}
	invitee, code := *a, j.Code
	m.later("an invite", func(info *serverinfo.Info, public string) (*mail.Message, error) {
		msg := mail.Invite(invitee.Email, info.Name, inviter(m.d, &invitee), public+"/join/"+code)
		return &msg, nil
	})
}

// FriendRequest tells the adult who holds a new request's email of it.
func (m *MailService) FriendRequest(from *account.Account, email string, expires time.Time) {
	sender, name := from.ID, from.Name
	m.later("a friend request", func(info *serverinfo.Info, public string) (*mail.Message, error) {
		to, err := m.recipient(email, sender)
		if to == nil {
			return nil, err
		}
		msg := mail.FriendRequest(to.Email, info.Name, name, public+friendsPage, expires)
		return &msg, nil
	})
}

// ProfileOffer tells the adult who holds a new offer's email of it.
func (m *MailService) ProfileOffer(from *account.Account, profile, email string, expires time.Time) {
	sender, name := from.ID, from.Name
	m.later("a profile offer", func(_ *serverinfo.Info, public string) (*mail.Message, error) {
		to, err := m.recipient(email, sender)
		if to == nil {
			return nil, err
		}
		msg := mail.ProfileOffer(to.Email, name, profile, public+householdPage, expires)
		return &msg, nil
	})
}

// recipient is the adult who holds email and may sign in, but sender;
// nil when there is none.
func (m *MailService) recipient(email string, sender uid.ID) (*account.Account, error) {
	a, err := account.New(m.d).ByEmail(email)
	if errors.Is(err, db.ErrNotFound) {
		return nil, nil
	}
	if err != nil || !maySignIn(a) || a.ID == sender {
		return nil, err
	}
	return a, nil
}
