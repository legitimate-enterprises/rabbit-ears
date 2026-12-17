package httpapi

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/together"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// Watch together: profiles, each on their own device, following one shared
// play state by long polling. The member is the active profile, adult or
// kid, and each member may see the title: the service finds none on a title
// the active profile may not see, nor one the profile is not a member of
// unless it sees every member.

var togetherKinds = []string{item.Movie, item.Episode, item.Video}

// joinWindow is what joinBy and joinMsLeft still state.
const joinWindow = 5 * time.Minute

func togetherCaller(ctx context.Context) together.Member {
	p := caller(ctx)
	return together.Member{AccountID: p.profile.ID, DeviceID: p.device.ID}
}

func togetherError(err error) error {
	switch {
	case errors.Is(err, service.ErrTogetherConflict):
		return fail(409, api.ErrorCodeConflict, err.Error())
	case errors.Is(err, service.ErrNotMember):
		return errForbidden
	}
	return err
}

func (s *Server) toWatchTogether(ctx context.Context, v service.Shared) (api.WatchTogether, error) {
	w := v.W
	it, title, _, err := s.titled(w.ItemID)
	if err != nil {
		return api.WatchTogether{}, err
	}
	joinBy := w.OpenedAt.Add(joinWindow)
	var left int64
	if v.Status() == service.Waiting {
		left = max(0, joinBy.Sub(v.At).Milliseconds())
	}
	out := api.WatchTogether{Id: w.ID, ItemId: w.ItemID, Kind: api.WatchTogetherKind(it.Kind), Title: title,
		Status: api.WatchTogetherStatus(v.Status()), Started: w.StartedAt != nil, Members: []api.WatchTogetherMember{},
		JoinBy: joinBy, JoinMsLeft: left, Playing: w.Playing, PositionMs: v.PositionMs(), Version: w.Version,
		ServerTime: v.At, OpenedAt: w.OpenedAt, EndedAt: w.EndedAt, ServerTimeMs: v.At.UnixMilli(), EffectiveAtMs: w.PositionAt.UnixMilli(),
		EffectivePositionMs: w.PositionMs}
	names := map[uid.ID]string{}
	devices := map[uid.ID]string{}
	for i, m := range v.Members {
		a, err := s.svc.Accounts.Repo().Get(m.AccountID)
		if err != nil {
			return out, err
		}
		d, err := s.svc.Devices.Repo().Get(m.DeviceID)
		if err != nil {
			return out, err
		}
		here := d.ID == caller(ctx).device.ID
		names[m.AccountID], devices[m.DeviceID] = a.Name, d.Name
		row := api.WatchTogetherMember{AccountId: a.ID, Name: a.Name, Color: new(a.ShownColor()), Role: role(i),
			DeviceName: d.Name, Platform: api.Platform(d.Platform), Present: v.Present(m), JoinedAt: m.JoinedAt, ThisDevice: &here}
		// A member whose tie to the caller ended mid-session keeps a name but
		// no picture the caller could not fetch.
		if row.AvatarUrl, err = s.shownAvatarURL(ctx, a); err != nil {
			return out, err
		}
		out.Members = append(out.Members, row)
	}
	if v.Hold != nil {
		out.Hold = &api.WatchTogetherHold{Id: v.Hold.ID, PositionMs: v.Hold.PositionMs, Devices: []api.WatchTogetherHoldDevice{}}
		for _, d := range v.Hold.Devices {
			row := api.WatchTogetherHoldDevice{AccountId: d.Member.AccountID, Name: names[d.Member.AccountID],
				Status: api.WatchTogetherHoldStatus(d.Status), ThisDevice: d.Member.DeviceID == caller(ctx).device.ID}
			// A profile on two devices is told apart by device.
			if slices.ContainsFunc(v.Members, func(o *together.Member) bool {
				return o.AccountID == d.Member.AccountID && o.DeviceID != d.Member.DeviceID
			}) {
				row.DeviceName = new(devices[d.Member.DeviceID])
			}
			out.Hold.Devices = append(out.Hold.Devices, row)
		}
	}
	// The pauser may have left, and a member who joined since may not see them.
	if w.PausedBy != nil && !w.Playing {
		shown, err := s.shows(ctx, *w.PausedBy)
		if err != nil {
			return out, err
		}
		if shown {
			a, err := s.svc.Accounts.Repo().Get(*w.PausedBy)
			if err != nil {
				return out, err
			}
			out.PausedById, out.PausedByName = &a.ID, &a.Name
		}
	}
	if out.CreatedBy, out.ModifiedBy, err = s.editors(ctx, w.CreatedBy, w.ModifiedBy); err != nil {
		return out, err
	}
	// The member who ended it may since have been deleted.
	if w.EndedBy != nil {
		if a, err := s.svc.Accounts.Repo().Get(*w.EndedBy); err == nil {
			out.EndedById, out.EndedByName = &a.ID, &a.Name
		} else if !errors.Is(err, db.ErrNotFound) {
			return out, err
		}
	}
	return out, nil
}

func role(i int) api.WatchTogetherRole { //nolint:staticcheck // still stated for clients written before lobbies
	if i == 0 {
		return api.Host
	}
	return api.Guest
}

// OpenWatchTogether opens a lobby on a title, paused where the opener would
// resume it.
func (s *Server) OpenWatchTogether(ctx context.Context, r api.OpenWatchTogetherRequestObject) (api.OpenWatchTogetherResponseObject, error) {
	host := togetherCaller(ctx)
	it, err := s.seen(ctx, r.Body.ItemId)
	if err != nil {
		return nil, err
	}
	if !slices.Contains(togetherKinds, it.Kind) {
		return nil, invalid("itemId", "watch together plays a movie, an episode or a video")
	}
	var pos int64
	if ws, err := s.svc.WatchStates.Repo().Get(host.AccountID, it.ID); err == nil {
		pos = ws.PositionMs
	}
	// From "Playing on", it opens where the profile's other device is.
	from := r.Body.FromSessionId
	if from != nil {
		sess, err := s.svc.Sessions.Repo().Get(*from)
		if err != nil || sess.AccountID != host.AccountID || sess.DeviceID == host.DeviceID || sess.ItemID != it.ID || sess.EndedAt != nil || sess.Station {
			return nil, invalid("fromSessionId", "must be the profile's open session on this item on another device")
		}
		pos = sess.PositionMs
	}
	v, err := s.svc.Together.Open(caller(ctx).device.HouseholdID, it.ID, host, pos, from)
	if err != nil {
		return nil, err
	}
	out, err := s.toWatchTogether(ctx, v)
	return api.OpenWatchTogether201JSONResponse(out), err
}

// ListWatchTogethers pages the open ones the caller finds, on the titles
// the caller may see.
func (s *Server) ListWatchTogethers(ctx context.Context, r api.ListWatchTogethersRequestObject) (api.ListWatchTogethersResponseObject, error) {
	out := api.ListWatchTogethers200JSONResponse{Items: []api.WatchTogether{}}
	me := togetherCaller(ctx)
	all, err := s.svc.Together.List(me.AccountID, r.Params.ItemId, audience(ctx))
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	for _, v := range rows {
		w, err := s.toWatchTogether(ctx, v)
		if err != nil {
			return nil, err
		}
		out.Items = append(out.Items, w)
	}
	out.NextOffset = next
	return out, nil
}

// reportNeeds hands the service what the calling device says it needs,
// and whether it waits for everyone.
func (s *Server) reportNeeds(id uid.ID, me together.Member, rttMs, floorMs *int, waits *bool) {
	conv := func(n *int) *int64 {
		if n == nil {
			return nil
		}
		v := int64(*n)
		return &v
	}
	s.svc.Together.Report(id, me.DeviceID, conv(rttMs), conv(floorMs), waits != nil && *waits)
}

// GetWatchTogether is the members' poll, held for a change with
// afterVersion.
func (s *Server) GetWatchTogether(ctx context.Context, r api.GetWatchTogetherRequestObject) (api.GetWatchTogetherResponseObject, error) {
	me := togetherCaller(ctx)
	after, err := renamed("afterVersion", r.Params.AfterVersion, "after", r.Params.After)
	if err != nil {
		return nil, err
	}
	s.reportNeeds(r.WatchTogetherId, me, r.Params.RttMs, r.Params.FloorMs, r.Params.Waits)
	var v service.Shared
	if after != nil {
		v, err = s.svc.Together.Wait(ctx, me.AccountID, r.WatchTogetherId, *after, audience(ctx))
	} else {
		v, err = s.svc.Together.Poll(me.AccountID, r.WatchTogetherId, audience(ctx))
	}
	if err != nil {
		return nil, err
	}
	out, err := s.toWatchTogether(ctx, v)
	return api.GetWatchTogether200JSONResponse(out), err
}

// LeaveWatchTogether takes the calling device out, or ends it for all.
func (s *Server) LeaveWatchTogether(ctx context.Context, r api.LeaveWatchTogetherRequestObject) (api.LeaveWatchTogetherResponseObject, error) {
	me := togetherCaller(ctx)
	return api.LeaveWatchTogether204Response{}, togetherError(s.svc.Together.Leave(me.AccountID, me.DeviceID, r.WatchTogetherId,
		r.Params.Scope == nil || *r.Params.Scope == api.LeaveWatchTogetherParamsScopeEveryone, audience(ctx)))
}

// JoinWatchTogether makes the caller a member on this device.
func (s *Server) JoinWatchTogether(ctx context.Context, r api.JoinWatchTogetherRequestObject) (api.JoinWatchTogetherResponseObject, error) {
	me := togetherCaller(ctx)
	v, err := s.svc.Together.Join(r.WatchTogetherId, me, audience(ctx), r.Params.Waits != nil && *r.Params.Waits)
	if err != nil {
		return nil, togetherError(err)
	}
	out, err := s.toWatchTogether(ctx, v)
	return api.JoinWatchTogether200JSONResponse(out), err
}

// SetWatchTogetherState applies a member's play, pause or seek to all.
func (s *Server) SetWatchTogetherState(ctx context.Context, r api.SetWatchTogetherStateRequestObject) (api.SetWatchTogetherStateResponseObject, error) {
	me := togetherCaller(ctx)
	s.reportNeeds(r.WatchTogetherId, me, r.Params.RttMs, r.Params.FloorMs, r.Params.Waits)
	v, err := s.svc.Together.SetState(me.AccountID, r.WatchTogetherId, r.Body.Playing, r.Body.PositionMs, audience(ctx))
	if err != nil {
		return nil, togetherError(err)
	}
	out, err := s.toWatchTogether(ctx, v)
	return api.SetWatchTogetherState200JSONResponse(out), err
}

// ReportWatchTogetherReadiness records the calling device's status in a
// hold.
func (s *Server) ReportWatchTogetherReadiness(ctx context.Context, r api.ReportWatchTogetherReadinessRequestObject) (api.ReportWatchTogetherReadinessResponseObject, error) {
	me := togetherCaller(ctx)
	v, err := s.svc.Together.Ready(me.AccountID, me.DeviceID, r.WatchTogetherId, r.Body.HoldId, string(r.Body.Status), audience(ctx))
	if err != nil {
		return nil, togetherError(err)
	}
	out, err := s.toWatchTogether(ctx, v)
	return api.ReportWatchTogetherReadiness200JSONResponse(out), err
}
