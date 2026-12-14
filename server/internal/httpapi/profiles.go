package httpapi

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/homerow"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/household"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// member resolves a member of the device household, anything else being not
// found. While a kid is active, every other profile is forbidden.
func (s *Server) member(ctx context.Context, id uid.ID) (*account.Account, error) {
	a, err := s.svc.Accounts.Profile(caller(ctx).device.HouseholdID, id)
	if err == nil && caller(ctx).asKid() && id != caller(ctx).profile.ID {
		return nil, errForbidden
	}
	return a, err
}

// profile resolves a profile whose own data the calling device reaches: its
// active profile or, while an adult is active, a kid of its household.
// Another adult's is not found; the device reaches it by switching to them,
// which asks their PIN.
func (s *Server) profile(ctx context.Context, id uid.ID) (*account.Account, error) {
	a, err := s.member(ctx, id)
	if err == nil && a.Kind == account.Adult && a.ID != caller(ctx).profile.ID {
		return nil, errNotFound
	}
	return a, err
}

// managed resolves a profile an adult of the device household active on it
// may change.
func (s *Server) managed(ctx context.Context, id uid.ID) (*account.Account, error) {
	a, err := s.member(ctx, id)
	if err == nil && !caller(ctx).manages() {
		return nil, errForbidden
	}
	return a, err
}

// pinTarget resolves a kid, or the active adult themselves: each adult owns
// their PIN, present or not.
func (s *Server) pinTarget(ctx context.Context, id uid.ID) (*account.Account, error) {
	if p := caller(ctx); id == p.profile.ID && !p.asKid() {
		return p.profile, nil
	}
	a, err := s.managed(ctx, id)
	if err == nil && a.Kind == account.Adult {
		return nil, errForbidden
	}
	return a, err
}

func (s *Server) kid(ctx context.Context, id uid.ID) (*account.Account, error) {
	a, err := s.managed(ctx, id)
	if err == nil && a.Kind != account.Kid {
		return nil, errForbidden
	}
	return a, err
}

// kidFrom applies a kid's form; a color left out is kept.
func kidFrom(in *api.ProfileInput, a *account.Account) error {
	if in.Color != nil {
		if !account.ValidColor(*in.Color) {
			return invalid("color", "not a profile color")
		}
		a.Color = *in.Color
	}
	a.Name, a.Birthday = in.Name, fromDate(&in.Birthday)
	a.FilterMode = filterModeFrom(in.FilterMode, a)
	a.MovieCeiling, a.TVCeiling = enumStr(in.MovieCeiling), enumStr(in.TvCeiling)
	suggestCeilings(a)
	return nil
}

// filterModeFrom is the mode a form asks for. Left out it keeps the stored
// one, so an incomplete request never widens what a kid sees; a new
// account has none stored and starts on ratings.
func filterModeFrom(in *api.FilterMode, a *account.Account) string {
	return string(or(in, api.FilterMode(cmp.Or(a.FilterMode, account.FilterRatings))))
}

// suggestCeilings gives a kid under ratings the ceilings suggested for their
// age where none is set. A kid with no birthday has no age to suggest from.
func suggestCeilings(a *account.Account) {
	if a.FilterMode != account.FilterRatings || a.Birthday == nil {
		return
	}
	movie, tv := account.SuggestCeilings(account.Age(*a.Birthday, time.Now().UTC()))
	a.MovieCeiling, a.TVCeiling = cmp.Or(a.MovieCeiling, movie), cmp.Or(a.TVCeiling, tv)
}

// GetMe describes the calling device and whom it may play as.
func (s *Server) GetMe(ctx context.Context, _ api.GetMeRequestObject) (api.GetMeResponseObject, error) {
	me, err := s.me(caller(ctx))
	if err != nil {
		return nil, err
	}
	as := []*api.Account{&me.Account}
	for i := range me.Profiles {
		as = append(as, &me.Profiles[i])
	}
	s.withAvatars(ctx, as...)
	return api.GetMe200JSONResponse(me), nil
}

// placed fills, on profiles shown on a device of a household, how many
// households each is in, whether an adult is only present in that one, and
// its Home rows.
func (s *Server) placed(householdID uid.ID, as ...*api.Account) error {
	for _, a := range as {
		hs, err := s.svc.Accounts.Repo().Households(&account.Account{ID: a.Id, HouseholdID: a.HouseholdId})
		if err != nil {
			return err
		}
		n, present := len(hs), a.Kind == api.Adult && (a.HouseholdId == nil || *a.HouseholdId != householdID)
		a.Households, a.Present = &n, &present
		rows, err := s.svc.Accounts.HomeRows(a.Id)
		if err != nil {
			return err
		}
		home := make([]api.HomeRowSetting, len(rows))
		for i, r := range rows {
			home[i] = api.HomeRowSetting{Kind: api.HomeRowSettingKind(r.Kind), Enabled: r.Enabled}
		}
		a.HomeRows = &home
	}
	return nil
}

// shown is toAccount for a device of the calling household.
func (s *Server) shown(ctx context.Context, a *account.Account) (api.Account, error) {
	out, err := s.toAccount(caller(ctx), a)
	if err != nil {
		return out, err
	}
	return out, s.placed(caller(ctx).device.HouseholdID, &out)
}

// SetProfilePreferences sets a profile's color, autoplay, skip amounts,
// Home rows and languages, an adult's own or a kid's of the household, and
// whether an adult hides kids' content, their own. An active kid sets their
// own autoplay, skip amounts, Home rows and languages alone.
func (s *Server) SetProfilePreferences(ctx context.Context, r api.SetProfilePreferencesRequestObject) (api.SetProfilePreferencesResponseObject, error) {
	a, err := s.member(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	self := a.ID == caller(ctx).profile.ID
	if caller(ctx).asKid() && (r.Body.Color != nil || r.Body.HideKidsContent != nil) || !self && !caller(ctx).manages() ||
		!self && a.Kind == account.Adult || r.Body.HideKidsContent != nil && a.Kind != account.Adult {
		return nil, errForbidden
	}
	if c := r.Body.Color; c != nil {
		if !account.ValidColor(*c) {
			return nil, invalid("color", "not a profile color")
		}
		a.Color = *c
	}
	a.HideKidsContent = or(r.Body.HideKidsContent, a.HideKidsContent)
	a.NoAutoplay = !or(r.Body.Autoplay, !a.NoAutoplay)
	a.SkipForwardSeconds = int(or(r.Body.SkipForwardSeconds, api.SkipSeconds(a.SkipForwardSeconds)))
	a.SkipBackSeconds = int(or(r.Body.SkipBackSeconds, api.SkipSeconds(a.SkipBackSeconds)))
	a.AudioLanguage = or(r.Body.AudioLanguage, a.AudioLanguage)
	a.SubtitleLanguage = or(r.Body.SubtitleLanguage, a.SubtitleLanguage)
	var home []homerow.Row
	if r.Body.HomeRows != nil {
		home = []homerow.Row{}
		for _, v := range *r.Body.HomeRows {
			if slices.ContainsFunc(home, func(h homerow.Row) bool { return h.Kind == string(v.Kind) }) {
				return nil, invalid("homeRows", "lists "+string(v.Kind)+" twice")
			}
			home = append(home, homerow.Row{Kind: string(v.Kind), Enabled: v.Enabled})
		}
	}
	if err := s.svc.Accounts.SetPreferences(a, home, actor(ctx)); err != nil {
		return nil, err
	}
	if err := s.profileChanged(a); err != nil {
		return nil, err
	}
	out, err := s.shown(ctx, a)
	s.withAvatars(ctx, &out)
	return api.SetProfilePreferences200JSONResponse(out), err
}

// profileChanged tells the devices of each of a's households that it changed.
func (s *Server) profileChanged(a *account.Account) error {
	hs, err := s.svc.Accounts.Repo().Households(a)
	if err == nil {
		s.householdChanged(hs...)
	}
	return err
}

func (s *Server) me(p principal) (api.Me, error) {
	locked := p.device.LockedAt != nil
	out := api.Me{Device: toDevice(p.device), ActiveProfileId: p.profile.ID, Locked: &locked}
	var err error
	if out.Account, err = s.toAccount(p, p.account); err != nil {
		return out, err
	}
	id, err := s.svc.Server.ID()
	if err != nil {
		return out, err
	}
	k, err := s.svc.Server.Key()
	if err != nil {
		return out, err
	}
	out.ServerKey = &api.ServerKey{ServerId: id, SpkiSha256: k.SPKISHA256(), Certificate: k.PEM()}
	h, err := s.svc.Households.Repo().Get(p.device.HouseholdID)
	if err != nil {
		return out, err
	}
	hh, err := s.toHousehold(p, h)
	if err != nil {
		return out, err
	}
	out.Household = &hh
	members, err := s.svc.Accounts.Repo().ByHousehold(h.ID)
	out.Profiles = []api.Account{}
	if err != nil {
		return out, err
	}
	for _, m := range members {
		if !m.Pending() || h.AdultID == p.profile.ID {
			v, err := s.toAccount(p, m)
			if err != nil {
				return out, err
			}
			out.Profiles = append(out.Profiles, v)
		}
	}
	as := []*api.Account{&out.Account}
	for i := range out.Profiles {
		as = append(as, &out.Profiles[i])
	}
	return out, s.placed(h.ID, as...)
}

// MoveDevice moves the calling device to another household its adult is in.
// It acts as that adult again, its playback ends and it leaves Watch
// together, as what they showed belongs to the household it left.
func (s *Server) MoveDevice(ctx context.Context, r api.MoveDeviceRequestObject) (api.MoveDeviceResponseObject, error) {
	p := caller(ctx)
	if !p.asSelf() {
		return nil, errForbidden
	}
	in, err := s.svc.Accounts.Repo().In(p.account.ID, r.Body.HouseholdId)
	if err != nil || !in {
		return nil, orNotFound(err)
	}
	if err := s.svc.Devices.Repo().Move(p.device.ID, r.Body.HouseholdId); err != nil {
		return nil, err
	}
	if err := s.svc.Together.LeaveDevice(p.device.ID, nil); err != nil {
		return nil, err
	}
	return api.MoveDevice204Response{}, s.svc.Playback.EndDevice(p.device.ID)
}

// signedOut finishes signing out the devices a change revoked, as sign-out
// does: the sessions it ended free their encoders, and the devices leave
// Watch together and lose their local check. Those it sent back to Who's
// watching leave Watch together too.
func (s *Server) signedOut(out *service.SignedOut, err error) error {
	if err != nil {
		return err
	}
	for _, id := range out.Sessions {
		s.svc.Playback.Closed(id)
	}
	for _, id := range out.Devices {
		s.svc.Local.Forget(id)
		if err := s.svc.Together.LeaveDevice(id, nil); err != nil {
			return err
		}
	}
	for _, id := range out.Reset {
		if err := s.svc.Together.LeaveDevice(id, nil); err != nil {
			return err
		}
	}
	return nil
}

// ListProfiles lists the device household, owner first. Pending adults are
// shown to the owner only, with when their code expires.
func (s *Server) ListProfiles(ctx context.Context, _ api.ListProfilesRequestObject) (api.ListProfilesResponseObject, error) {
	p := caller(ctx)
	h, err := s.svc.Households.Repo().Get(p.device.HouseholdID)
	if err != nil {
		return nil, err
	}
	members, err := s.svc.Accounts.Repo().ByHousehold(h.ID)
	if err != nil {
		return nil, err
	}
	out := []api.Account{}
	now := time.Now().UTC()
	for _, m := range members {
		v, err := s.toAccount(p, m)
		if err != nil {
			return nil, err
		}
		s.withAvatars(ctx, &v)
		if err := s.placed(h.ID, &v); err != nil {
			return nil, err
		}
		if m.Pending() {
			if h.AdultID != p.profile.ID {
				continue
			}
			codes, err := s.svc.JoinCodes.Repo().ByAccount(m.ID)
			if err != nil {
				return nil, err
			}
			for _, j := range codes {
				if j.Usable(now) {
					v.InviteExpiresAt = &j.ExpiresAt
					break
				}
			}
		}
		out = append(out, v)
	}
	return api.ListProfiles200JSONResponse{Items: out}, nil
}

// CreateProfile adds a kid to the device household.
func (s *Server) CreateProfile(ctx context.Context, r api.CreateProfileRequestObject) (api.CreateProfileResponseObject, error) {
	if !caller(ctx).manages() {
		return nil, errForbidden
	}
	hh := caller(ctx).device.HouseholdID
	a := account.Account{Kind: account.Kid, HouseholdID: &hh}
	if err := kidFrom(r.Body, &a); err != nil {
		return nil, err
	}
	if r.Body.Id != nil {
		a.ID = *r.Body.Id
	}
	if err := s.svc.Accounts.Repo().Create(&a, actor(ctx)); err != nil {
		return nil, err
	}
	s.householdChanged(hh)
	out, err := s.shown(ctx, &a)
	return api.CreateProfile201JSONResponse(out), err
}

// GetProfile returns one member of the device household.
func (s *Server) GetProfile(ctx context.Context, r api.GetProfileRequestObject) (api.GetProfileResponseObject, error) {
	a, err := s.member(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	if a.Pending() {
		h, err := s.svc.Households.Repo().Get(caller(ctx).device.HouseholdID)
		if err != nil {
			return nil, err
		}
		if h.AdultID != caller(ctx).profile.ID {
			return nil, db.ErrNotFound
		}
	}
	out, err := s.shown(ctx, a)
	s.withAvatars(ctx, &out)
	return api.GetProfile200JSONResponse(out), err
}

// ReplaceProfile rewrites a kid of the device household.
func (s *Server) ReplaceProfile(ctx context.Context, r api.ReplaceProfileRequestObject) (api.ReplaceProfileResponseObject, error) {
	if err := sameID(r.Body.Id, r.ProfileId); err != nil {
		return nil, err
	}
	a, err := s.kid(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	if err := kidFrom(r.Body, a); err != nil {
		return nil, err
	}
	if err := s.svc.Accounts.Repo().Update(a, actor(ctx)); err != nil {
		return nil, err
	}
	if err := s.profileChanged(a); err != nil {
		return nil, err
	}
	out, err := s.shown(ctx, a)
	return api.ReplaceProfile200JSONResponse(out), err
}

// DeleteProfile takes a kid, an adult present in it or, for the owner,
// another adult out of the device household; a present adult may take
// themselves out. A profile another household holds only leaves this one;
// any other is deleted, its devices with it.
func (s *Server) DeleteProfile(ctx context.Context, r api.DeleteProfileRequestObject) (api.DeleteProfileResponseObject, error) {
	p := caller(ctx)
	a, err := s.managed(ctx, r.ProfileId)
	if p.present() && r.ProfileId == p.profile.ID {
		a, err = p.profile, nil
	}
	if err != nil {
		return nil, err
	}
	hh := p.device.HouseholdID
	present := a.Kind == account.Adult && (a.HouseholdID == nil || *a.HouseholdID != hh)
	if a.Kind == account.Adult && !present {
		h, err := s.owner(ctx)
		if err != nil {
			return nil, err
		}
		if a.ID == h.AdultID {
			return nil, errForbidden
		}
	}
	hs, err := s.svc.Accounts.Repo().Households(a)
	if err != nil {
		return nil, err
	}
	if len(hs) > 1 || present {
		if err := s.signedOut(s.svc.Households.Leave(a, hh, actor(ctx))); err != nil {
			return nil, err
		}
		s.householdChanged(hh)
		return api.DeleteProfile204Response{}, nil
	}
	return api.DeleteProfile204Response{}, s.deleteAccount(a)
}

// owner returns the device household when its owner is the active profile.
func (s *Server) owner(ctx context.Context) (*household.Household, error) {
	h, err := s.svc.Households.Repo().Get(caller(ctx).device.HouseholdID)
	if err == nil && h.AdultID != caller(ctx).profile.ID {
		return nil, errForbidden
	}
	return h, err
}

// ownerManaged resolves a member of the device household other than its
// owner, for the owner active on the device.
func (s *Server) ownerManaged(ctx context.Context, id uid.ID) (*account.Account, error) {
	a, err := s.managed(ctx, id)
	if err != nil {
		return nil, err
	}
	h, err := s.owner(ctx)
	if err == nil && a.ID == h.AdultID {
		return nil, errForbidden
	}
	return a, err
}

// ResendProfileJoinCode replaces a pending adult's code with a new one.
func (s *Server) ResendProfileJoinCode(ctx context.Context, r api.ResendProfileJoinCodeRequestObject) (api.ResendProfileJoinCodeResponseObject, error) {
	a, err := s.ownerManaged(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	var joinCodeID *uid.ID
	if r.Body != nil {
		joinCodeID = r.Body.JoinCodeId
	}
	j, err := s.svc.Auth.ResendJoinCode(a, int(api.HouseholdAdultInputExpiresInDaysN7), joinCodeID, actor(ctx))
	if err != nil {
		return nil, err
	}
	audit(ctx, "Resent the join code of ", logstore.Profile.Of(a.ID, a.Name))
	v, err := s.toAccount(caller(ctx), a)
	return api.ResendProfileJoinCode201JSONResponse{Account: v, JoinCode: toJoinCode(j)}, err
}

// MakeProfileAdult turns a kid into a pending adult with a code to hand them.
func (s *Server) MakeProfileAdult(ctx context.Context, r api.MakeProfileAdultRequestObject) (api.MakeProfileAdultResponseObject, error) {
	a, err := s.ownerManaged(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	j, out, err := s.svc.Auth.MakeAdult(a, caller(ctx).device.HouseholdID, string(r.Body.Email),
		int(or(r.Body.ExpiresInDays, api.MakeAdultInputExpiresInDaysN7)), r.Body.JoinCodeId, actor(ctx))
	if err := s.signedOut(out, err); err != nil {
		return nil, err
	}
	audit(ctx, "Made ", logstore.Profile.Of(a.ID, a.Name), " an adult")
	v, err := s.toAccount(caller(ctx), a)
	return api.MakeProfileAdult201JSONResponse{Account: v, JoinCode: toJoinCode(j)}, err
}

// AddHouseholdAdult is the owner adding a pending adult to their household,
// with the join code to hand them.
func (s *Server) AddHouseholdAdult(ctx context.Context, r api.AddHouseholdAdultRequestObject) (api.AddHouseholdAdultResponseObject, error) {
	h, err := s.owner(ctx)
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
	return api.AddHouseholdAdult201JSONResponse{Account: v, JoinCode: toJoinCode(j)}, err
}

// ListAllowedItems returns a profile's manual allow list.
func (s *Server) ListAllowedItems(ctx context.Context, r api.ListAllowedItemsRequestObject) (api.ListAllowedItemsResponseObject, error) {
	if _, err := s.profile(ctx, r.ProfileId); err != nil {
		return nil, err
	}
	ids, err := s.svc.Accounts.Repo().Allowed(r.ProfileId)
	if ids == nil {
		ids = []uid.ID{}
	}
	return api.ListAllowedItems200JSONResponse{ItemIds: ids}, err
}

// AllowItem adds an existing item to a kid's allow list.
func (s *Server) AllowItem(ctx context.Context, r api.AllowItemRequestObject) (api.AllowItemResponseObject, error) {
	if _, err := s.kid(ctx, r.ProfileId); err != nil {
		return nil, err
	}
	if _, err := s.svc.Items.Repo().Get(r.ItemId); err != nil {
		return nil, err
	}
	return api.AllowItem204Response{}, s.svc.Accounts.Repo().Allow(r.ProfileId, r.ItemId)
}

// DisallowItem removes an item from the allow list.
func (s *Server) DisallowItem(ctx context.Context, r api.DisallowItemRequestObject) (api.DisallowItemResponseObject, error) {
	if _, err := s.profile(ctx, r.ProfileId); err != nil {
		return nil, err
	}
	if !caller(ctx).manages() {
		return nil, errForbidden
	}
	return api.DisallowItem204Response{}, s.svc.Accounts.Repo().Disallow(r.ProfileId, r.ItemId)
}

// SuggestCeilings answers the Add a kid form's birthday hint.
func (s *Server) SuggestCeilings(_ context.Context, r api.SuggestCeilingsRequestObject) (api.SuggestCeilingsResponseObject, error) {
	age := account.Age(r.Params.Birthday.Time, time.Now().UTC())
	movie, tv := account.SuggestCeilings(age)
	return api.SuggestCeilings200JSONResponse{Age: age, MovieCeiling: api.MovieRating(movie), TvCeiling: api.TvRating(tv)}, nil
}
