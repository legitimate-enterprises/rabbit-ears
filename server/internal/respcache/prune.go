package respcache

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Prune deletes files under dir last modified more than maxAge ago, then
// the oldest until the rest total at most maxBytes; 0 is no cap.
func Prune(dir string, maxAge time.Duration, maxBytes int64, now time.Time) (removed int, err error) {
	type file struct {
		path string
		size int64
		mod  time.Time
	}
	var keep []file
	var total int64
	remove := func(path string) {
		if rerr := os.Remove(path); rerr != nil && !errors.Is(rerr, fs.ErrNotExist) {
			err = errors.Join(err, rerr)
			return
		}
		removed++
	}
	werr := filepath.WalkDir(dir, func(path string, e fs.DirEntry, werr error) error {
		if errors.Is(werr, fs.ErrNotExist) {
			return nil // a missing folder, or a file gone since it was listed
		}
		if werr != nil || e.IsDir() {
			return werr
		}
		info, ierr := e.Info()
		if ierr != nil || !info.Mode().IsRegular() {
			return nil // vanished or not ours to remove
		}
		if now.Sub(info.ModTime()) > maxAge {
			remove(path)
			return nil
		}
		keep = append(keep, file{path, info.Size(), info.ModTime()})
		total += info.Size()
		return nil
	})
	err = errors.Join(err, werr)
	if maxBytes <= 0 {
		return removed, err
	}
	slices.SortFunc(keep, func(a, b file) int { return a.mod.Compare(b.mod) })
	for _, f := range keep {
		if total <= maxBytes {
			break
		}
		remove(f.path)
		total -= f.size
	}
	return removed, err
}
