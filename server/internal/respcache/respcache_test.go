package respcache_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/respcache"
)

type doc struct{ N int }

func TestStoreThenLoad(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "nested")
	respcache.Store(dir, "a.json", []byte(`{"N": 7}`))
	var d doc
	if !respcache.Load(dir, "a.json", time.Hour, time.Now(), &d) || d.N != 7 {
		t.Fatalf("Load = %+v", d)
	}
	if es, _ := os.ReadDir(dir); len(es) != 1 {
		t.Errorf("%d files in the cache folder, want 1", len(es))
	}
}

func TestLoadMisses(t *testing.T) {
	dir := t.TempDir()
	respcache.Store(dir, "ok.json", []byte(`{"N": 7}`))
	for name, c := range map[string]struct {
		dir, file string
		now       time.Time
	}{
		"missing":   {dir, "none.json", time.Now()},
		"expired":   {dir, "ok.json", time.Now().Add(2 * time.Hour)},
		"no folder": {"", "ok.json", time.Now()},
	} {
		var d doc
		if respcache.Load(c.dir, c.file, time.Hour, c.now, &d) {
			t.Errorf("%s: hit", name)
		}
	}
	for name, body := range map[string]string{"truncated": `{"N": `, "empty": "", "wrong type": `[1]`} {
		if err := os.WriteFile(filepath.Join(dir, "bad.json"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		var d doc
		if respcache.Load(dir, "bad.json", time.Hour, time.Now(), &d) {
			t.Errorf("%s: hit", name)
		}
	}
}

func TestStoreReplacesABadEntry(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.json"), []byte(`{"N":`), 0o600); err != nil {
		t.Fatal(err)
	}
	respcache.Store(dir, "a.json", []byte(`{"N": 3}`))
	var d doc
	if !respcache.Load(dir, "a.json", time.Hour, time.Now(), &d) || d.N != 3 {
		t.Errorf("Load = %+v", d)
	}
}
