package httpapi

import (
	"bytes"
	"cmp"
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// audit logs an admin action, built as logstore.Msg builds a message, with
// who took it.
func audit(ctx context.Context, parts ...any) {
	by := caller(ctx).account
	logstore.Msg(append(parts, " by ", logstore.Profile.Of(by.ID, by.Name))...).Info(logstore.Log("auth"))
}

// householdRef names household id, or only by its id if it cannot be read.
func (s *Server) householdRef(id uid.ID) logstore.Ref {
	h, err := s.svc.Households.Repo().Get(id)
	if err != nil {
		return logstore.Household.Of(id, "")
	}
	return logstore.Household.Of(h.ID, h.Name)
}

// accountFrom applies an admin edit. Kind decides which fields may be set;
// password, PIN and household are never written here. A birthday or filter
// mode left out is kept, and a kid's ceilings are defaulted as the profile
// route does.
func accountFrom(in *api.AccountInput, a *account.Account) error {
	if !a.ID.IsZero() && string(in.Kind) != a.Kind {
		return invalid("kind", "kind is fixed at creation")
	}
	adult := in.Kind == api.Adult
	if adult && (in.Email == nil || *in.Email == "") {
		return invalid("email", "adults need an email")
	}
	if !adult && (in.Email != nil || or(in.IsAdmin, false)) {
		return invalid("email", "kids have no email and are never admins")
	}
	if adult && (in.MovieCeiling != nil || in.TvCeiling != nil) {
		return invalid("movieCeiling", "only kids have rating ceilings")
	}
	a.Kind, a.Name, a.IsAdmin, a.Birthday = string(in.Kind), in.Name, or(in.IsAdmin, false), cmp.Or(fromDate(in.Birthday), a.Birthday)
	a.Email = string(or(in.Email, ""))
	a.FilterMode = filterModeFrom(in.FilterMode, a)
	a.MovieCeiling, a.TVCeiling = enumStr(in.MovieCeiling), enumStr(in.TvCeiling)
	if !adult {
		suggestCeilings(a)
	}
	return nil
}

// withHouseholds is toAccount with every household a is in, for an admin.
func (s *Server) withHouseholds(ctx context.Context, a *account.Account) (api.Account, error) {
	out, err := s.toAccount(caller(ctx), a)
	if err != nil {
		return out, err
	}
	hs, err := s.svc.Accounts.Repo().Households(a)
	if hs == nil {
		hs = []uid.ID{}
	}
	out.HouseholdIds = &hs
	return out, err
}

// ListAccounts pages accounts by name.
func (s *Server) ListAccounts(ctx context.Context, r api.ListAccountsRequestObject) (api.ListAccountsResponseObject, error) {
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, err := s.svc.Accounts.Repo().List(enumStr(r.Params.Kind), limit+1, offset)
	if err != nil {
		return nil, err
	}
	rows, next := window(rows, limit, offset)
	out := api.ListAccounts200JSONResponse{Items: []api.Account{}, NextOffset: next}
	for _, a := range rows {
		v, err := s.withHouseholds(ctx, a)
		if err != nil {
			return nil, err
		}
		if s.avatarURL(ctx, a.ID, a.Kind, a.Email) != nil {
			v.AvatarUrl = optStr(fmt.Sprintf("%s/accounts/%s/avatar", BasePath, a.ID))
		}
		out.Items = append(out.Items, v)
	}
	return out, nil
}

// CreateAccount adds a pending adult.
func (s *Server) CreateAccount(ctx context.Context, r api.CreateAccountRequestObject) (api.CreateAccountResponseObject, error) {
	if r.Body.Kind != api.Adult {
		return nil, invalid("kind", "kids are added by their adult through profiles")
	}
	var a account.Account
	if err := accountFrom(r.Body, &a); err != nil {
		return nil, err
	}
	if r.Body.Id != nil {
		a.ID = *r.Body.Id
	}
	if err := s.svc.Accounts.Repo().Create(&a, actor(ctx)); err != nil {
		return nil, err
	}
	audit(ctx, "Added adult ", logstore.Profile.Of(a.ID, a.Name))
	out, err := s.withHouseholds(ctx, &a)
	return api.CreateAccount201JSONResponse(out), err
}

// GetAccount returns any account.
func (s *Server) GetAccount(ctx context.Context, r api.GetAccountRequestObject) (api.GetAccountResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	out, err := s.withHouseholds(ctx, a)
	return api.GetAccount200JSONResponse(out), err
}

// ReplaceAccount edits, promotes, revokes or restores an account; revoking
// also signs out every device of the account or acting as it.
func (s *Server) ReplaceAccount(ctx context.Context, r api.ReplaceAccountRequestObject) (api.ReplaceAccountResponseObject, error) {
	if err := sameID(r.Body.Id, r.AccountId); err != nil {
		return nil, err
	}
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	was := *a
	if err := accountFrom(r.Body, a); err != nil {
		return nil, err
	}
	revoke := or(r.Body.Revoked, a.RevokedAt != nil)
	if !a.IsAdmin || revoke {
		if err := s.svc.Accounts.NotLastAdmin(&was); err != nil {
			return nil, err
		}
	}
	now := time.Now().UTC()
	revoking := revoke && a.RevokedAt == nil
	switch {
	case revoking:
		a.RevokedAt = &now
	case !revoke:
		a.RevokedAt = nil
	}
	if revoking {
		if err := s.signedOut(s.svc.Accounts.Revoke(a, actor(ctx))); err != nil {
			return nil, err
		}
		if err := s.svc.Together.LeaveAccount(a.ID); err != nil {
			return nil, err
		}
	} else if err := s.svc.Accounts.Update(a, actor(ctx)); err != nil {
		return nil, err
	}
	if err := s.profileChanged(a); err != nil {
		return nil, err
	}
	what := "Updated account "
	if revoke {
		what = "Revoked account "
	}
	audit(ctx, what, logstore.Profile.Of(a.ID, a.Name))
	out, err := s.withHouseholds(ctx, a)
	return api.ReplaceAccount200JSONResponse(out), err
}

// DeleteAccount removes an account and everything it owns.
func (s *Server) DeleteAccount(ctx context.Context, r api.DeleteAccountRequestObject) (api.DeleteAccountResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	if err := s.deleteAccount(a); err != nil {
		return nil, err
	}
	audit(ctx, "Deleted account ", logstore.Profile.Of(a.ID, a.Name))
	return api.DeleteAccount204Response{}, nil
}

// deleteAccount deletes a and every account that cascades from it, unless
// the last active admin is among them.
func (s *Server) deleteAccount(a *account.Account) error {
	gone, err := s.svc.Accounts.Repo().DeletedWith(a.ID)
	if err != nil {
		return err
	}
	if err := s.svc.Accounts.NotLastAdmin(gone...); err != nil {
		return err
	}
	return s.removed(gone, func() (*service.SignedOut, error) { return s.svc.Accounts.Delete(a.ID) })
}

// removed runs del, which deletes the accounts in gone, and finishes what
// the database cannot: they leave Watch together, their devices are signed
// out as sign-out does, the conversions only their downloads claimed stop
// and go, their Gravatar copies go, and the stations they took are
// announced.
func (s *Server) removed(gone []*account.Account, del func() (*service.SignedOut, error)) error {
	ids := make([]uid.ID, len(gone))
	for i, a := range gone {
		ids[i] = a.ID
	}
	claimed, err := s.svc.Downloads.Repo().ClaimedBy(ids)
	if err != nil {
		return err
	}
	// The deletion takes the members' rows; the Watch togethers they were in
	// are settled once it commits, so a failed one changes nothing.
	watching, err := s.svc.Together.Watching(ids)
	if err != nil {
		return err
	}
	if err := s.signedOut(del()); err != nil {
		return err
	}
	if err := s.svc.Together.Departed(watching); err != nil {
		logstore.Log("playback").Error("Watch togethers of a deleted account not settled", "err", err)
	}
	if err := s.svc.Downloads.ReleaseConversions(claimed); err != nil {
		logstore.Log("transcode").Warn("Conversions of a deleted account not released", "err", err)
	}
	for _, a := range gone {
		if a.Email == "" || s.svc.Avatars == nil {
			continue
		}
		if err := s.svc.Avatars.Forget(a.Email); err != nil {
			logstore.Log("gravatar").Warn("Gravatar copy not removed", "err", err)
		}
	}
	// It also wakes every held events poll, so those of the devices signed
	// out answer 401 at once.
	s.svc.Events.Publish(live.Event{Kind: live.Station})
	return nil
}

// SetAccountPassword replaces an adult's password and signs out their
// devices but the calling one.
func (s *Server) SetAccountPassword(ctx context.Context, r api.SetAccountPasswordRequestObject) (api.SetAccountPasswordResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	if err := s.signedOut(s.svc.Auth.SetPassword(a, r.Body.Password, &caller(ctx).device.ID, actor(ctx))); err != nil {
		return nil, err
	}
	audit(ctx, "Set a new password for ", logstore.Profile.Of(a.ID, a.Name))
	return api.SetAccountPassword204Response{}, nil
}

// GetAccountAvatar serves any adult's Gravatar picture to an admin.
func (s *Server) GetAccountAvatar(ctx context.Context, r api.GetAccountAvatarRequestObject) (api.GetAccountAvatarResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	b, err := s.avatarBytes(ctx, a)
	if err != nil {
		return nil, err
	}
	return api.GetAccountAvatar200ImageResponse{Body: bytes.NewReader(b), ContentType: http.DetectContentType(b), ContentLength: int64(len(b)),
		Headers: api.GetAccountAvatar200ResponseHeaders{CacheControl: artworkCache}}, nil
}
