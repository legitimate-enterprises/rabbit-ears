package httpapi

import (
	"context"
	"errors"
	"slices"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/youtube"
)

// Who a movie, show or channel is for, and which kids on an allow list
// allow an item. Any adult writes them; a kid active is forbidden.

// markable resolves an item of one of kinds for an adult active on the
// device.
func (s *Server) markable(ctx context.Context, id uid.ID, kinds ...string) (*item.Item, error) {
	if caller(ctx).asKid() {
		return nil, errForbidden
	}
	it, err := s.svc.Items.Repo().Get(id)
	if err != nil || !slices.Contains(kinds, it.Kind) {
		return nil, orNotFound(err)
	}
	return it, nil
}

// SetAudience marks a movie, show or channel for adults, everyone or kids.
func (s *Server) SetAudience(ctx context.Context, r api.SetAudienceRequestObject) (api.SetAudienceResponseObject, error) {
	it, err := s.markable(ctx, r.ItemId, item.Movie, item.Show, item.Channel)
	if err != nil {
		return nil, err
	}
	return api.SetAudience204Response{}, s.svc.Items.Repo().SetAudience(it.ID, string(r.Body.Audience))
}

// ClearAudience hands a movie or show back to its rating and a channel to
// adults.
func (s *Server) ClearAudience(ctx context.Context, r api.ClearAudienceRequestObject) (api.ClearAudienceResponseObject, error) {
	it, err := s.markable(ctx, r.ItemId, item.Movie, item.Show, item.Channel)
	if err != nil {
		return nil, err
	}
	return api.ClearAudience204Response{}, s.svc.Items.Repo().SetAudience(it.ID, "")
}

// toggle marks it as the retired kids' content and for kids toggles do, as
// item.FromKidsContent says.
func (s *Server) toggle(it *item.Item, on bool) error {
	rating := ""
	if m, err := s.svc.Items.Repo().Metadata(it.ID); err == nil {
		rating = m.ContentRating
	} else if !errors.Is(err, db.ErrNotFound) {
		return err
	}
	it.MarkedFor = item.FromKidsContent(it.Kind, rating, it.MarkedFor, on)
	return s.svc.Items.Repo().SetAudience(it.ID, it.MarkedFor)
}

// SetKidsContent is the retired toggle of a movie or show.
func (s *Server) SetKidsContent(ctx context.Context, r api.SetKidsContentRequestObject) (api.SetKidsContentResponseObject, error) {
	it, err := s.markable(ctx, r.ItemId, item.Movie, item.Show)
	if err != nil {
		return nil, err
	}
	if err := s.toggle(it, r.Body.KidsContent); err != nil {
		return nil, err
	}
	v, err := s.item(ctx, it, caller(ctx).asAdmin())
	return api.SetKidsContent200JSONResponse(v), err
}

// ClearKidsContent hands a movie or show back to its rating.
func (s *Server) ClearKidsContent(ctx context.Context, r api.ClearKidsContentRequestObject) (api.ClearKidsContentResponseObject, error) {
	it, err := s.markable(ctx, r.ItemId, item.Movie, item.Show)
	if err != nil {
		return nil, err
	}
	return api.ClearKidsContent204Response{}, s.svc.Items.Repo().SetAudience(it.ID, "")
}

// SetYouTubeChannelForKids is the retired toggle of a channel.
func (s *Server) SetYouTubeChannelForKids(ctx context.Context, r api.SetYouTubeChannelForKidsRequestObject) (api.SetYouTubeChannelForKidsResponseObject, error) {
	ch, err := s.markable(ctx, r.ChannelId, item.Channel)
	if err != nil {
		return nil, err
	}
	if err := s.toggle(ch, r.Body.ForKids); err != nil {
		return nil, err
	}
	v, err := one(s.svc.YouTube.Repo().Channels(youtube.ChannelFilter{ID: &ch.ID, AccountID: &caller(ctx).profile.ID}))
	if err != nil {
		return nil, err
	}
	return api.SetYouTubeChannelForKids200JSONResponse(toYouTubeChannel(v)), nil
}

// ListAllowedFor lists the kids of the device household on an allow list
// that holds the item itself.
func (s *Server) ListAllowedFor(ctx context.Context, r api.ListAllowedForRequestObject) (api.ListAllowedForResponseObject, error) {
	if caller(ctx).asKid() {
		return nil, errForbidden
	}
	if _, err := s.svc.Items.Repo().Get(r.ItemId); err != nil {
		return nil, err
	}
	ids, err := s.svc.Accounts.Repo().AllowedFor(caller(ctx).device.HouseholdID, r.ItemId)
	if ids == nil {
		ids = []uid.ID{}
	}
	return api.ListAllowedFor200JSONResponse{ProfileIds: ids}, err
}
