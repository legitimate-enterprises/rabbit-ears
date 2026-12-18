package httpapi

import (
	"net/http"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/api"
)

// SetBoundsWait sets how long a copied stream's playlist waits for its
// keyframes, until t ends.
func SetBoundsWait(t testing.TB, d time.Duration) {
	old := boundsWait
	boundsWait = d
	t.Cleanup(func() { boundsWait = old })
}

// BoundsWait is how long a copied stream's playlist waits for its
// keyframes.
func BoundsWait() time.Duration { return boundsWait }

// Routes are the patterns NewHandler serves, in the spec and outside it.
func Routes() []string {
	r := &routes{}
	api.HandlerWithOptions(nil, api.StdHTTPServerOptions{BaseURL: BasePath, BaseRouter: r})
	(&streams{}).register(r)
	(&downloadFiles{}).register(r)
	(&extProxy{}).register(r)
	return r.patterns
}

type routes struct {
	http.ServeMux
	patterns []string
}

func (r *routes) HandleFunc(pattern string, _ func(http.ResponseWriter, *http.Request)) {
	r.patterns = append(r.patterns, pattern)
}

// HLSQuote is an HLS quoted-string attribute value of s.
func HLSQuote(s string) string { return hlsQuote(s) }

// SessionEncoder is the deprecated Session.encoder of a VideoEncoder.
var SessionEncoder = sessionEncoder

// ToTrack is the API form of a stored track.
var ToTrack = toTrack

// SetExtensionTimeouts sets how long a proxied extension has to answer,
// until t ends.
func SetExtensionTimeouts(t testing.TB, ui, api time.Duration) {
	oldUI, oldAPI := extUITimeout, extAPITimeout
	extUITimeout, extAPITimeout = ui, api
	t.Cleanup(func() { extUITimeout, extAPITimeout = oldUI, oldAPI })
}
