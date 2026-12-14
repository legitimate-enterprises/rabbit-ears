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

// mediaName is the media cookie's name at the address the page reached
// the server at: it carries the port, as a browser shares cookies among
// every port of a host.
func mediaName(ctx context.Context) string {
	if u, err := url.Parse(origin(ctx)); err == nil && u.Port() != "" {
		return mediaPrefix + "-" + u.Port()
	}
	return mediaPrefix
}

// mediaPath is the entry of mediaPaths a request to path sends the cookie
// of, "" for none.
func mediaPath(path string) string {
	for _, p := range mediaPaths {
		if path == p || strings.HasPrefix(path, p+"/") {
			return p
		}
	}
	return ""
}

type secureKey struct{}

// securePage reports a page served over https: by the address it reached
// the server at, or by what the browser (Origin) or a proxy, trusted or not,
// says of it. Those may lie, but only toward Secure, which costs a liar the
// cookie; a TLS-terminating proxy not on this host is otherwise unseen.
func securePage(origin string, r *http.Request) bool {
	for _, at := range []string{origin, r.Header.Get("Origin")} {
		if u, err := url.Parse(at); err == nil && strings.EqualFold(u.Scheme, "https") {
			return true
		}
	}
	return strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

// mediaCookies sets a cookie per mediaPaths with the value value gives for
// its name and path, or clears each without one.
func mediaCookies(ctx context.Context, value func(name, path string) (string, error)) (setCookies, error) {
	name, secure := mediaName(ctx), ctx.Value(secureKey{}) == true
	age := int(service.MediaCookieLife.Seconds())
	if value == nil {
		age = -1
	}
	cs := make(setCookies, len(mediaPaths))
	for i, p := range mediaPaths {
		v := ""
		if value != nil {
			var err error
			if v, err = value(name, p); err != nil {
				return nil, err
			}
		}
		//nolint:gosec // Secure whenever the page is https; a server reached by http has no other way
		cs[i] = &http.Cookie{Name: name, Value: v, Path: p, MaxAge: age, HttpOnly: true, Secure: secure, SameSite: http.SameSiteStrictMode}
	}
	return cs, nil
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
	d := caller(ctx).device.ID
	return mediaCookies(ctx, func(name, path string) (string, error) { return s.svc.MediaCookies.Issue(d, name, path) })
}
