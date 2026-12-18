package httpapi

import (
	"context"
	"errors"
	"github.com/rabbitears-media/server/server/internal/account"
	"net/http"
	"slices"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/apikey"
	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/mediarequest"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/tmdb"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// requestCaller is p as the request service sees who acts. A device is an
// admin when it holds admin powers; an API key when its access is admin or
// scoped, a scoped key always being created by an admin, and a read or
// write key acts as its account without them.
func requestCaller(p principal) service.Caller {
	if p.key != nil {
		return service.Caller{Profile: p.profile, Admin: p.key.Access == apikey.Admin || p.key.Access == apikey.Scoped}
	}
	// Looser than asAdmin, as the client's Admin menu item: an admin's device
	// switched to another adult still requests as an admin.
	return service.Caller{Profile: p.profile, Admin: p.profile.Kind == account.Adult && p.account.IsAdmin}
}

// fromTMDB is err as the discovery and request operations answer a TMDB call
// that failed: 404 for a title TMDB does not know, 503 for TMDB being down,
// limiting or refusing the saved key.
func fromTMDB(err error) error {
	switch {
	case errors.Is(err, tmdb.ErrNotFound):
		return errNotFound
	case errors.Is(err, tmdb.ErrUnavailable), errors.Is(err, tmdb.ErrRateLimited), errors.Is(err, tmdb.ErrUnauthorized), errors.Is(err, tmdb.ErrNoKey):
		return fail(http.StatusServiceUnavailable, api.ErrorCodeUpstreamUnavailable, "TMDB cannot be asked right now")
	}
	return err
}

// toMediaRequests converts qs for who: only an admin is told the requesters.
func (s *Server) toMediaRequests(who service.Caller, qs []*mediarequest.Request) ([]api.MediaRequest, error) {
	names := map[uid.ID]string{}
	name := func(id uid.ID) (string, error) {
		if n, ok := names[id]; ok {
			return n, nil
		}
		a, err := s.svc.Accounts.Repo().Get(id)
		if err != nil {
			return "", err
		}
		names[id] = a.Name
		return a.Name, nil
	}
	return mapErr(qs, func(q *mediarequest.Request) (api.MediaRequest, error) {
		out := api.MediaRequest{Id: q.ID, Kind: api.TitleKind(q.Kind), TmdbId: q.TMDBID, TvdbId: q.TVDBID, Title: q.Title,
			ReleaseDate: optStr(q.ReleaseDate), PosterUrl: tmdbArt(item.PosterSize, q.PosterPath), Status: api.MediaRequestStatus(q.Status),
			Reason: optStr(q.Reason), ExternalRef: optStr(q.ExternalRef), ImportedAt: q.ImportedAt,
			Seasons: mapAll(q.Seasons, func(v mediarequest.Season) api.MediaRequestSeason {
				return api.MediaRequestSeason{Number: v.Number, Available: v.Available}
			}),
			Mine:      slices.ContainsFunc(q.Requesters, func(r mediarequest.Requester) bool { return r.AccountID == who.Profile.ID }),
			CreatedAt: q.CreatedAt, ModifiedAt: q.ModifiedAt}
		if who.Admin {
			rs, err := mapErr(q.Requesters, func(r mediarequest.Requester) (api.MediaRequestRequester, error) {
				n, err := name(r.AccountID)
				return api.MediaRequestRequester{AccountId: r.AccountID, Name: n, RequestedAt: r.CreatedAt}, err
			})
			if err != nil {
				return out, err
			}
			out.Requesters = &rs
		}
		return out, nil
	})
}

func (s *Server) toMediaRequest(who service.Caller, q *mediarequest.Request) (api.MediaRequest, error) {
	out, err := s.toMediaRequests(who, []*mediarequest.Request{q})
	if err != nil {
		return api.MediaRequest{}, err
	}
	return out[0], nil
}

// tmdbArt is the address of TMDB image path p at size, nil for none.
func tmdbArt(size, p string) *string {
	if p == "" {
		return nil
	}
	return optStr(item.ArtURL + size + p)
}

func (s *Server) ListRequests(ctx context.Context, r api.ListRequestsRequestObject) (api.ListRequestsResponseObject, error) {
	who := requestCaller(caller(ctx))
	qs, err := s.svc.Requests.List(who, string(or(r.Params.Status, "")), or(r.Params.Mine, false))
	if err != nil {
		return nil, err
	}
	items, err := s.toMediaRequests(who, qs)
	return api.ListRequests200JSONResponse{Items: items}, err
}

// CreateRequest answers 201 for a new request and 200 for the existing
// request the caller joined.
func (s *Server) CreateRequest(ctx context.Context, r api.CreateRequestRequestObject) (api.CreateRequestResponseObject, error) {
	who := requestCaller(caller(ctx))
	q, created, err := s.svc.Requests.Create(ctx, who, string(r.Body.Kind), r.Body.TmdbId, or(r.Body.Seasons, nil))
	if err != nil {
		return nil, fromTMDB(err)
	}
	out, err := s.toMediaRequest(who, q)
	if err != nil {
		return nil, err
	}
	if created {
		return api.CreateRequest201JSONResponse(out), nil
	}
	return api.CreateRequest200JSONResponse(out), nil
}

func (s *Server) GetRequest(ctx context.Context, r api.GetRequestRequestObject) (api.GetRequestResponseObject, error) {
	who := requestCaller(caller(ctx))
	q, err := s.svc.Requests.Get(who, r.RequestId)
	if err != nil {
		return nil, err
	}
	out, err := s.toMediaRequest(who, q)
	return api.GetRequest200JSONResponse(out), err
}

func (s *Server) UpdateRequest(ctx context.Context, r api.UpdateRequestRequestObject) (api.UpdateRequestResponseObject, error) {
	who := requestCaller(caller(ctx))
	u := service.RequestUpdate{Reason: r.Body.Reason, ExternalRef: r.Body.ExternalRef, ImportedAt: r.Body.ImportedAt}
	if r.Body.Status != nil {
		u.Status = new(string(*r.Body.Status))
	}
	q, err := s.svc.Requests.Update(ctx, who, r.RequestId, u)
	if err != nil {
		return nil, err
	}
	out, err := s.toMediaRequest(who, q)
	return api.UpdateRequest200JSONResponse(out), err
}

func (s *Server) DeleteRequest(ctx context.Context, r api.DeleteRequestRequestObject) (api.DeleteRequestResponseObject, error) {
	if err := s.svc.Requests.Delete(requestCaller(caller(ctx)), r.RequestId); err != nil {
		return nil, err
	}
	return api.DeleteRequest204Response{}, nil
}
