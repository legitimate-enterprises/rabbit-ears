// Package httpapi serves the REST API under /api/v2. The routes, request
// types and validation rules come from server/api/openapi.yaml; this package
// implements the generated strict interface over the services.
package httpapi

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/sysinfo"
	"github.com/rabbitears-media/server/server/internal/tmdb"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// BasePath is the versioned prefix every route is served under.
const BasePath = "/api/v2"

// Server implements every operation of the spec.
type Server struct {
	svc     *service.Services
	version string
	guard   *guard
	// replay is the guarded chain every API request runs, which replayed
	// actions run too; batches holds a *sync.Mutex per device, so one
	// device's batches replay one at a time.
	replay  http.Handler
	batches sync.Map
	// starts holds a one-slot channel per device: a play or tune ends the
	// device's session before, and a sign-out ends them all, so each is
	// answered before the next can end its session.
	starts sync.Map
}

// turnOn waits its turn to start or end sessions on device, or for ctx to
// end; the release lets the next go.
func (s *Server) turnOn(ctx context.Context, device uid.ID) (func(), error) {
	v, _ := s.starts.LoadOrStore(device, make(chan struct{}, 1))
	turn := v.(chan struct{})
	select {
	case turn <- struct{}{}:
		return func() { <-turn }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// startOn is turnOn for a start, refused once a sign-out that went first
// has revoked the device.
func (s *Server) startOn(ctx context.Context, device uid.ID) (func(), error) {
	done, err := s.turnOn(ctx, device)
	if err != nil {
		return nil, err
	}
	d, err := s.svc.Devices.Repo().Get(device)
	if err == nil && d.RevokedAt != nil {
		err = fail(http.StatusUnauthorized, api.ErrorCodeUnauthorized, "sign in required")
	}
	if err != nil {
		done()
		return nil, err
	}
	return done, nil
}

var _ api.StrictServerInterface = (*Server)(nil)

// NewHandler returns the API router. version is the server's SemVer,
// reported by the health endpoint so clients can check compatibility.
func NewHandler(version string, svc *service.Services) (http.Handler, error) {
	g, err := newGuard(svc)
	if err != nil {
		return nil, err
	}
	s := &Server{svc: svc, version: version, guard: g}
	ops := grantable(g.doc)
	svc.Extensions.Grantable = func(id string) bool { _, ok := ops[id]; return ok }
	svc.Extensions.Kinds = eventKinds(g.doc)
	strict := api.NewStrictHandlerWithOptions(s, []api.StrictMiddlewareFunc{s.announcePlaylists}, api.StrictHTTPServerOptions{
		RequestErrorHandlerFunc:  badRequest,
		ResponseErrorHandlerFunc: responseError,
	})
	inner := api.HandlerWithOptions(strict, api.StdHTTPServerOptions{BaseURL: BasePath, ErrorHandlerFunc: badRequest})
	s.replay = g.wrap(inner)
	mux := http.NewServeMux()
	mux.Handle("/", gzipJSON(s.replay))
	(&streams{svc}).register(mux)
	(&downloadFiles{svc}).register(mux)
	(&extProxy{svc, g}).register(mux)
	return castCORS(mux), nil
}

// castOpen are the paths a Cast receiver's page, of another origin, calls:
// media bytes and the operations a stream key authorizes.
var castOpen = []string{BasePath + "/streams/", BasePath + "/channels/", BasePath + "/playback/streams/"}

// castCORS opens castOpen to every origin. That is safe because the stream
// key in the path is their only authorization: no cookie or token is read,
// and with origin * a browser sends no credentials.
func castCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !slices.ContainsFunc(castOpen, func(p string) bool { return strings.HasPrefix(r.URL.Path, p) }) {
			next.ServeHTTP(w, r)
			return
		}
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges")
		if r.Method == http.MethodOptions {
			h.Set("Access-Control-Allow-Methods", "GET, HEAD, PUT, POST, DELETE")
			h.Set("Access-Control-Allow-Headers", "Range, Content-Type")
			h.Set("Access-Control-Max-Age", "86400")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// GetHealth reports liveness, the server version, and whether first run is
// still to do.
func (s *Server) GetHealth(ctx context.Context, _ api.GetHealthRequestObject) (api.GetHealthResponseObject, error) {
	admins, err := s.svc.Accounts.Repo().AdminCount()
	if err != nil {
		return nil, err
	}
	mails, err := s.svc.Mail.Available()
	if err != nil {
		return nil, err
	}
	out := api.GetHealth200JSONResponse{Status: api.Ok, Version: s.version, SetupRequired: admins == 0, PublicUrl: optStr(s.svc.PublicURL), Development: optTrue(s.svc.Development),
		TimeZone: optStr(sysinfo.TimeZone()), PasswordReset: mails}
	if out.SetupRequired {
		here := fromHomeNetwork(ctx)
		out.SetupFromHere = &here
	}
	if info, err := s.svc.Server.Get(); err == nil {
		out.ServerName = &info.Name
	} else if !errors.Is(err, db.ErrNotFound) {
		return nil, err
	}
	if id, err := s.svc.Server.ID(); err == nil {
		out.ServerId = &id
	} else if !errors.Is(err, db.ErrNotFound) {
		return nil, err
	}
	return out, nil
}

// GetAttribution serves the notice TMDB's terms require clients to show.
func (s *Server) GetAttribution(context.Context, api.GetAttributionRequestObject) (api.GetAttributionResponseObject, error) {
	return api.GetAttribution200JSONResponse{Provider: "TMDB", Text: tmdb.Attribution, Url: "https://www.themoviedb.org"}, nil
}
