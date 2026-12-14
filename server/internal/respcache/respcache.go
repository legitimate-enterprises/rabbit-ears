// Package respcache keeps upstream JSON responses on disk so a scan never
// hammers the provider.
package respcache

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/atomicfile"
)

// Load decodes the entry name in dir into out and reports whether it did. A
// missing, expired, unreadable or unparseable entry is a miss, so the caller
// fetches again and Store replaces it. An empty dir never hits.
func Load(dir, name string, ttl time.Duration, now time.Time, out any) bool {
	if dir == "" {
		return false
	}
	file := filepath.Join(dir, name)
	st, err := os.Stat(file)
	if err != nil || now.Sub(st.ModTime()) > ttl {
		return false
	}
	b, err := os.ReadFile(file) //nolint:gosec // name is a hash under the cache dir
	return err == nil && json.Unmarshal(b, out) == nil
}

// Store is best effort: a failed cache write must not fail the lookup.
func Store(dir, name string, b []byte) {
	if dir == "" || os.MkdirAll(dir, 0o750) != nil {
		return
	}
	_ = atomicfile.Write(filepath.Join(dir, name), bytes.NewReader(b))
}
