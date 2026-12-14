package httpapi

import (
	"context"
	"slices"
	"strings"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/occasion"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func (s *Server) toOccasion(p principal, o *occasion.Occasion) (api.Occasion, error) {
	v := api.Occasion{Id: o.ID, Name: o.Name, DaysBefore: o.DaysBefore, DaysAfter: o.DaysAfter, Active: o.Active,
		KeywordIds: append([]int64{}, o.Keywords...), Phrases: append([]string{}, o.Phrases...), Colors: colorsOf(o), Wash: washOf(o),
		CreatedAt: o.CreatedAt, ModifiedAt: o.ModifiedAt, CreatedBy: o.CreatedBy, ModifiedBy: o.ModifiedBy}
	if o.Month == 0 {
		dates := mapAll(o.Dates, func(d time.Time) openapi_types.Date { return openapi_types.Date{Time: d} })
		v.Dates = &dates
	} else {
		v.Month, v.Day = &o.Month, &o.Day
	}
	return v, s.mask(p, &v.CreatedBy, &v.ModifiedBy)
}

func washOf(o *occasion.Occasion) api.OccasionWash {
	return api.OccasionWash{Strength: o.Wash.Strength, Brightness: o.Wash.Brightness, Sharpness: o.Wash.Sharpness, Reach: o.Wash.Reach}
}

func colorsOf(o *occasion.Occasion) *[]string {
	if len(o.Colors) == 0 {
		return nil
	}
	return &o.Colors
}

// occasionFrom copies the input after checking what the schema cannot:
// one anchor, a day the month has in a leap year, at most one date a year,
// no phrase blank once trimmed, none or three colors. Phrases, colors, a
// wash or active absent are left as o has them.
func occasionFrom(in *api.OccasionInput, o *occasion.Occasion) error {
	if in.Phrases != nil {
		o.Phrases = []string{}
		seen := map[string]bool{}
		for _, p := range *in.Phrases {
			p = strings.TrimSpace(p)
			if p == "" {
				return invalid("phrases", "a phrase is blank")
			}
			if k := strings.ToLower(p); !seen[k] {
				seen[k] = true
				o.Phrases = append(o.Phrases, p)
			}
		}
	}
	if in.Colors != nil {
		if n := len(*in.Colors); n != 0 && n != 3 {
			return invalid("colors", "give three colors, or none")
		}
		o.Colors = *in.Colors
	}
	if w := in.Wash; w != nil {
		o.Wash = &occasion.Wash{Strength: w.Strength, Brightness: w.Brightness, Sharpness: w.Sharpness, Reach: w.Reach}
	}
	o.Dates = nil
	switch {
	case (in.Dates != nil) == (in.Month != nil || in.Day != nil):
		return invalid("dates", "give dates, or a month and day")
	case in.Dates != nil:
		years := map[int]bool{}
		for _, d := range *in.Dates {
			y, m, dd := d.Date()
			if years[y] {
				return invalid("dates", "give at most one date a year")
			}
			years[y] = true
			o.Dates = append(o.Dates, time.Date(y, m, dd, 0, 0, 0, 0, time.UTC))
		}
		slices.SortFunc(o.Dates, time.Time.Compare)
	case in.Month == nil || in.Day == nil:
		return invalid("day", "give a month and day together")
	case time.Date(2028, time.Month(*in.Month), *in.Day, 0, 0, 0, 0, time.UTC).Day() != *in.Day:
		return invalid("day", "not a day of that month")
	}
	o.Name, o.Month, o.Day, o.Active = in.Name, or(in.Month, 0), or(in.Day, 0), or(in.Active, o.Active)
	o.DaysBefore, o.DaysAfter, o.Keywords = in.DaysBefore, in.DaysAfter, in.KeywordIds
	return nil
}

// ListOccasions pages occasions by name, only the active ones but to an
// admin.
func (s *Server) ListOccasions(ctx context.Context, r api.ListOccasionsRequestObject) (api.ListOccasionsResponseObject, error) {
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, err := s.svc.Occasions.Repo().List(limit+1, offset, !caller(ctx).asAdmin())
	if err != nil {
		return nil, err
	}
	rows, next := window(rows, limit, offset)
	items, err := mapErr(rows, func(o *occasion.Occasion) (api.Occasion, error) { return s.toOccasion(caller(ctx), o) })
	return api.ListOccasions200JSONResponse{Items: items, NextOffset: next}, err
}

// CreateOccasion adds an occasion, active unless the input says not.
func (s *Server) CreateOccasion(ctx context.Context, r api.CreateOccasionRequestObject) (api.CreateOccasionResponseObject, error) {
	o := occasion.Occasion{ID: or(r.Body.Id, uid.ID{}), Active: true}
	if err := occasionFrom(r.Body, &o); err != nil {
		return nil, err
	}
	if err := s.svc.Occasions.Repo().Create(&o, actor(ctx)); err != nil {
		return nil, err
	}
	v, err := s.toOccasion(caller(ctx), &o)
	return api.CreateOccasion201JSONResponse(v), err
}

// GetOccasion returns an occasion; one not active only to an admin.
func (s *Server) GetOccasion(ctx context.Context, r api.GetOccasionRequestObject) (api.GetOccasionResponseObject, error) {
	o, err := s.svc.Occasions.Repo().Get(r.OccasionId)
	if err != nil {
		return nil, err
	}
	if !o.Active && !caller(ctx).asAdmin() {
		return nil, db.ErrNotFound
	}
	v, err := s.toOccasion(caller(ctx), o)
	return api.GetOccasion200JSONResponse(v), err
}

// ReplaceOccasion rewrites an occasion; its hand additions and removals
// stay, and so do its phrases or colors when the input leaves them out.
func (s *Server) ReplaceOccasion(ctx context.Context, r api.ReplaceOccasionRequestObject) (api.ReplaceOccasionResponseObject, error) {
	if err := sameID(r.Body.Id, r.OccasionId); err != nil {
		return nil, err
	}
	o, err := s.svc.Occasions.Repo().Get(r.OccasionId)
	if err != nil {
		return nil, err
	}
	if err := occasionFrom(r.Body, o); err != nil {
		return nil, err
	}
	if err := s.svc.Occasions.Repo().Update(o, actor(ctx)); err != nil {
		return nil, err
	}
	v, err := s.toOccasion(caller(ctx), o)
	return api.ReplaceOccasion200JSONResponse(v), err
}

// DeleteOccasion removes an occasion.
func (s *Server) DeleteOccasion(_ context.Context, r api.DeleteOccasionRequestObject) (api.DeleteOccasionResponseObject, error) {
	return api.DeleteOccasion204Response{}, s.svc.Occasions.Repo().Delete(r.OccasionId)
}

// ListOccasionMembers pages every member of an occasion by title, with
// whether a keyword brings it.
func (s *Server) ListOccasionMembers(ctx context.Context, r api.ListOccasionMembersRequestObject) (api.ListOccasionMembersResponseObject, error) {
	if _, err := s.svc.Occasions.Repo().Get(r.OccasionId); err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, err := s.svc.Items.Repo().List(item.Filter{OccasionID: &r.OccasionId, Catalog: true, Limit: limit + 1, Offset: offset})
	if err != nil {
		return nil, err
	}
	out := api.ListOccasionMembers200JSONResponse{Items: []api.OccasionMember{}}
	rows, out.NextOffset = window(rows, limit, offset)
	ids := make([]uid.ID, len(rows))
	for i, it := range rows {
		ids[i] = it.ID
	}
	keyworded, err := s.svc.Occasions.Repo().Keyworded(r.OccasionId, ids)
	if err != nil {
		return nil, err
	}
	items, err := s.items(ctx, rows, true)
	if err != nil {
		return nil, err
	}
	for _, v := range items {
		via := api.OccasionMemberViaAdded
		if keyworded[v.Id] {
			via = api.OccasionMemberViaKeyword
		}
		out.Items = append(out.Items, api.OccasionMember{Item: v, Via: via})
	}
	return out, nil
}

// occasionItem resolves an occasion and an item, each or not found.
func (s *Server) occasionItem(occasionID, itemID uid.ID) (*item.Item, error) {
	if _, err := s.svc.Occasions.Repo().Get(occasionID); err != nil {
		return nil, err
	}
	return s.svc.Items.Repo().Get(itemID)
}

// AddOccasionMember makes a movie or show a member by hand.
func (s *Server) AddOccasionMember(_ context.Context, r api.AddOccasionMemberRequestObject) (api.AddOccasionMemberResponseObject, error) {
	it, err := s.occasionItem(r.OccasionId, r.ItemId)
	if err != nil {
		return nil, err
	}
	if it.Kind != item.Movie && it.Kind != item.Show {
		return nil, invalid("itemId", "only movies and shows are members")
	}
	return api.AddOccasionMember204Response{}, s.svc.Occasions.Repo().AddMember(r.OccasionId, r.ItemId)
}

// RemoveOccasionMember keeps an item out of an occasion.
func (s *Server) RemoveOccasionMember(_ context.Context, r api.RemoveOccasionMemberRequestObject) (api.RemoveOccasionMemberResponseObject, error) {
	if _, err := s.occasionItem(r.OccasionId, r.ItemId); err != nil {
		return nil, err
	}
	return api.RemoveOccasionMember204Response{}, s.svc.Occasions.Repo().RemoveMember(r.OccasionId, r.ItemId)
}

// ListActiveOccasions lists the occasions in season on the client's day
// with a member the profile browses, or with the given item among them.
func (s *Server) ListActiveOccasions(ctx context.Context, r api.ListActiveOccasionsRequestObject) (api.ListActiveOccasionsResponseObject, error) {
	who, err := s.profile(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	y, m, d := r.Params.Date.Date()
	rows, err := s.svc.Occasions.Active(time.Date(y, m, d, 0, 0, 0, 0, time.UTC), who.ID, service.BrowseAudienceFor(who), r.Params.ItemId)
	if err != nil {
		return nil, err
	}
	return api.ListActiveOccasions200JSONResponse{Items: mapAll(rows, toActiveOccasion)}, nil
}

func toActiveOccasion(v service.ActiveOccasion) api.ActiveOccasion {
	out := api.ActiveOccasion{Id: v.ID, Name: v.Name, AnchorDate: openapi_types.Date{Time: v.Anchor},
		FirstDate: openapi_types.Date{Time: v.First}, LastDate: openapi_types.Date{Time: v.Last}, Colors: colorsOf(v.Occasion), Wash: washOf(v.Occasion)}
	if v.Headline != "" {
		out.Headline = &v.Headline
	}
	return out
}
