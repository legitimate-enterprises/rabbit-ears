package service

import (
	"errors"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/apikey"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/extension"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// ErrKeyExpired refuses rotating a key that has expired.
var ErrKeyExpired = errors.New("an expired key cannot be rotated")

// APIKeyService makes, rotates and checks API keys.
type APIKeyService struct {
	repo     *apikey.Repo
	accounts *account.Repo
	auth     *AuthService
	ext      *extension.Repo
}

// NewAPIKeyService returns an APIKeyService whose wrong keys count against
// auth's sign-in limit.
func NewAPIKeyService(repo *apikey.Repo, accounts *account.Repo, auth *AuthService, ext *extension.Repo) *APIKeyService {
	return &APIKeyService{repo, accounts, auth, ext}
}

// Repo returns the key repository.
func (s *APIKeyService) Repo() *apikey.Repo { return s.repo }

// Create stores k acting as admin, who makes it, and returns its secret,
// which is never stored and cannot be shown again.
func (s *APIKeyService) Create(k *apikey.Key, admin uid.ID) (string, error) {
	secret, err := keySecret()
	if err != nil {
		return "", err
	}
	k.TokenHash, k.AccountID = HashToken(secret), admin
	return secret, s.repo.Create(k, &admin)
}

// Rotate gives a key that has not expired a new secret and returns it; the
// old one stops working at once. An extension's key is ErrManaged.
func (s *APIKeyService) Rotate(id uid.ID, by *uid.ID) (string, *apikey.Key, error) {
	if err := refuseManaged(s.ext.ByAPIKey, id); err != nil {
		return "", nil, err
	}
	k, err := s.repo.Get(id)
	if err != nil {
		return "", nil, err
	}
	if k.Expired(time.Now()) {
		return "", nil, ErrKeyExpired
	}
	secret, err := keySecret()
	if err != nil {
		return "", nil, err
	}
	if err := s.repo.Rotate(id, HashToken(secret), by); err != nil {
		return "", nil, err
	}
	k, err = s.repo.Get(id)
	return secret, k, err
}

// Delete removes a key; its secret stops working at once. An extension's key
// is ErrManaged.
func (s *APIKeyService) Delete(id uid.ID) error {
	if err := refuseManaged(s.ext.ByAPIKey, id); err != nil {
		return err
	}
	return s.repo.Delete(id)
}

// keyMayActAs reports an account a key may act as: an admin who may sign in,
// with a household to act in.
func keyMayActAs(a *account.Account) bool {
	return maySignIn(a) && a.IsAdmin && a.HouseholdID != nil
}

func keySecret() (string, error) {
	t, err := randomToken()
	return apikey.Prefix + t, err
}

// Authenticate resolves a secret to its key and the admin it acts as,
// recording the use at most once per touchEvery. A key that is unknown,
// expired, or whose admin may not sign in, is no longer an admin or has no
// household to act in, is ErrUnauthenticated.
func (s *APIKeyService) Authenticate(secret string) (*apikey.Key, *account.Account, error) {
	k, err := s.repo.ByTokenHash(HashToken(secret))
	if errors.Is(err, db.ErrNotFound) {
		return nil, nil, ErrUnauthenticated
	}
	if err != nil {
		return nil, nil, err
	}
	now := time.Now().UTC()
	if k.Expired(now) {
		return nil, nil, ErrUnauthenticated
	}
	a, err := s.accounts.Get(k.AccountID)
	if err != nil {
		return nil, nil, err
	}
	if !keyMayActAs(a) {
		return nil, nil, ErrUnauthenticated
	}
	if k.LastUsedAt == nil || now.Sub(*k.LastUsedAt) >= touchEvery {
		if err := s.repo.Touch(k.ID, now); err != nil {
			return nil, nil, err
		}
		k.LastUsedAt = &now
	}
	return k, a, nil
}

// Refuse counts a wrong key from source as a failed sign-in. It answers
// *RateLimitedError once the source is limited, else ErrUnauthenticated.
func (s *APIKeyService) Refuse(source string) error {
	if _, err := s.auth.attempt(source); err != nil {
		return err
	}
	return ErrUnauthenticated
}
