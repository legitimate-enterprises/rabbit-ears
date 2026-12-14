package scan

import (
	"errors"
	"os"
	"slices"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// markMissing marks the library's files the scan did not see and clears
// the mark of those it did. A file not seen is deleted instead, with what
// was made of it, when it is gone (see listings.gone), the scan saw a file
// in its library folder, and every title it is filed under has a file the
// scan saw: a title keeps its last file's record, and a folder that cannot
// be read or holds no file, as an unmounted volume's, keeps every record
// under it.
func (s *Scanner) markMissing(lib *library.Library, folders []*library.Folder, seen map[string]bool, sum *Summary) error {
	files, err := s.Files.FilesInLibrary(lib.ID)
	if err != nil {
		return err
	}
	now := s.Now().UTC()
	ls, found := listings{}, map[string]bool{}
	for p := range seen {
		found[rootOf(folders, p)] = true
	}
	for _, f := range files {
		var at *time.Time
		if !seen[f.Path] {
			root := rootOf(folders, f.Path)
			if spare, err := s.spare(f, seen); err != nil {
				return err
			} else if spare && found[root] && ls.gone(root, f.Path) {
				if err := s.Files.DeleteFile(f.ID); err != nil {
					return err
				}
				continue
			}
			at = &now
			sum.Missing++
		}
		if err := s.Files.SetMissing(f, at); err != nil {
			return err
		}
	}
	return nil
}

// spare reports whether every title f is filed under has a file seen.
func (s *Scanner) spare(f *mediafile.File, seen map[string]bool) (bool, error) {
	ids, err := s.Editions.ItemIDs(f.ID)
	if err != nil {
		return false, err
	}
	for _, id := range ids {
		fs, err := s.Files.FilesForItem(id)
		if err != nil || !slices.ContainsFunc(fs, func(o *mediafile.File) bool { return seen[o.Path] }) {
			return false, err
		}
	}
	return true, nil
}

func (s *Scanner) pruneEmpty(id uid.ID, sum *Summary) error {
	for next := &id; next != nil; {
		id := *next
		it, err := s.Items.Get(id)
		if errors.Is(err, db.ErrNotFound) {
			return nil
		} else if err != nil {
			return err
		}
		var n int
		if it.Kind == item.Movie || it.Kind == item.Episode || it.Kind == item.Song || it.Kind == item.Video {
			fs, err := s.Files.FilesForItem(id)
			n = len(fs)
			if err != nil {
				return err
			}
		} else if n, err = s.Items.Count(item.Filter{ParentID: &id}); err != nil {
			return err
		}
		if it.Kind == item.Artist && n == 0 {
			if performs, err := s.Items.Performs(id); err != nil || performs {
				return err
			}
		}
		if n > 0 {
			return nil
		}
		if err := s.Items.Delete(id); err != nil {
			return err
		}
		sum.Removed[it.Kind]++
		if err := s.pruneArtists(it, sum); err != nil {
			return err
		}
		next = it.ParentID
	}
	return nil
}

// dropPreviews removes a changed file's seek previews and their frames, so
// the Seek previews task makes them again.
func (s *Scanner) dropPreviews(fileID uid.ID) error {
	p, err := s.Previews.ByMediaFile(fileID)
	if errors.Is(err, db.ErrNotFound) {
		return nil
	} else if err != nil {
		return err
	}
	if err := s.Previews.Delete(p.ID); err != nil {
		return err
	}
	return os.RemoveAll(p.Dir)
}

func (s *Scanner) gone(fileID uid.ID) bool {
	_, err := s.Files.File(fileID)
	return errors.Is(err, db.ErrNotFound)
}
