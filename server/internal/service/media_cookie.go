package service

import (
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"sync"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/serverinfo"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// MediaCookieLife is how long a media cookie is good for.
const MediaCookieLife = time.Hour

// A media cookie is its device's id, its expiry in Unix seconds, and their
// HMAC-SHA256, base64url without padding.
const (
	cookieExpiryAt = len(uid.ID{})
	cookieMACAt    = cookieExpiryAt + 8
	cookieSize     = cookieMACAt + sha256.Size
)

// MediaCookieService issues and checks the cookie a browser fetches images
// with. It names a device and carries no token, so it is worth only what
// that device is worth when it is used.
type MediaCookieService struct {
	devices  *device.Repo
	accounts *account.Repo
	server   *serverinfo.Repo
	Now      func() time.Time

	mu  sync.Mutex
	key []byte
}

func NewMediaCookieService(devices *device.Repo, accounts *account.Repo, server *serverinfo.Repo) *MediaCookieService {
	return &MediaCookieService{devices: devices, accounts: accounts, server: server, Now: time.Now}
}

// macKey is derived from the server's TLS private key, which is made once
// and never leaves the server, so cookies outlive restarts.
func (s *MediaCookieService) macKey() ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.key != nil {
		return s.key, nil
	}
	k, err := s.server.Key()
	if err != nil {
		return nil, err
	}
	if s.key, err = deriveMediaCookieKey(k.PrivateKey); err != nil {
		return nil, err
	}
	return s.key, nil
}

// mediaCookieKeyInfo is the HKDF label for media cookies alone; another
// key derived from the TLS key takes a label of its own.
const mediaCookieKeyInfo = "rabbit-ears media cookie"

func deriveMediaCookieKey(tlsKey []byte) ([]byte, error) {
	return hkdf.Key(sha256.New, tlsKey, nil, mediaCookieKeyInfo, sha256.Size)
}

func (s *MediaCookieService) mac(b []byte) ([]byte, error) {
	key, err := s.macKey()
	if err != nil {
		return nil, err
	}
	m := hmac.New(sha256.New, key)
	m.Write(b)
	return m.Sum(nil), nil
}

// Issue returns the cookie value for device d, good for MediaCookieLife.
func (s *MediaCookieService) Issue(d uid.ID) (string, error) {
	b := make([]byte, cookieMACAt, cookieSize)
	copy(b, d[:])
	binary.BigEndian.PutUint64(b[cookieExpiryAt:], uint64(s.Now().Add(MediaCookieLife).Unix())) //nolint:gosec // a time after 1970
	sum, err := s.mac(b)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(append(b, sum...)), nil
}

// Authenticate resolves a cookie value to its device and adult, refusing a
// forged or expired one and one whose device or adult is signed out.
func (s *MediaCookieService) Authenticate(value string) (*device.Device, *account.Account, error) {
	b, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil || len(b) != cookieSize {
		return nil, nil, ErrUnauthenticated
	}
	sum, err := s.mac(b[:cookieMACAt])
	if err != nil {
		return nil, nil, err
	}
	if !hmac.Equal(sum, b[cookieMACAt:]) ||
		s.Now().Unix() >= int64(binary.BigEndian.Uint64(b[cookieExpiryAt:cookieMACAt])) { //nolint:gosec // signed by Issue
		return nil, nil, ErrUnauthenticated
	}
	d, err := s.devices.Get(uid.ID(b[:cookieExpiryAt]))
	if errors.Is(err, db.ErrNotFound) || (err == nil && d.RevokedAt != nil) {
		return nil, nil, ErrUnauthenticated
	}
	if err != nil {
		return nil, nil, err
	}
	a, err := s.accounts.Get(d.AccountID)
	if err != nil {
		return nil, nil, err
	}
	if a.RevokedAt != nil {
		return nil, nil, ErrUnauthenticated
	}
	return d, a, nil
}
