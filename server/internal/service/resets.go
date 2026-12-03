package service

import (
	"cmp"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mail"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/passwordreset"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/serverinfo"
)

// ResetLife is how long a mailed password reset link works.
const ResetLife = time.Hour

// RequestReset mails a reset link to the adult who holds email, if one
// does whose password an admin could set, and nothing otherwise; the
// caller cannot tell which. Every request counts against source as a
// failed sign-in does, and against the email apart from sign-in's count;
// a limited one gets *RateLimitedError. ErrMailOff while mail does not go.
func (s *AuthService) RequestReset(source, email string) error {
	if ok, err := s.Mail.Available(); err != nil || !ok {
		return cmp.Or(err, ErrMailOff)
	}
	if _, err := s.attempt(source); err != nil {
		return err
	}
	// The prefix keeps this count apart from sign-in's for the email, so
	// requests for an address never lock its sign-in.
	if _, err := s.attempt("reset " + strings.ToLower(strings.TrimSpace(email))); err != nil {
		return err
	}
	s.Mail.later("a password reset", func(info *serverinfo.Info, public string) (*mail.Message, error) {
		a, err := account.New(s.d).ByEmail(email)
		if errors.Is(err, db.ErrNotFound) {
			return nil, nil
		}
		if err != nil || !maySignIn(a) {
			return nil, err
		}
		token, err := randomToken()
		if err != nil {
			return nil, err
		}
		x := &passwordreset.Reset{TokenHash: HashToken(token), AccountID: a.ID, ExpiresAt: time.Now().UTC().Add(ResetLife)}
		if err := passwordreset.New(s.d).Replace(x); err != nil {
			return nil, err
		}
		msg := mail.Reset(a.Email, info.Name, public+"/reset/"+token)
		return &msg, nil
	})
	return nil
}

// ResetPassword redeems a mailed reset link: it replaces the adult's
// password, signs out every device of theirs and signs this one in. A
// token that is not usable answers db.ErrNotFound and counts against
// source as a failed sign-in does.
func (s *AuthService) ResetPassword(source, token, password, deviceName, platform string) (*Signed, *SignedOut, error) {
	release, err := s.checking()
	if err != nil {
		return nil, nil, err
	}
	defer release()
	settle, err := s.attempt(source)
	if err != nil {
		return nil, nil, err
	}
	sg, out, err := s.resetPassword(token, password, deviceName, platform)
	settle(errors.Is(err, db.ErrNotFound))
	return sg, out, err
}

func (s *AuthService) resetPassword(token, password, deviceName, platform string) (*Signed, *SignedOut, error) {
	now, hash := time.Now().UTC(), HashToken(token)
	if _, err := passwordreset.New(s.d).Find(hash, now); err != nil {
		return nil, nil, err
	}
	pw, err := hashSecret(password)
	if err != nil {
		return nil, nil, err
	}
	sg, out := &Signed{}, &SignedOut{}
	return sg, out, db.InTx(s.d, func(d db.DBTX) error {
		x, err := passwordreset.New(d).Redeem(hash, now)
		if err != nil {
			return err
		}
		a, err := account.New(d).Get(x.AccountID)
		if err != nil {
			return err
		}
		if !maySignIn(a) {
			return db.ErrNotFound
		}
		a.PasswordHash = pw
		if err := account.New(d).Update(a, &a.ID); err != nil {
			return err
		}
		devs, err := device.New(d).ByAccount(a.ID)
		if err != nil {
			return err
		}
		if err := signOutDevices(d, slices.DeleteFunc(devs, func(v *device.Device) bool { return v.RevokedAt != nil }), out); err != nil {
			return err
		}
		return signIn(d, a, deviceName, platform, sg)
	})
}

// ExpireResets deletes the password resets that expired.
func (s *AuthService) ExpireResets() (int64, error) {
	return passwordreset.New(s.d).Expire(time.Now().UTC())
}
