package httpapi

import (
	"context"
	"errors"
	"mime"
	"net/http"
	"net/http/httputil"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/logstore"
	"github.com/rabbitears-media/server/server/internal/service"
)

// Proxied calls to an extension must answer within these.
var (
	extUITimeout  = 10 * time.Second
	extAPITimeout = 30 * time.Second
)

// extProxy serves an extension's admin page and API outside the spec, as
// Extension describes: the page's files to anyone, since a dynamic import()
// sends no token, and its API only to a device acting as an admin.
type extProxy struct {
	svc *service.Services
	g   *guard
}

func (h *extProxy) register(mux api.ServeMux) {
	p := BasePath + "/ext/{slug}"
	mux.HandleFunc("GET "+p+"/ui/{path...}", h.ui)
	for _, m := range []string{"POST", "PUT", "PATCH", "DELETE"} {
		mux.HandleFunc(m+" "+p+"/ui/{path...}", readOnly)
		mux.HandleFunc(m+" "+p+"/api/{path...}", h.api)
	}
	mux.HandleFunc("GET "+p+"/api/{path...}", h.api)
}

func readOnly(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Allow", "GET, HEAD")
	writeError(w, &apiError{http.StatusMethodNotAllowed, api.Error{Code: api.ErrorCodeBadRequest, Message: "method not allowed"}})
}

func (h *extProxy) ui(w http.ResponseWriter, r *http.Request) {
	h.forward(w, r, "ui", "", extUITimeout)
}

func (h *extProxy) api(w http.ResponseWriter, r *http.Request) {
	ctx := context.WithValue(r.Context(), remoteKey{}, h.g.sourceAddr(r))
	p, err := h.g.authenticate(r.WithContext(ctx), false, false)
	if err == nil && (p.key != nil || !p.asAdmin()) {
		err = errForbidden
	}
	if err != nil {
		responseError(w, r, err)
		return
	}
	h.forward(w, r, "api", p.account.ID.String(), extAPITimeout)
}

// forward sends r to the extension's area ("ui" or "api"), naming accountID
// when it is not empty.
func (h *extProxy) forward(w http.ResponseWriter, r *http.Request, area, accountID string, timeout time.Duration) {
	e, err := h.svc.Extensions.BySlug(r.PathValue("slug"))
	if err != nil {
		responseError(w, r, err)
		return
	}
	base, err := url.Parse(e.BaseURL)
	if err != nil {
		responseError(w, r, err)
		return
	}
	// The path is decoded, so an encoded separator could still climb out.
	rest := r.PathValue("path")
	if strings.Contains(rest, "\\") || strings.Contains(rest, "\x00") || climbs(rest) {
		responseError(w, r, errNotFound)
		return
	}
	if r.ContentLength > maxBody {
		writeError(w, fail(http.StatusRequestEntityTooLarge, api.ErrorCodePayloadTooLarge, "request body over 1 MiB"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	r = r.WithContext(ctx)
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	(&httputil.ReverseProxy{
		Transport: service.DirectTransport,
		Rewrite: func(pr *httputil.ProxyRequest) {
			out := pr.Out
			out.URL.Scheme, out.URL.Host, out.Host = base.Scheme, base.Host, base.Host
			out.URL.Path, out.URL.RawPath = strings.TrimSuffix(base.Path, "/")+"/"+area+"/"+rest, ""
			out.Header.Del("Authorization")
			out.Header.Del("Cookie")
			out.Header.Del("Upgrade")
			out.Header.Del("Connection")
			dropSpellings(out.Header, "x-rabbit-ears-account-id", "x-rabbit-ears-extension-secret")
			out.Header.Set("X-Rabbit-Ears-Extension-Secret", e.ProxySecret)
			if accountID != "" {
				out.Header.Set("X-Rabbit-Ears-Account-Id", accountID)
			}
		},
		ModifyResponse: func(res *http.Response) error {
			res.Header.Del("Set-Cookie")
			// A service worker it served could otherwise claim the whole admin.
			res.Header.Del("Service-Worker-Allowed")
			res.Header.Set("X-Content-Type-Options", "nosniff")
			if area == "ui" && !isJavaScript(res.Header.Get("Content-Type")) {
				res.Header.Set("Content-Security-Policy", "sandbox")
			}
			if res.StatusCode >= 300 && res.StatusCode < 400 {
				relocate(res, base, r.PathValue("slug"))
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			var big *http.MaxBytesError
			logstore.Log("http").Warn("Extension "+r.PathValue("slug")+" not reached", "err", err)
			w.Header().Set("X-Content-Type-Options", "nosniff")
			if errors.As(err, &big) {
				writeError(w, fail(http.StatusRequestEntityTooLarge, api.ErrorCodePayloadTooLarge, "request body over 1 MiB"))
				return
			}
			writeError(w, fail(http.StatusBadGateway, api.ErrorCodeExtensionUnreachable, "the extension did not answer"))
		},
	}).ServeHTTP(w, r)
}

// climbs reports a path with a ".." segment, which a server may read
// before its ";" parameters.
func climbs(path string) bool {
	return slices.ContainsFunc(strings.Split(path, "/"), func(seg string) bool {
		seg, _, _ = strings.Cut(seg, ";")
		return seg == ".."
	})
}

// dropSpellings deletes the headers named (lower case, with "-") however a
// client spelled them, "_" included, which some servers read as "-".
func dropSpellings(h http.Header, names ...string) {
	for k := range h {
		if slices.Contains(names, strings.ToLower(strings.ReplaceAll(k, "_", "-"))) {
			delete(h, k)
		}
	}
}

// isJavaScript reports a script content type, the only kind a page may
// import().
func isJavaScript(contentType string) bool {
	mt, _, err := mime.ParseMediaType(contentType)
	return err == nil && (strings.HasSuffix(mt, "/javascript") || strings.HasSuffix(mt, "/ecmascript") || strings.HasSuffix(mt, "+javascript"))
}

// relocate points a redirect inside the extension's /ui/ or /api/ at the
// same place under the proxy; any other redirect is left as it is.
func relocate(res *http.Response, base *url.URL, slug string) {
	loc, err := res.Location()
	if err != nil || !strings.EqualFold(loc.Scheme, base.Scheme) || !strings.EqualFold(loc.Host, base.Host) {
		return
	}
	rest, ok := strings.CutPrefix(loc.EscapedPath(), strings.TrimSuffix(base.EscapedPath(), "/"))
	if !ok {
		return
	}
	for _, area := range []string{"/ui/", "/api/"} {
		if tail, ok := strings.CutPrefix(rest, area); ok {
			loc.Scheme, loc.Host, loc.User = "", "", nil
			loc.Path, loc.RawPath = "", ""
			res.Header.Set("Location", BasePath+"/ext/"+slug+area+tail+loc.String())
			return
		}
	}
}
