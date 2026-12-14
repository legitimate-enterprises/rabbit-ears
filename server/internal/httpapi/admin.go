package httpapi

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/household"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playback"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/task"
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
		if err := s.notLastAdmin(&was); err != nil {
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
	if err := s.deleteAccount(a, actor(ctx)); err != nil {
		return nil, err
	}
	audit(ctx, "Deleted account ", logstore.Profile.Of(a.ID, a.Name))
	return api.DeleteAccount204Response{}, nil
}

// deleteAccount deletes a and every account that cascades from it, unless
// the last active admin is among them.
func (s *Server) deleteAccount(a *account.Account, by *uid.ID) error {
	gone, err := s.svc.Accounts.Repo().DeletedWith(a.ID)
	if err != nil {
		return err
	}
	if err := s.notLastAdmin(gone...); err != nil {
		return err
	}
	return s.removed(gone, func() (*service.SignedOut, error) { return s.svc.Accounts.Delete(a.ID, by) })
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
	for _, a := range gone {
		if err := s.svc.Together.LeaveAccount(a.ID); err != nil {
			return err
		}
	}
	if err := s.signedOut(del()); err != nil {
		return err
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

// notLastAdmin refuses an action that ends the accounts in gone as active
// admins when no other is left, which would reopen first run to anyone who
// can reach the server.
func (s *Server) notLastAdmin(gone ...*account.Account) error {
	last, err := s.lastAdmin(gone)
	if err == nil && last {
		return service.ErrLastAdmin
	}
	return err
}

// lastAdmin reports that the accounts in gone hold every active admin.
func (s *Server) lastAdmin(gone []*account.Account) (bool, error) {
	lost := 0
	for _, a := range gone {
		if a.IsAdmin && a.RevokedAt == nil && !a.Pending() {
			lost++
		}
	}
	if lost == 0 {
		return false, nil
	}
	n, err := s.svc.Accounts.Repo().AdminCount()
	return n <= lost, err
}

// ListHouseholds pages households by name.
func (s *Server) ListHouseholds(ctx context.Context, r api.ListHouseholdsRequestObject) (api.ListHouseholdsResponseObject, error) {
	all, err := s.svc.Households.Repo().List()
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	items, err := mapErr(rows, func(h *household.Household) (api.Household, error) { return s.toHousehold(caller(ctx), h) })
	return api.ListHouseholds200JSONResponse{Items: items, NextOffset: next}, err
}

// CreateHousehold gives an adult without one a household.
func (s *Server) CreateHousehold(ctx context.Context, r api.CreateHouseholdRequestObject) (api.CreateHouseholdResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.Body.AdultId)
	if errors.Is(err, db.ErrNotFound) || (err == nil && a.Kind != account.Adult) {
		return nil, invalid("adultId", "no such adult")
	}
	if err != nil {
		return nil, err
	}
	if a.HouseholdID != nil {
		return nil, fail(http.StatusConflict, api.ErrorCodeConflict, "the adult already belongs to a household")
	}
	h, err := s.svc.Households.CreateFor(r.Body.Name, a, r.Body.Id, actor(ctx))
	if err != nil {
		return nil, err
	}
	v, err := s.toHousehold(caller(ctx), h)
	return api.CreateHousehold201JSONResponse(v), err
}

// GetHousehold returns one household.
func (s *Server) GetHousehold(ctx context.Context, r api.GetHouseholdRequestObject) (api.GetHouseholdResponseObject, error) {
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	v, err := s.toHousehold(caller(ctx), h)
	return api.GetHousehold200JSONResponse(v), err
}

// ReplaceHousehold renames a household.
func (s *Server) ReplaceHousehold(ctx context.Context, r api.ReplaceHouseholdRequestObject) (api.ReplaceHouseholdResponseObject, error) {
	if err := sameID(r.Body.Id, r.HouseholdId); err != nil {
		return nil, err
	}
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	if r.Body.AdultId != h.AdultID {
		return nil, invalid("adultId", "a household's adult is fixed")
	}
	h.Name = r.Body.Name
	if err := s.svc.Households.Repo().Update(h, actor(ctx)); err != nil {
		return nil, err
	}
	v, err := s.toHousehold(caller(ctx), h)
	return api.ReplaceHousehold200JSONResponse(v), err
}

// RenameHousehold renames the device household, as ReplaceHousehold does,
// for an adult whose own household it is.
func (s *Server) RenameHousehold(ctx context.Context, r api.RenameHouseholdRequestObject) (api.RenameHouseholdResponseObject, error) {
	p := caller(ctx)
	if !p.manages() {
		return nil, errForbidden
	}
	h, err := s.svc.Households.Repo().Get(p.device.HouseholdID)
	if err != nil {
		return nil, err
	}
	h.Name = r.Body.Name
	if err := s.svc.Households.Repo().Update(h, actor(ctx)); err != nil {
		return nil, err
	}
	v, err := s.toHousehold(p, h)
	return api.RenameHousehold200JSONResponse(v), err
}

// DeleteHousehold removes a household with its devices and everyone whose
// own household it is.
func (s *Server) DeleteHousehold(ctx context.Context, r api.DeleteHouseholdRequestObject) (api.DeleteHouseholdResponseObject, error) {
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	gone, err := s.svc.Accounts.Repo().DeletedWithHousehold(h.ID)
	if err != nil {
		return nil, err
	}
	if err := s.notLastAdmin(gone...); err != nil {
		return nil, err
	}
	return api.DeleteHousehold204Response{}, s.removed(gone, func() (*service.SignedOut, error) {
		return s.svc.Households.Delete(r.HouseholdId, actor(ctx))
	})
}

// CreateHouseholdAdult invites an adult into any household.
func (s *Server) CreateHouseholdAdult(ctx context.Context, r api.CreateHouseholdAdultRequestObject) (api.CreateHouseholdAdultResponseObject, error) {
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	a, j, err := s.svc.Auth.InviteAdult(h.ID, r.Body.Name, string(r.Body.Email), int(or(r.Body.ExpiresInDays, api.HouseholdAdultInputExpiresInDaysN7)),
		r.Body.Id, r.Body.JoinCodeId, actor(ctx))
	if err != nil {
		return nil, err
	}
	audit(ctx, "Added adult ", logstore.Profile.Of(a.ID, a.Name), " to household ", logstore.Household.Of(h.ID, h.Name))
	v, err := s.toAccount(caller(ctx), a)
	return api.CreateHouseholdAdult201JSONResponse{Account: v, JoinCode: toJoinCode(j)}, err
}

// CreateHouseholdKid adds a kid to any household.
func (s *Server) CreateHouseholdKid(ctx context.Context, r api.CreateHouseholdKidRequestObject) (api.CreateHouseholdKidResponseObject, error) {
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	a := account.Account{Kind: account.Kid, HouseholdID: &h.ID}
	if err := kidFrom(r.Body, &a); err != nil {
		return nil, err
	}
	if r.Body.Id != nil {
		a.ID = *r.Body.Id
	}
	if err := s.svc.Accounts.Repo().Create(&a, actor(ctx)); err != nil {
		return nil, err
	}
	s.householdChanged(h.ID)
	audit(ctx, "Added kid ", logstore.Profile.Of(a.ID, a.Name), " to household ", logstore.Household.Of(h.ID, h.Name))
	v, err := s.toAccount(caller(ctx), &a)
	return api.CreateHouseholdKid201JSONResponse(v), err
}

// PutHouseholdMember puts a profile into a household besides its others.
func (s *Server) PutHouseholdMember(ctx context.Context, r api.PutHouseholdMemberRequestObject) (api.PutHouseholdMemberResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	if err := s.svc.Households.Join(a, r.HouseholdId); err != nil {
		return nil, err
	}
	s.householdChanged(r.HouseholdId)
	audit(ctx, "Put ", logstore.Profile.Of(a.ID, a.Name), " into household ", s.householdRef(r.HouseholdId))
	return api.PutHouseholdMember204Response{}, nil
}

// DeleteHouseholdMember takes a profile out of one of its households.
func (s *Server) DeleteHouseholdMember(ctx context.Context, r api.DeleteHouseholdMemberRequestObject) (api.DeleteHouseholdMemberResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	if err := s.signedOut(s.svc.Households.Leave(a, r.HouseholdId, actor(ctx))); err != nil {
		return nil, err
	}
	s.householdChanged(r.HouseholdId)
	audit(ctx, "Took ", logstore.Profile.Of(a.ID, a.Name), " out of household ", s.householdRef(r.HouseholdId))
	return api.DeleteHouseholdMember204Response{}, nil
}

// MoveAccountHousehold makes a household a profile's own.
func (s *Server) MoveAccountHousehold(ctx context.Context, r api.MoveAccountHouseholdRequestObject) (api.MoveAccountHouseholdResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	from := a.HouseholdID
	if err := s.signedOut(s.svc.Households.Move(a, r.Body.HouseholdId, actor(ctx))); err != nil {
		return nil, err
	}
	if from != nil {
		s.householdChanged(*from)
	}
	s.householdChanged(r.Body.HouseholdId)
	audit(ctx, "Moved ", logstore.Profile.Of(a.ID, a.Name), " to household ", s.householdRef(r.Body.HouseholdId))
	return api.MoveAccountHousehold204Response{}, nil
}

// MakeAccountAdult makes a kid of any household a pending adult of their own.
func (s *Server) MakeAccountAdult(ctx context.Context, r api.MakeAccountAdultRequestObject) (api.MakeAccountAdultResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	if a.Kind != account.Kid {
		return nil, service.ErrSameKind
	}
	hs, err := s.svc.Accounts.Repo().Households(a)
	if err != nil {
		return nil, err
	}
	j, out, err := s.svc.Auth.MakeAdult(a, *a.HouseholdID, string(r.Body.Email),
		int(or(r.Body.ExpiresInDays, api.MakeAdultInputExpiresInDaysN7)), r.Body.JoinCodeId, actor(ctx))
	if err := s.signedOut(out, err); err != nil {
		return nil, err
	}
	for _, h := range hs {
		s.householdChanged(h)
	}
	audit(ctx, "Made ", logstore.Profile.Of(a.ID, a.Name), " an adult")
	v, err := s.toAccount(caller(ctx), a)
	return api.MakeAccountAdult201JSONResponse{Account: v, JoinCode: toJoinCode(j)}, err
}

// ListDevices pages devices, optionally of one adult.
func (s *Server) ListDevices(_ context.Context, r api.ListDevicesRequestObject) (api.ListDevicesResponseObject, error) {
	repo := s.svc.Devices.Repo()
	all, err := repo.List()
	if r.Params.AccountId != nil {
		all, err = repo.ByAccount(*r.Params.AccountId)
	}
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	return api.ListDevices200JSONResponse{Items: mapAll(rows, toDevice), NextOffset: next}, nil
}

// device is a device not deleted.
func (s *Server) device(id uid.ID) (*device.Device, error) {
	d, err := s.svc.Devices.Repo().Get(id)
	if err == nil && d.DeletedAt != nil {
		err = errNotFound
	}
	return d, err
}

// GetDevice returns one device.
func (s *Server) GetDevice(_ context.Context, r api.GetDeviceRequestObject) (api.GetDeviceResponseObject, error) {
	d, err := s.device(r.DeviceId)
	if err != nil {
		return nil, err
	}
	return api.GetDevice200JSONResponse(toDevice(d)), nil
}

// ReplaceDevice renames, revokes or restores a device.
func (s *Server) ReplaceDevice(ctx context.Context, r api.ReplaceDeviceRequestObject) (api.ReplaceDeviceResponseObject, error) {
	d, err := s.device(r.DeviceId)
	if err != nil {
		return nil, err
	}
	d.Name = r.Body.Name
	switch revoke := or(r.Body.Revoked, d.RevokedAt != nil); {
	case revoke && d.RevokedAt == nil:
		now := time.Now().UTC()
		d.RevokedAt = &now
	case !revoke:
		d.RevokedAt = nil
	}
	if err := s.svc.Devices.Repo().Update(d); err != nil {
		return nil, err
	}
	what := "Updated device "
	if d.RevokedAt != nil {
		what = "Revoked device "
		if err := s.svc.Playback.EndDevice(d.ID); err != nil {
			return nil, err
		}
		if err := s.svc.Together.LeaveDevice(d.ID, nil); err != nil {
			return nil, err
		}
	}
	audit(ctx, what, logstore.Device.Of(d.ID, d.Name))
	return api.ReplaceDevice200JSONResponse(toDevice(d)), nil
}

// DeleteDevice signs a device out, as sign-out does, and removes it; its
// token stops working. The sign-out comes first so the device leaves Watch
// together before the delete removes its membership.
func (s *Server) DeleteDevice(ctx context.Context, r api.DeleteDeviceRequestObject) (api.DeleteDeviceResponseObject, error) {
	d, err := s.device(r.DeviceId)
	if err != nil {
		return nil, err
	}
	if err := s.signedOut(s.svc.Accounts.SignOutDevice(r.DeviceId)); err != nil {
		return nil, err
	}
	if err := s.svc.Devices.Repo().Delete(r.DeviceId); err != nil {
		return nil, err
	}
	audit(ctx, "Deleted device ", logstore.Device.Of(d.ID, d.Name))
	return api.DeleteDevice204Response{}, nil
}

// ListJoinCodes pages an account's codes, newest first.
func (s *Server) ListJoinCodes(_ context.Context, r api.ListJoinCodesRequestObject) (api.ListJoinCodesResponseObject, error) {
	all, err := s.svc.JoinCodes.Repo().ByAccount(r.Params.AccountId)
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	return api.ListJoinCodes200JSONResponse{Items: mapAll(rows, toJoinCode), NextOffset: next}, nil
}

// CreateJoinCode issues a code for an adult who has not signed in yet.
func (s *Server) CreateJoinCode(ctx context.Context, r api.CreateJoinCodeRequestObject) (api.CreateJoinCodeResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.Body.AccountId)
	if err != nil {
		return nil, err
	}
	j, err := s.svc.Auth.IssueJoinCode(a, int(or(r.Body.ExpiresInDays, api.JoinCodeInputExpiresInDaysN7)), r.Body.Id, actor(ctx))
	if err != nil {
		return nil, err
	}
	return api.CreateJoinCode201JSONResponse(toJoinCode(j)), nil
}

// GetJoinCode returns one code.
func (s *Server) GetJoinCode(_ context.Context, r api.GetJoinCodeRequestObject) (api.GetJoinCodeResponseObject, error) {
	j, err := s.svc.JoinCodes.Repo().Get(r.JoinCodeId)
	if err != nil {
		return nil, err
	}
	return api.GetJoinCode200JSONResponse(toJoinCode(j)), nil
}

// RevokeJoinCode stamps a code revoked; revoking twice is harmless.
func (s *Server) RevokeJoinCode(ctx context.Context, r api.RevokeJoinCodeRequestObject) (api.RevokeJoinCodeResponseObject, error) {
	j, err := s.svc.JoinCodes.Repo().Get(r.JoinCodeId)
	if err != nil {
		return nil, err
	}
	if j.RevokedAt == nil {
		now := time.Now().UTC()
		j.RevokedAt = &now
		if err := s.svc.JoinCodes.Repo().Update(j, actor(ctx)); err != nil {
			return nil, err
		}
	}
	return api.RevokeJoinCode204Response{}, nil
}

func (s *Server) task(t *task.Task) (api.Task, error) {
	last, err := s.svc.Tasks.Repo().LastRun(t.ID)
	if errors.Is(err, db.ErrNotFound) {
		return toTask(t, nil), nil
	} else if err != nil {
		return api.Task{}, err
	}
	out := toTask(t, last)
	if last.Status == task.Running {
		out.LastRun.SecondsLeft = secondsLeft(s.svc.Tasks.Paces.Left(last.ID, time.Now()))
	}
	return out, nil
}

func taskFrom(in *api.TaskInput, t *task.Task) {
	t.Name, t.Kind, t.IntervalSeconds, t.Enabled, t.NextRunAt = in.Name, in.Kind, in.IntervalSeconds, or(in.Enabled, true), in.NextRunAt
}

// ListTasks pages tasks by name with their last run.
func (s *Server) ListTasks(_ context.Context, r api.ListTasksRequestObject) (api.ListTasksResponseObject, error) {
	all, err := s.svc.Tasks.Repo().List()
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	out := api.ListTasks200JSONResponse{Items: []api.Task{}, NextOffset: next}
	for _, t := range rows {
		v, err := s.task(t)
		if err != nil {
			return nil, err
		}
		out.Items = append(out.Items, v)
	}
	return out, nil
}

// CreateTask adds a task.
func (s *Server) CreateTask(_ context.Context, r api.CreateTaskRequestObject) (api.CreateTaskResponseObject, error) {
	var t task.Task
	taskFrom(r.Body, &t)
	if err := s.svc.Tasks.Repo().Create(&t); err != nil {
		return nil, err
	}
	return api.CreateTask201JSONResponse(toTask(&t, nil)), nil
}

// GetTask returns a task with its last run.
func (s *Server) GetTask(_ context.Context, r api.GetTaskRequestObject) (api.GetTaskResponseObject, error) {
	t, err := s.svc.Tasks.Repo().Get(r.TaskId)
	if err != nil {
		return nil, err
	}
	v, err := s.task(t)
	return api.GetTask200JSONResponse(v), err
}

// ReplaceTask rewrites a task's schedule.
func (s *Server) ReplaceTask(_ context.Context, r api.ReplaceTaskRequestObject) (api.ReplaceTaskResponseObject, error) {
	t, err := s.svc.Tasks.Repo().Get(r.TaskId)
	if err != nil {
		return nil, err
	}
	taskFrom(r.Body, t)
	if err := s.svc.Tasks.Repo().Update(t); err != nil {
		return nil, err
	}
	v, err := s.task(t)
	return api.ReplaceTask200JSONResponse(v), err
}

// DeleteTask removes a task and its history.
func (s *Server) DeleteTask(_ context.Context, r api.DeleteTaskRequestObject) (api.DeleteTaskResponseObject, error) {
	return api.DeleteTask204Response{}, s.svc.Tasks.Repo().Delete(r.TaskId)
}

// ListTaskRuns pages a task's runs, newest first.
func (s *Server) ListTaskRuns(_ context.Context, r api.ListTaskRunsRequestObject) (api.ListTaskRunsResponseObject, error) {
	if _, err := s.svc.Tasks.Repo().Get(r.TaskId); err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	all, err := s.svc.Tasks.Repo().History(&r.TaskId, offset+limit+1)
	if err != nil {
		return nil, err
	}
	rows, next := slicePage(all, limit, offset)
	return api.ListTaskRuns200JSONResponse{Items: mapAll(rows, toRun), NextOffset: next}, nil
}

func (s *Server) session(v *session.Session) (api.Session, error) {
	plan, err := s.svc.Sessions.Repo().Plan(v.ID)
	if err != nil {
		return api.Session{}, err
	}
	d, err := s.svc.Devices.Repo().Get(v.DeviceID)
	if err != nil {
		return api.Session{}, err
	}
	_, m, err := s.svc.Playback.Media(v.MediaFileID)
	if err != nil {
		return api.Session{}, err
	}
	out := toSession(v, plan, d)
	if out.Playing, err = s.playing(v); err != nil {
		return api.Session{}, err
	}
	if m.DurationMs > 0 {
		out.DurationMs = &m.DurationMs
	}
	if v.CurrentEntry < len(plan) {
		delivered(&out, plan[v.CurrentEntry], m)
		if snap, sel, ok := s.svc.Playback.Live(v.ID); ok {
			out.TranscodeReason = optStr(playback.Reason(m, snap, sel, plan[v.CurrentEntry]))
		}
	}
	if v.EndedAt == nil {
		last, err := s.svc.Sessions.Repo().Samples(v.ID, 1)
		if err != nil {
			return api.Session{}, err
		}
		for _, t := range last {
			out.MeasuredBitrateBps, out.BufferMs, out.StallCount, out.TelemetryAt = &t.MeasuredBitrate, &t.BufferMs, &t.StallCount, &t.At
			out.RungHeight, out.RungBitrateBps = t.RungHeight, t.RungBitrate
		}
	}
	return out, nil
}

// delivered sets the stream fields of out from the plan entry in use.
func delivered(out *api.Session, e *session.PlanEntry, m playback.Media) {
	n := negotiate(e, m)
	if n.Bitrate > 0 {
		out.BitrateBps = &n.Bitrate
	}
	if v := playback.VideoTrack(m); v != nil {
		codec := v.Codec
		if e.VideoAction == session.ActionConvert {
			codec = e.VideoCodec
		}
		out.VideoCodec, out.VideoWidth, out.VideoHeight = &codec, &n.Width, &n.Height
	}
	if a := playback.AudioTrack(m, e.AudioTrackID); a != nil {
		codec := a.Codec
		if e.AudioAction == session.ActionConvert {
			codec = "aac" // what every audio conversion encodes to
		}
		out.AudioCodec = &codec
	}
}

// titled is an item's title and year as the server shows them.
func (s *Server) titled(id uid.ID) (*item.Item, string, *int, error) {
	it, err := s.svc.Items.Repo().Get(id)
	if err != nil {
		return nil, "", nil, err
	}
	title, year := it.ParsedTitle, it.ParsedYear
	m, err := s.svc.Items.Repo().Metadata(id)
	switch {
	case errors.Is(err, db.ErrNotFound):
	case err != nil:
		return nil, "", nil, err
	default:
		title = cmp.Or(m.Title, title)
		if y, err := strconv.Atoi(m.ReleaseDate[:min(4, len(m.ReleaseDate))]); err == nil && year == nil {
			year = &y
		}
	}
	return it, title, year, nil
}

// playing names what a session plays, with the ids of what it belongs to.
func (s *Server) playing(v *session.Session) (api.SessionPlaying, error) {
	it, title, year, err := s.titled(v.ItemID)
	if err != nil {
		return api.SessionPlaying{}, err
	}
	out := api.SessionPlaying{Kind: api.SessionPlayingKind(it.Kind), Title: title, Year: year}
	parent := func(of *item.Item) (*item.Item, string, error) {
		if of == nil || of.ParentID == nil {
			return nil, "", nil
		}
		p, title, _, err := s.titled(*of.ParentID)
		return p, title, err
	}
	switch it.Kind {
	case item.Episode:
		season, _, err := parent(it)
		if err != nil {
			return out, err
		}
		show, title, err := parent(season)
		if err != nil || show == nil {
			return out, err
		}
		out.ShowId, out.ShowTitle, out.SeasonNumber, out.EpisodeNumber = &show.ID, &title, cmp.Or(it.SeasonNumber, season.SeasonNumber), it.EpisodeNumber
	case item.Song:
		album, title, err := parent(it)
		if err != nil || album == nil {
			return out, err
		}
		out.AlbumId, out.AlbumTitle = &album.ID, &title
		artist := cmp.Or(it.ArtistID, album.ParentID)
		if artist != nil {
			_, name, _, err := s.titled(*artist)
			if err != nil {
				return out, err
			}
			out.ArtistId, out.ArtistName = artist, &name
		}
	case item.Video:
		channel, title, err := parent(it)
		if err != nil || channel == nil {
			return out, err
		}
		out.ChannelId, out.ChannelTitle = &channel.ID, &title
	}
	if v.Station {
		out.Kind = api.SessionPlayingKindStation
	}
	if v.StationID != nil {
		st, err := s.svc.Stations.Repo().Get(*v.StationID)
		if err != nil {
			return out, err
		}
		out.StationId, out.StationName = &st.ID, &st.Name
	}
	return out, nil
}

// ListSessions pages sessions newest first, or only the active ones.
func (s *Server) ListSessions(_ context.Context, r api.ListSessionsRequestObject) (api.ListSessionsResponseObject, error) {
	repo := s.svc.Sessions.Repo()
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	var rows []*session.Session
	var next *int
	if or(r.Params.Active, false) {
		all, err := repo.Active()
		if err != nil {
			return nil, err
		}
		rows, next = slicePage(all, limit, offset)
	} else {
		all, err := repo.List(limit+1, offset)
		if err != nil {
			return nil, err
		}
		rows, next = window(all, limit, offset)
	}
	out := api.ListSessions200JSONResponse{Items: []api.Session{}, NextOffset: next}
	for _, v := range rows {
		a, err := s.session(v)
		if err != nil {
			return nil, err
		}
		out.Items = append(out.Items, a)
	}
	return out, nil
}

// GetSession returns a session with its plan.
func (s *Server) GetSession(_ context.Context, r api.GetSessionRequestObject) (api.GetSessionResponseObject, error) {
	v, err := s.svc.Sessions.Repo().Get(r.SessionId)
	if err != nil {
		return nil, err
	}
	a, err := s.session(v)
	return api.GetSession200JSONResponse(a), err
}

// DeleteSession stops a session without a message; one over is left as it
// is.
func (s *Server) DeleteSession(ctx context.Context, r api.DeleteSessionRequestObject) (api.DeleteSessionResponseObject, error) {
	if _, err := s.stop(ctx, r.SessionId, ""); err != nil && !errors.Is(err, errSessionOver) {
		return nil, err
	}
	return api.DeleteSession204Response{}, nil
}

// EndSession stops a session with an optional message to its viewer.
func (s *Server) EndSession(ctx context.Context, r api.EndSessionRequestObject) (api.EndSessionResponseObject, error) {
	v, err := s.stop(ctx, r.SessionId, or(r.Body.Message, ""))
	if err != nil {
		return nil, err
	}
	out, err := s.session(v)
	return api.EndSession200JSONResponse(out), err
}

var errSessionOver = fail(http.StatusConflict, api.ErrorCodeConflict, "the session is already over")

// stop ends a session as an admin and returns it ended.
func (s *Server) stop(ctx context.Context, id uid.ID, message string) (*session.Session, error) {
	v, err := s.svc.Sessions.Repo().Get(id)
	if err != nil {
		return nil, err
	}
	if v.EndedAt != nil {
		return nil, errSessionOver
	}
	if err := s.svc.Playback.Stop(id, message); errors.Is(err, db.ErrNotFound) {
		return nil, errSessionOver
	} else if err != nil {
		return nil, err
	}
	audit(ctx, "Stopped session ", logstore.Session.Of(id, ""))
	return s.svc.Sessions.Repo().Get(id)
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
