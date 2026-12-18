package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"unicode"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers"
	"github.com/getkin/kin-openapi/routers/gorillamux"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/apikey"
	"github.com/rabbitears-media/server/server/internal/device"
	"github.com/rabbitears-media/server/server/internal/logstore"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// adminScope is the scope the spec lists on operations only admins may call.
const adminScope = "admin"

// whileLocked is the spec extension marking the operations a device locked at
// Who's watching may still call.
const whileLocked = "x-while-locked"

// mediaScheme is the security scheme of the operations that also take the
// media cookie, named mediaPrefix and the port (mediaName); cookieScheme is
// that of the deprecated cookie holding the device token itself, whose name
// starts with cookiePrefix. Only the first maxCookies of those are tried, so
// one request asks for few lookups; media cookies cost a lookup only once
// one is signed.
const (
	mediaScheme  = "mediaCookie"
	mediaPrefix  = "rabbit-ears-media"
	cookieScheme = "deviceCookie"
	cookiePrefix = "rabbit-ears-device"
	maxCookies   = 4
)

// replayable is the spec extension marking the operations replaySyncActions
// may run.
const replayable = "x-replayable"

// trim is the spec extension marking a request body's name properties, which
// are validated and handled without surrounding whitespace.
const trim = "x-trim"

// noAPIKey is the spec extension marking the operations no API key may call.
const noAPIKey = "x-no-api-key" //nolint:gosec // an extension name, not a credential

// maxBody is the largest request body accepted, the spec's 1 MiB, and
// maxUpload that of an operation the spec marks upload.
const (
	maxBody   = 1 << 20
	maxUpload = 16 << 20
	upload    = "x-upload"
)

// guard runs before every generated handler: it finds the spec operation,
// enforces the security the spec declares for it, then validates the request
// against the spec. Handlers can therefore trust shape, ranges and enums.
type guard struct {
	svc    *service.Services
	doc    *openapi3.T
	router routers.Router
	// unnamed warns once of a proxy that forwarded without naming a visitor.
	unnamed sync.Once
}

func newGuard(svc *service.Services) (*guard, error) {
	doc, err := api.GetSpec()
	if err != nil {
		return nil, err
	}
	r, err := gorillamux.NewRouter(doc)
	if err != nil {
		return nil, err
	}
	return &guard{svc: svc, doc: doc, router: r}, nil
}

type principalKey struct{}

// principal is the authenticated device, the adult who signed in on it, and
// the household profile it acts as (that adult unless switched).
// Powers follow the active profile; admin needs the signed-in adult active
// on a device that did not sign in through a link. adminOp marks a request
// to an operation only admins may call, which therefore holds admin powers.
// A request with an API key has key set and a device held only in memory,
// never stored: the operations that write or read back the calling device
// are marked noAPIKey.
type principal struct {
	device  *device.Device
	account *account.Account
	profile *account.Account
	adminOp bool
	key     *apikey.Key
}

// asKid reports a device acting as a kid.
func (p principal) asKid() bool { return p.profile.Kind == account.Kid }

// present reports an adult active on the device whose own household is
// another: there to watch, they manage nothing of it.
func (p principal) present() bool {
	return p.profile.Kind == account.Adult && (p.profile.HouseholdID == nil || *p.profile.HouseholdID != p.device.HouseholdID)
}

// manages reports an adult of the device household active, who may change
// the household and its kids.
func (p principal) manages() bool { return !p.asKid() && !p.present() }

// asSelf reports that the device acts as the adult who signed in on it, not
// as a profile it switched to.
func (p principal) asSelf() bool { return p.profile.ID == p.account.ID }

// asAdmin reports a device holding admin powers.
func (p principal) asAdmin() bool { return p.account.IsAdmin && p.asSelf() && !p.device.Linked }

type remoteKey struct{}

// fromProxy reports a loopback peer: a reverse proxy on this host, the only
// peer whose forwarding headers are believed.
func fromProxy(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	return err == nil && net.ParseIP(host).IsLoopback()
}

// sourceAddr is the address a request came from. Behind a proxy the client
// is the nearest address it forwarded for; anything left of that the client
// could have written. A loopback peer that names no visitor is the host
// itself, except once the server has a public address: then it is a proxy
// that did not say, and the source is "", remote and unknown.
func (g *guard) sourceAddr(r *http.Request) string {
	if !fromProxy(r) {
		return r.RemoteAddr
	}
	hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(hops) - 1; i >= 0; i-- {
		ip := hopIP(hops[i])
		if ip == nil {
			break
		}
		if !ip.IsLoopback() {
			return ip.String()
		}
	}
	if g.svc.PublicURL == "" {
		return r.RemoteAddr
	}
	g.unnamed.Do(func() {
		logstore.Log("http").Warn("The reverse proxy on this host sent a request without a usable X-Forwarded-For; " +
			"its requests count as remote until it sends one")
	})
	return ""
}

// hopIP reads one X-Forwarded-For hop, which a proxy may write with a port
// or an IPv6 address in brackets.
func hopIP(hop string) net.IP {
	hop = strings.TrimSpace(hop)
	if host, _, err := net.SplitHostPort(hop); err == nil {
		hop = host
	}
	return net.ParseIP(strings.TrimSuffix(strings.TrimPrefix(hop, "["), "]"))
}

// clientIP is the request's source address, for the same-LAN rule.
func clientIP(ctx context.Context) net.IP {
	addr, _ := ctx.Value(remoteKey{}).(string)
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = addr
	}
	return net.ParseIP(host)
}

// clientAddr is clientIP as text, "" when the source is no address.
func clientAddr(ctx context.Context) string {
	if ip := clientIP(ctx); ip != nil {
		return ip.String()
	}
	return ""
}

type originKey struct{}

// origin is the scheme and host the client reached the server at, for a
// full URL to hand to another device.
func origin(ctx context.Context) string {
	o, _ := ctx.Value(originKey{}).(string)
	return o
}

func caller(ctx context.Context) principal {
	p, _ := ctx.Value(principalKey{}).(principal)
	return p
}

// shows reports whether the caller may learn of profile id: on an admin
// operation always, otherwise only when it is the active profile or one that
// profile sees.
func (s *Server) shows(ctx context.Context, id uid.ID) (bool, error) {
	return s.showsTo(caller(ctx), id)
}

// showsTo is shows for p, a caller not yet in a request's context.
func (s *Server) showsTo(p principal, id uid.ID) (bool, error) {
	switch {
	case p.adminOp:
		return true, nil
	case p.profile == nil:
		return false, nil
	case id == p.profile.ID:
		return true, nil
	}
	return s.svc.Accounts.Repo().Sees(p.profile, id)
}

// editors are the created_by and modified_by ids the caller may learn, as
// shows answers.
func (s *Server) editors(ctx context.Context, created, modified *uid.ID) (*uid.ID, *uid.ID, error) {
	return s.editorsTo(caller(ctx), created, modified)
}

// editorsTo is editors for p, as showsTo is shows.
func (s *Server) editorsTo(p principal, created, modified *uid.ID) (*uid.ID, *uid.ID, error) {
	shown := func(id *uid.ID) (*uid.ID, error) {
		if id == nil {
			return nil, nil
		}
		if ok, err := s.showsTo(p, *id); !ok || err != nil {
			return nil, err
		}
		return id, nil
	}
	c, err := shown(created)
	if err != nil {
		return nil, nil, err
	}
	m, err := shown(modified)
	return c, m, err
}

// mask narrows *created and *modified to the ids p may learn, as editorsTo
// answers.
func (s *Server) mask(p principal, created, modified **uid.ID) (err error) {
	*created, *modified, err = s.editorsTo(p, *created, *modified)
	return err
}

// actor is the acting profile a write is attributed to, nil outside an
// authenticated request.
func actor(ctx context.Context) *uid.ID {
	if p := caller(ctx).profile; p != nil {
		id := p.ID
		return &id
	}
	return nil
}

func (g *guard) wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		route, params, err := g.router.FindRoute(r)
		if err != nil {
			e := errNotFound
			if errors.Is(err, routers.ErrMethodNotAllowed) {
				e = &apiError{http.StatusMethodNotAllowed, api.Error{Code: api.ErrorCodeBadRequest, Message: "method not allowed"}}
			}
			writeError(w, e)
			return
		}
		security := g.doc.Security
		if route.Operation.Security != nil {
			security = *route.Operation.Security
		}
		ctx := r.Context()
		// A replayed request keeps the source and origin of its batch's.
		replay, replayed := ctx.Value(replayKey{}).(principal)
		if !replayed {
			scheme := "http"
			if r.TLS != nil || fromProxy(r) && r.Header.Get("X-Forwarded-Proto") == "https" {
				scheme = "https"
			}
			at := scheme + "://" + r.Host
			// A request naming the public address's host came by it, behind
			// whatever proxy serves it, so it has that address's scheme.
			if _, host, _ := strings.Cut(g.svc.PublicURL, "://"); host != "" && strings.EqualFold(host, r.Host) {
				at = g.svc.PublicURL
			}
			ctx = context.WithValue(context.WithValue(ctx, remoteKey{}, g.sourceAddr(r)), originKey{}, at)
			ctx = context.WithValue(ctx, secureKey{}, securePage(at, r))
		}
		if len(security) > 0 {
			p, err := replay, error(nil)
			if !replayed {
				p, err = g.authenticate(r.WithContext(ctx), route.Operation.Extensions[whileLocked] == true, takesCookie(security))
			}
			if err == nil {
				p, err = permitted(p, security)
			}
			if err == nil && p.key != nil && !keyAllows(p, route.Operation, r.Method) {
				err = errForbidden
			}
			if err != nil {
				responseError(w, r, err)
				return
			}
			ctx = context.WithValue(ctx, principalKey{}, p)
		}
		r = r.WithContext(ctx)
		// Validation reads the whole body into memory, so it is capped first.
		limit, over := int64(maxBody), "request body over 1 MiB"
		if route.Operation.Extensions[upload] == true {
			limit, over = maxUpload, "request body over 16 MiB"
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		err = normalize(r, route.Operation)
		if err == nil {
			in := &openapi3filter.RequestValidationInput{Request: r, PathParams: params, Route: route,
				Options: &openapi3filter.Options{AuthenticationFunc: openapi3filter.NoopAuthenticationFunc, MultiError: true}}
			err = openapi3filter.ValidateRequest(ctx, in)
		}
		if err != nil {
			var big *http.MaxBytesError
			if errors.As(err, &big) {
				writeError(w, fail(http.StatusRequestEntityTooLarge, api.ErrorCodePayloadTooLarge, over))
				return
			}
			writeError(w, validationError(err))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// normalize rewrites a JSON body without its null object members, which
// the spec reads as absent: generated clients send every optional property,
// null when unset. It also trims the top-level properties marked trim. A
// body that is not one JSON value is left for validation to refuse.
func normalize(r *http.Request, op *openapi3.Operation) error {
	if r.Body == nil || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		return nil
	}
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return err
	}
	body := raw
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if dec.Decode(&v) == nil && dec.Decode(&struct{}{}) == io.EOF {
		trimNames(v, op)
		if b, err := json.Marshal(withoutNulls(v)); err == nil {
			body = b
		}
	}
	r.Body, r.ContentLength = io.NopCloser(bytes.NewReader(body)), int64(len(body))
	return nil
}

func trimNames(v any, op *openapi3.Operation) {
	obj, ok := v.(map[string]any)
	if !ok || op.RequestBody == nil || op.RequestBody.Value.Content.Get("application/json") == nil {
		return
	}
	for name, p := range op.RequestBody.Value.Content.Get("application/json").Schema.Value.Properties {
		if s, ok := obj[name].(string); ok && p.Value.Extensions[trim] == true {
			obj[name] = strings.TrimSpace(s)
		}
	}
}

func withoutNulls(v any) any {
	switch t := v.(type) {
	case map[string]any:
		for k, x := range t {
			if x == nil {
				delete(t, k)
			} else {
				t[k] = withoutNulls(x)
			}
		}
	case []any:
		for i, x := range t {
			t[i] = withoutNulls(x)
		}
	}
	return v
}

// replayable reports whether r calls the operation named id, in any case,
// and the spec marks it replayable.
func (g *guard) replayable(r *http.Request, id string) bool {
	route, _, err := g.router.FindRoute(r)
	return err == nil && strings.EqualFold(route.Operation.OperationID, id) && route.Operation.Extensions[replayable] == true
}

// authenticate resolves the device token or API key to its principal. A
// locked device is refused unless the operation is open while locked.
// Without the header, an operation that takes a cookie tries the media
// cookie this server set for the request's port and path, then each device
// cookie: a browser holds one per server of its host. A wrong token that
// looks like a key counts as a failed sign-in; a device token may look like
// one too, so a key is tried first and the device after.
func (g *guard) authenticate(r *http.Request, openWhileLocked, cookie bool) (principal, error) {
	var tokens, media []string
	name, path := mediaName(r.Context()), mediaPath(r.URL.Path)
	if h := r.Header.Get("Authorization"); h != "" || !cookie {
		if token, ok := strings.CutPrefix(h, "Bearer "); ok && token != "" {
			tokens = append(tokens, token)
		}
	} else {
		for _, c := range r.Cookies() {
			if c.Name == name && path != "" {
				media = append(media, c.Value)
			}
			if strings.HasPrefix(c.Name, cookiePrefix) && c.Value != "" && len(tokens) < maxCookies {
				tokens = append(tokens, c.Value)
			}
		}
	}
	model, version := reported(r)
	var d *device.Device
	var a *account.Account
	var k *apikey.Key
	err := service.ErrUnauthenticated
	if len(media) > 0 {
		d, a, err = g.svc.MediaCookies.Authenticate(media, name, path)
	}
	for _, token := range tokens {
		if !errors.Is(err, service.ErrUnauthenticated) {
			break
		}
		isKey := strings.HasPrefix(token, apikey.Prefix)
		if isKey {
			if k, a, err = g.svc.APIKeys.Authenticate(token); !errors.Is(err, service.ErrUnauthenticated) {
				break
			}
		}
		if d, a, err = g.svc.Devices.Authenticate(token, model, version); err == nil {
			break
		}
		if isKey && errors.Is(err, service.ErrUnauthenticated) {
			err = g.svc.APIKeys.Refuse(service.SourceKey(clientIP(r.Context())))
		}
	}
	if err != nil {
		return principal{}, err
	}
	if k != nil {
		return principal{device: &device.Device{ID: k.ID, Name: k.Name, AccountID: a.ID, HouseholdID: *a.HouseholdID},
			account: a, profile: a, key: k}, nil
	}
	p, err := acting(g.svc, d, a)
	if err != nil {
		return principal{}, err
	}
	if d.LockedAt != nil && !openWhileLocked {
		return principal{}, errLocked
	}
	return p, nil
}

// reported is the device model and app version a client sends, which it
// chose freely: trimmed, without control characters, and bounded.
func reported(r *http.Request) (model, appVersion string) {
	return bounded(r.Header.Get("X-Device-Model"), 100), bounded(r.Header.Get("X-Client-Version"), 64)
}

func bounded(s string, limit int) string {
	s = strings.TrimSpace(strings.Map(func(c rune) rune {
		if unicode.IsControl(c) {
			return -1
		}
		return c
	}, s))
	if rs := []rune(s); len(rs) > limit {
		s = strings.TrimSpace(string(rs[:limit]))
	}
	return s
}

func takesCookie(security openapi3.SecurityRequirements) bool {
	return slices.ContainsFunc(security, func(req openapi3.SecurityRequirement) bool {
		_, media := req[mediaScheme]
		_, device := req[cookieScheme]
		return media || device
	})
}

// permitted admits p when any one requirement is met, as OpenAPI defines
// alternatives; an operation that takes the cookie also lists the header.
func permitted(p principal, security openapi3.SecurityRequirements) (principal, error) {
	for _, req := range security {
		if scopes, ok := req["device"]; ok && (!slices.Contains(scopes, adminScope) || p.asAdmin()) {
			p.adminOp = slices.Contains(scopes, adminScope)
			return p, nil
		}
	}
	return principal{}, errForbidden
}

// keyAllows reports whether p's API key may call op by method: read only
// GET operations that are not admin's, write any that is not, admin any,
// scoped only those it lists; none an operation marked noAPIKey.
func keyAllows(p principal, op *openapi3.Operation, method string) bool {
	if op.Extensions[noAPIKey] == true {
		return false
	}
	switch p.key.Access {
	case apikey.Admin:
		return true
	case apikey.Write:
		return !p.adminOp
	case apikey.Read:
		return !p.adminOp && (method == http.MethodGet || method == http.MethodHead)
	case apikey.Scoped:
		return slices.Contains(p.key.Operations, op.OperationID)
	}
	return false
}

// acting is the principal a device acts as: the adult who signed in on it,
// or the household profile it switched to.
func acting(svc *service.Services, d *device.Device, a *account.Account) (principal, error) {
	p := principal{device: d, account: a, profile: a}
	if d.ProfileID != nil && *d.ProfileID != a.ID {
		var err error
		if p.profile, err = svc.Accounts.Profile(d.HouseholdID, *d.ProfileID); err != nil {
			return principal{}, err
		}
		if p.profile.RevokedAt != nil {
			return principal{}, service.ErrUnauthenticated
		}
	}
	return p, nil
}

// validationError flattens kin-openapi's errors into per-field messages.
func validationError(err error) *apiError {
	var fields []api.FieldError
	var walk func(error)
	walk = func(err error) {
		var req *openapi3filter.RequestError
		var schema *openapi3.SchemaError
		// Only a top-level MultiError is split: a parameter's RequestError
		// wraps one too, and splitting that would lose the parameter name.
		multi, isMulti := err.(openapi3.MultiError) //nolint:errorlint // deliberately not unwrapping
		switch {
		case isMulti:
			for _, e := range multi {
				walk(e)
			}
		case errors.As(err, &req) && req.Parameter != nil:
			msg := req.Reason
			if errors.As(err, &schema) {
				msg = schema.Reason
			} else if msg == "" && req.Err != nil {
				msg = req.Err.Error()
			}
			fields = append(fields, api.FieldError{Field: req.Parameter.Name, Message: msg})
		case errors.As(err, &req) && isMultiError(req.Err):
			walk(req.Err)
		case errors.As(err, &schema):
			fields = append(fields, api.FieldError{Field: strings.Join(schema.JSONPointer(), "."), Message: schema.Reason})
		case errors.As(err, &req):
			fields = append(fields, api.FieldError{Field: "body", Message: req.Error()})
		default:
			fields = append(fields, api.FieldError{Field: "", Message: err.Error()})
		}
	}
	walk(err)
	return &apiError{http.StatusBadRequest, api.Error{Code: api.ErrorCodeBadRequest,
		Message: fmt.Sprintf("invalid request: %d problem(s)", len(fields)), Fields: &fields}}
}

func isMultiError(err error) bool {
	_, ok := err.(openapi3.MultiError) //nolint:errorlint // only a direct MultiError is split
	return ok
}
