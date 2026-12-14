package httpapi

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playback"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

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
			out.MeasuredBitrate, out.BufferMs, out.StallCount, out.TelemetryAt = &t.MeasuredBitrate, &t.BufferMs, &t.StallCount, &t.At
			out.RungHeight, out.RungBitrate = t.RungHeight, t.RungBitrate
		}
	}
	out.MeasuredBitrateBps, out.RungBitrateBps, out.BitrateBps = out.MeasuredBitrate, out.RungBitrate, out.Bitrate
	return out, nil
}

// delivered sets the stream fields of out from the plan entry in use.
func delivered(out *api.Session, e *session.PlanEntry, m playback.Media) {
	n := negotiate(e, m)
	if n.Bitrate > 0 {
		out.Bitrate = &n.Bitrate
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
