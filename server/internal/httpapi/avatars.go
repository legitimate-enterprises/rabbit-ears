package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/friend"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/offer"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// withAvatars fills avatarUrl on each adult whose email has a Gravatar.
func (s *Server) withAvatars(ctx context.Context, as ...*api.Account) {
	for _, a := range as {
		if a.Email != nil {
			a.AvatarUrl = s.avatarURL(ctx, a.Id, string(a.Kind), *a.Email)
		}
	}
}

// avatarURL is the avatarUrl of an adult whose email has a Gravatar, while
// the gravatar setting is on, else nil. A picture that cannot be had is
// left out, so Gravatar never fails a request.
func (s *Server) avatarURL(ctx context.Context, id uid.ID, kind, email string) *string {
	if kind != account.Adult || email == "" || !s.gravatarOn() {
		return nil
	}
	path, err := s.svc.Avatars.Picture(ctx, email)
	if err != nil {
		logstore.Log("gravatar").Warn("Gravatar picture unavailable", "err", err)
	}
	if path == "" {
		return nil
	}
	return optStr(fmt.Sprintf("%s/profiles/%s/avatar", BasePath, id))
}

// avatarSubject resolves a profile whose picture the caller may fetch: any
// of the device household, one the active profile sees, or the sender of a
// friend request or profile offer the active adult received and has not
// declined. Anyone else is not found.
func (s *Server) avatarSubject(ctx context.Context, id uid.ID) (*account.Account, error) {
	p := caller(ctx)
	a, err := s.svc.Accounts.Profile(p.device.HouseholdID, id)
	if !errors.Is(err, db.ErrNotFound) {
		return a, err
	}
	ok, err := s.svc.Accounts.Repo().Sees(p.profile, id)
	if err == nil && !ok {
		ok, err = s.askedBy(p.profile, id)
	}
	if err != nil || !ok {
		return nil, orNotFound(err)
	}
	return s.svc.Accounts.Repo().Get(id)
}

// askedBy reports whether id sent a friend request or profile offer that a
// still lists as received.
func (s *Server) askedBy(a *account.Account, id uid.ID) (bool, error) {
	reqs, err := s.svc.Friends.Received(a)
	if err != nil || slices.ContainsFunc(reqs, func(r *friend.Request) bool { return r.FromID == id }) {
		return err == nil, err
	}
	offers, err := s.svc.Offers.Received(a)
	return slices.ContainsFunc(offers, func(o *offer.Offer) bool { return o.FromID == id }), err
}

func (s *Server) gravatarOn() bool {
	if s.svc.Avatars == nil {
		return false
	}
	info, err := s.svc.Server.Get()
	return err == nil && info.Gravatar
}

// avatarBytes is the server's copy of a's Gravatar picture: not found for a
// kid, an adult without one, and while the gravatar setting is off.
func (s *Server) avatarBytes(ctx context.Context, a *account.Account) ([]byte, error) {
	if a.Kind != account.Adult || a.Email == "" || !s.gravatarOn() {
		return nil, errNotFound
	}
	path, err := s.svc.Avatars.Picture(ctx, a.Email)
	if err != nil || path == "" {
		return nil, orNotFound(err)
	}
	return os.ReadFile(path) //nolint:gosec // path is the gravatar cache's, named by a hash
}

// shownAvatarURL is a's avatarUrl while the caller may fetch it with
// getProfileAvatar, else nil.
func (s *Server) shownAvatarURL(ctx context.Context, a *account.Account) (*string, error) {
	url := s.avatarURL(ctx, a.ID, a.Kind, a.Email)
	if url == nil {
		return nil, nil
	}
	if _, err := s.avatarSubject(ctx, a.ID); errors.Is(err, errNotFound) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	return url, nil
}

// GetProfileAvatar serves the server's copy of an adult's Gravatar picture
// to any device of the household, locked or not, and to the profiles
// avatarSubject allows.
func (s *Server) GetProfileAvatar(ctx context.Context, r api.GetProfileAvatarRequestObject) (api.GetProfileAvatarResponseObject, error) {
	a, err := s.avatarSubject(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	b, err := s.avatarBytes(ctx, a)
	if err != nil {
		return nil, err
	}
	return api.GetProfileAvatar200ImageResponse{Body: bytes.NewReader(b), ContentType: http.DetectContentType(b), ContentLength: int64(len(b)),
		Headers: api.GetProfileAvatar200ResponseHeaders{CacheControl: artworkCache}}, nil
}
