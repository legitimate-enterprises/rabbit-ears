package httpapi

import (
	"context"
	"net/http"
	"net/url"
	"strings"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
)

// mediaPaths are the paths of the operations that take the media cookie
// (openapi.yaml's mediaCookie scheme), each cookie set on one: a cookie's
// path is no boundary, but keeps it off every other request.
var mediaPaths = []string{BasePath + "/accounts", BasePath + "/artwork", BasePath + "/profiles", BasePath + "/stations"}

// mediaCookies sets a cookie per mediaPaths with value, or clears each
// without one. Their name carries the port the page reached the server at,
// as a browser shares cookies among every port of a host.
func mediaCookies(ctx context.Context, value string) setCookies {
	name, secure := mediaPrefix, false
	if u, err := url.Parse(origin(ctx)); err == nil {
		if u.Port() != "" {
			name += "-" + u.Port()
		}
		secure = strings.EqualFold(u.Scheme, "https")
	}
	age := int(service.MediaCookieLife.Seconds())
	if value == "" {
		age = -1
	}
	cs := make(setCookies, len(mediaPaths))
	for i, p := range mediaPaths {
		//nolint:gosec // Secure whenever the page is https; a server reached by http has no other way
		cs[i] = &http.Cookie{Name: name, Value: value, Path: p, MaxAge: age, HttpOnly: true, Secure: secure, SameSite: http.SameSiteStrictMode}
	}
	return cs
}

// setCookies is a 204 with a Set-Cookie per cookie, which the generated
// responses, holding one header value, cannot send.
type setCookies []*http.Cookie

func (cs setCookies) visit(w http.ResponseWriter) error {
	for _, c := range cs {
		http.SetCookie(w, c)
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (cs setCookies) VisitCreateMediaCookieResponse(w http.ResponseWriter) error { return cs.visit(w) }
func (cs setCookies) VisitSignOutResponse(w http.ResponseWriter) error           { return cs.visit(w) }

// CreateMediaCookie sets the calling device's media cookies.
func (s *Server) CreateMediaCookie(ctx context.Context, _ api.CreateMediaCookieRequestObject) (api.CreateMediaCookieResponseObject, error) {
	v, err := s.svc.MediaCookies.Issue(caller(ctx).device.ID)
	if err != nil {
		return nil, err
	}
	return mediaCookies(ctx, v), nil
}
