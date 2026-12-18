package service_test

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/tmdb"
)

// discoverItems is an ItemService serving discovery art from a stub image
// host, whose downloads it counts.
func discoverItems(t *testing.T, on bool) (items *service.ItemService, imageDir, discoverDir string, fetched *atomic.Int32) {
	t.Helper()
	fetched = new(atomic.Int32)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fetched.Add(1)
		_, _ = w.Write([]byte("jpeg"))
	}))
	t.Cleanup(srv.Close)
	items = service.New(dbtest.Open(t)).Items
	imageDir, discoverDir = t.TempDir(), t.TempDir()
	items.Images, items.ImageDir = tmdb.New(tmdb.Config{ImageBaseURL: srv.URL}), imageDir
	items.DiscoverDir, items.DiscoverOn = discoverDir, func() bool { return on }
	return items, imageDir, discoverDir, fetched
}

func TestStoredServesDiscoverImageWhenOn(t *testing.T) {
	items, imageDir, discoverDir, fetched := discoverItems(t, true)
	got, err := items.Stored(t.Context(), "w500", "abc.jpg")
	if want := filepath.Join(discoverDir, "w500", "abc.jpg"); err != nil || got != want {
		t.Fatalf("%q %v, want %q", got, err, want)
	}
	if _, err := os.Stat(filepath.Join(imageDir, "w500", "abc.jpg")); err == nil {
		t.Error("discovery art was written to the library's image folder")
	}
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(got, old, old); err != nil {
		t.Fatal(err)
	}
	again, err := items.Stored(t.Context(), "w500", "abc.jpg")
	if err != nil || again != got || fetched.Load() != 1 {
		t.Fatalf("%q %v after %d downloads", again, err, fetched.Load())
	}
	if st, _ := os.Stat(got); time.Since(st.ModTime()) > time.Hour {
		t.Errorf("serving left the modification time at %v", st.ModTime())
	}
	if _, err := items.Stored(t.Context(), "w1280", "abc.jpg"); err != nil || fetched.Load() != 2 {
		t.Errorf("backdrops are served too: %v, %d downloads", err, fetched.Load())
	}
}

func TestStoredRefusesDiscoverImageWhenOff(t *testing.T) {
	items, _, discoverDir, fetched := discoverItems(t, false)
	if _, err := items.Stored(t.Context(), "w500", "abc.jpg"); !errors.Is(err, db.ErrNotFound) || fetched.Load() != 0 {
		t.Errorf("%v after %d downloads", err, fetched.Load())
	}
	if es, _ := os.ReadDir(discoverDir); len(es) != 0 {
		t.Errorf("%d entries in the folder", len(es))
	}
	items.DiscoverOn = nil
	if _, err := items.Stored(t.Context(), "w500", "abc.jpg"); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("no switch means off: %v", err)
	}
}

func TestStoredDiscoverRejectsHeadshotStore(t *testing.T) {
	items, _, _, fetched := discoverItems(t, true)
	if _, err := items.Stored(t.Context(), "w185", "abc.jpg"); !errors.Is(err, db.ErrNotFound) || fetched.Load() != 0 {
		t.Errorf("%v after %d downloads", err, fetched.Load())
	}
}

func TestStoredDiscoverRejectsCraftedNames(t *testing.T) {
	items, _, _, fetched := discoverItems(t, true)
	for _, name := range []string{"../x.jpg", "a/b.jpg", "x.gif", ".jpg"} {
		if _, err := items.Stored(t.Context(), "w500", name); err == nil || fetched.Load() != 0 {
			t.Errorf("%q: %v after %d downloads", name, err, fetched.Load())
		}
	}
}
