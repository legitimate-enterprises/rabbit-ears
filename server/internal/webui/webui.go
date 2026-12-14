// Package webui serves the web apps from inside the server binary, so the
// address a TV or a join link names opens it: the client at /, the admin
// console at /admin/.
package webui

import (
	"embed"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// site holds web/dist as `make build` copied it, the admin app in admin/; a
// plain `go build` embeds whatever is there, which in a fresh checkout is
// nothing.
//
//go:embed all:site
var site embed.FS

// Site is the embedded web client.
func Site() fs.FS {
	sub, err := fs.Sub(site, "site")
	if err != nil {
		panic(err)
	}
	return sub
}

// Handler serves the built web apps: their files as they are, and for every
// other path its app's one page, since each app routes its own paths:
// admin/index.html under /admin/, index.html everywhere else. A site without
// that page answers 404.
func Handler(site fs.FS) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		// Codes ride in page URLs, and Link a TV approves with one click.
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		admin := name == "admin" || strings.HasPrefix(name, "admin/")
		// hls.js plays through blob URLs and a worker made from one; the
		// pages set style attributes. The client injects the Cast sender SDK,
		// over https, only when Cast is pressed (Cast needs a secure page);
		// gstatic.com also hosts scripts that defeat a policy, so only the
		// paths of the SDK and what it loads are named. The admin casts nothing.
		scripts := "'self' https://www.gstatic.com/cv/js/sender/ https://www.gstatic.com/cast/sdk/libs/sender/ https://www.gstatic.com/eureka/clank/"
		if admin {
			scripts = "'self'"
		}
		h.Set("Content-Security-Policy", "default-src 'self'; script-src "+scripts+"; img-src 'self' blob: data:; media-src 'self' blob:; "+
			"worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
		hashed := strings.HasPrefix(name, "assets/") || strings.HasPrefix(name, "admin/assets/")
		if st, err := fs.Stat(site, name); err != nil || st.IsDir() || strings.HasPrefix(path.Base(name), ".") {
			if hashed {
				http.NotFound(w, r)
				return
			}
			name = "index.html"
			if admin {
				name = "admin/index.html"
			}
		}
		h.Set("Cache-Control", "no-cache")
		if hashed {
			h.Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		http.ServeFileFS(w, r, site, name) //nolint:gosec // an fs.FS cannot be escaped, and name is cleaned
	})
}
