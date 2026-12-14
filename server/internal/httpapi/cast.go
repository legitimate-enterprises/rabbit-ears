package httpapi

import (
	"context"
	"errors"
	"mime"
	"path/filepath"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
)

// keyed is the open session a stream key authorizes, for a Cast receiver
// that holds no device token; any other key is not found.
func (s *Server) keyed(key string) (*session.Session, error) {
	v, err := s.svc.Sessions.Repo().ByStreamKey(key)
	if err != nil {
		return nil, errNotFound
	}
	return v, nil
}

// EndStreamPlayback is EndPlayback by stream key.
func (s *Server) EndStreamPlayback(_ context.Context, r api.EndStreamPlaybackRequestObject) (api.EndStreamPlaybackResponseObject, error) {
	v, err := s.keyed(r.StreamKey)
	if err != nil {
		return nil, err
	}
	if r.Params.PositionMs != nil {
		if err := s.recordPosition(v, *r.Params.PositionMs); err != nil {
			return nil, err
		}
	}
	return api.EndStreamPlayback204Response{}, s.svc.Playback.End(v.ID)
}

// ReportStreamPosition is ReportPlaybackPosition by stream key.
func (s *Server) ReportStreamPosition(_ context.Context, r api.ReportStreamPositionRequestObject) (api.ReportStreamPositionResponseObject, error) {
	v, err := s.keyed(r.StreamKey)
	if err != nil {
		return nil, err
	}
	return api.ReportStreamPosition204Response{}, s.reportPosition(v, *r.Body)
}

// reportPosition records a position report and any change of pause.
func (s *Server) reportPosition(v *session.Session, b api.PositionReport) error {
	if err := s.recordPosition(v, b.PositionMs); err != nil {
		return err
	}
	paused := or(b.Paused, false)
	changed, err := s.svc.Sessions.Repo().SetPaused(v.ID, paused, time.Now().UTC())
	if changed {
		s.svc.Playback.Signal(v.ID, map[bool]string{true: live.Paused, false: live.Resumed}[paused])
	}
	return err
}

// RetuneStreamStation is StartStationPlayback by stream key, as the
// session's device and profile with the snapshot and track choice it
// started with. The answer goes to whoever holds the key, so it is given
// no admin's view.
func (s *Server) RetuneStreamStation(ctx context.Context, r api.RetuneStreamStationRequestObject) (api.RetuneStreamStationResponseObject, error) {
	v, err := s.keyed(r.StreamKey)
	if err != nil {
		return nil, err
	}
	snap, sel, ok := s.svc.Playback.Live(v.ID)
	if !v.Station || v.StationID == nil || !ok {
		return nil, errNotFound
	}
	d, err := s.svc.Devices.Repo().Get(v.DeviceID)
	if err != nil {
		return nil, err
	}
	a, err := s.svc.Accounts.Repo().Get(d.AccountID)
	if err != nil {
		return nil, err
	}
	as, signedIn := *d, *a
	as.ProfileID, signedIn.IsAdmin = &v.AccountID, false
	p, err := acting(s.svc, &as, &signedIn)
	if errors.Is(err, service.ErrUnauthenticated) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	onLive := r.Body != nil && or(r.Body.Live, false)
	out, err := s.tuneStation(context.WithValue(ctx, principalKey{}, p), *v.StationID, snap, sel, onLive)
	return api.RetuneStreamStation201JSONResponse(out), err
}

// GetStreamPlayback is the stream of the session's entry in use, for a
// receiver whose media URLs a fallback replaced.
func (s *Server) GetStreamPlayback(_ context.Context, r api.GetStreamPlaybackRequestObject) (api.GetStreamPlaybackResponseObject, error) {
	v, err := s.keyed(r.StreamKey)
	if err != nil {
		return nil, err
	}
	st, err := s.stream(v)
	return api.GetStreamPlayback200JSONResponse(st), err
}

// GetStreamArtwork is the poster of the item the session plays, the one its
// posterUrl names. A live station changes the item under the same key, so
// every use revalidates.
func (s *Server) GetStreamArtwork(ctx context.Context, r api.GetStreamArtworkRequestObject) (api.GetStreamArtworkResponseObject, error) {
	v, err := s.keyed(r.StreamKey)
	if err != nil {
		return nil, err
	}
	it, err := s.svc.Items.Repo().Get(v.ItemID)
	if err != nil {
		return nil, err
	}
	path, err := s.svc.Items.Artwork(ctx, it, item.Audience{}, false)
	if err != nil {
		return nil, err
	}
	f, size, tag, err := openArtwork(path, r.Params.IfNoneMatch)
	out := api.CustomImageImageResponse{ContentType: mime.TypeByExtension(filepath.Ext(path)), ContentLength: size,
		Headers: api.CustomImageResponseHeaders{CacheControl: "private, no-cache", ETag: tag}}
	if err != nil || f == nil {
		return current(out), err
	}
	out.Body = f
	return api.GetStreamArtwork200ImageResponse{CustomImageImageResponse: out}, nil
}
