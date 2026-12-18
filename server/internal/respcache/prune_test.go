package respcache_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/internal/respcache"
)

// aged writes a file of size bytes last modified age before now.
func aged(t *testing.T, dir, name string, size int, now time.Time, age time.Duration) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, make([]byte, size), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(p, now.Add(-age), now.Add(-age)); err != nil {
		t.Fatal(err)
	}
	return p
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func TestPruneExpiresByAge(t *testing.T) {
	dir, now := t.TempDir(), time.Now()
	young := aged(t, dir, "w500/young.jpg", 10, now, 24*time.Hour)
	old := aged(t, dir, "w500/old.jpg", 10, now, 40*24*time.Hour)
	n, err := respcache.Prune(dir, 30*24*time.Hour, 0, now)
	if err != nil || n != 1 || exists(old) || !exists(young) {
		t.Errorf("removed %d, %v; old kept %v, young kept %v", n, err, exists(old), exists(young))
	}
}

func TestPruneCapsOldestFirst(t *testing.T) {
	dir, now := t.TempDir(), time.Now()
	one := aged(t, dir, "a", 1000, now, time.Hour)
	two := aged(t, dir, "sub/b", 1000, now, 2*time.Hour)
	three := aged(t, dir, "c", 1000, now, 3*time.Hour)
	n, err := respcache.Prune(dir, 24*time.Hour, 2000, now)
	if err != nil || n != 1 || exists(three) || !exists(one) || !exists(two) {
		t.Errorf("removed %d, %v; kept %v %v %v", n, err, exists(one), exists(two), exists(three))
	}
}

func TestPruneCapCountsWhatAgeLeaves(t *testing.T) {
	dir, now := t.TempDir(), time.Now()
	aged(t, dir, "old", 5000, now, 48*time.Hour)
	a := aged(t, dir, "a", 1000, now, time.Hour)
	b := aged(t, dir, "b", 1000, now, 2*time.Hour)
	n, err := respcache.Prune(dir, 24*time.Hour, 2000, now)
	if err != nil || n != 1 || !exists(a) || !exists(b) {
		t.Errorf("removed %d, %v", n, err)
	}
}

func TestPruneMissingDir(t *testing.T) {
	if n, err := respcache.Prune(filepath.Join(t.TempDir(), "none"), time.Hour, 1, time.Now()); n != 0 || err != nil {
		t.Errorf("%d %v", n, err)
	}
}
