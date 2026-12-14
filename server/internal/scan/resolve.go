package scan

import (
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/parse"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/review"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// resolve finds or creates the items a file belongs to; none means the
// name gave nothing to attach it to.
func (s *Scanner) resolve(lib *library.Library, c candidate, sum *Summary) ([]uid.ID, error) {
	switch lib.Kind {
	case library.Movies:
		return s.resolveMovie(lib, c, sum)
	case library.YouTube:
		return s.resolveVideo(lib, c, sum)
	}
	return s.resolveEpisode(lib, c, sum)
}

// reviewLoose leaves for review the files this scan could file under no
// title, and no others; a scan that could not walk every library folder
// leaves the others too.
func (s *Scanner) reviewLoose(lib *library.Library, sum *Summary) error {
	if s.Reviews == nil {
		return nil
	}
	var keep []uid.ID
	for _, p := range sum.loose {
		rv := &review.Review{LibraryID: lib.ID, Path: p, Reason: review.Unrecognized, RaisedAt: s.Now().UTC()}
		if err := s.Reviews.Raise(rv); err != nil {
			return err
		}
		keep = append(keep, rv.ID)
	}
	if sum.partial {
		return nil
	}
	return s.Reviews.Sweep(lib.ID, review.Unrecognized, keep)
}

// statesAnother reports whether a movie's files or folders state a TMDB
// or IMDb id and none that id shares: the two are then taken for different
// movies, whatever title and year they share. Should they prove to be one,
// foldMovies joins them once both are matched.
func (s *Scanner) statesAnother(it *item.Item, id parse.Identity) (bool, error) {
	if id.TMDB == 0 && id.IMDB == "" {
		return false, nil
	}
	st, err := s.statedVideo(it)
	return another(st.Identity, id), err
}

// another reports whether both state a TMDB or IMDb id and share none.
func another(a, b parse.Identity) bool {
	same := a.TMDB != 0 && a.TMDB == b.TMDB || a.IMDB != "" && a.IMDB == b.IMDB
	return (a.TMDB != 0 || a.IMDB != "") && (b.TMDB != 0 || b.IMDB != "") && !same
}

// ownName reports whether a file in a folder of its own is filed by its
// name rather than the folder's: it states a year the folder does not, or
// an id that none of the folder's is.
func ownName(path string) bool {
	name, folder := filepath.Base(path), filepath.Base(filepath.Dir(path))
	_, year := parse.Title(name)
	_, at := parse.Title(folder)
	return year != nil && !sameYear(year, at) || another(parse.ReadIdentity(name), parse.ReadIdentity(folder))
}

// stayed reports whether any of a movie's files is on disk where it was
// before this scan.
func (s *Scanner) stayed(itemID uid.ID, sum *Summary) (bool, error) {
	files, err := s.Files.FilesForItem(itemID)
	return slices.ContainsFunc(files, func(f *mediafile.File) bool { return !sum.moved[f.Path] && fileExists(f.Path) }), err
}

// resolveMovie keeps a known file's movie. A movie whose files all moved
// takes the title and year of the name they moved to; a file moved out
// from among others that stayed is filed by its new name like a new one.
// A new file in a movie's own folder is that folder's movie unless its
// own name states another; otherwise the library's movie of the same
// title and year, ignoring case, unless the two state different ids, else
// a new movie. Without a year the title alone is not enough.
func (s *Scanner) resolveMovie(lib *library.Library, c candidate, sum *Summary) ([]uid.ID, error) {
	name, dir := filepath.Base(c.path), filepath.Dir(c.path)
	id := parse.ReadIdentity(name)
	folder := dir != c.root && !ownName(c.path)
	if folder {
		name = filepath.Base(dir) // a movie's own folder is usually named more cleanly
		if at := parse.ReadIdentity(name); id.TMDB == 0 && id.IMDB == "" {
			id = at
		}
	}
	title, year := parse.Title(name)
	if f, err := s.Files.FileByPath(c.path); err == nil && f.ItemID != nil {
		if !sum.moved[c.path] || title == "" {
			return []uid.ID{*f.ItemID}, nil
		}
		it, err := s.Items.Get(*f.ItemID)
		if err != nil {
			return nil, err
		}
		if strings.EqualFold(it.ParsedTitle, title) && sameYear(it.ParsedYear, year) {
			return []uid.ID{it.ID}, nil
		}
		if left, err := s.stayed(it.ID, sum); err != nil {
			return nil, err
		} else if !left {
			it.ParsedTitle, it.ParsedYear = title, year
			return []uid.ID{it.ID}, s.Items.Update(it)
		}
	} else if folder {
		switch it, err := s.Items.MovieInFolder(lib.ID, dir); {
		case err == nil:
			if other, err := s.statesAnother(it, id); err != nil || !other {
				return []uid.ID{it.ID}, err
			}
			title, year = parse.Title(filepath.Base(c.path))
		case !errors.Is(err, db.ErrNotFound):
			return nil, err
		}
	}
	if title == "" {
		return nil, nil
	}
	if year != nil {
		switch it, err := s.Items.Movie(lib.ID, title, *year); {
		case errors.Is(err, db.ErrNotFound):
		case err != nil:
			return nil, err
		default:
			if other, err := s.statesAnother(it, id); err != nil || !other {
				return []uid.ID{it.ID}, err
			}
		}
	}
	it := &item.Item{LibraryID: lib.ID, Kind: item.Movie, ParsedTitle: title, ParsedYear: year}
	if err := s.Items.Create(it); err != nil {
		return nil, err
	}
	sum.Added[item.Movie]++
	sum.created = append(sum.created, it.ID)
	return []uid.ID{it.ID}, nil
}

// renamedShow is the library's one show of this title whose folder is
// gone, moved to dir: a show whose folder was renamed stays the same show
// though none of its files are the ones it had. A year on only one of the
// two names still matches. db.ErrNotFound when none, or when several
// could be it.
func (s *Scanner) renamedShow(lib *library.Library, dir, title string, year *int) (*item.Item, error) {
	shows, err := s.Items.ShowsTitled(lib.ID, title)
	if err != nil {
		return nil, err
	}
	var gone []*item.Item
	ls := listings{}
	for _, sh := range shows {
		if year != nil && sh.ParsedYear != nil && *year != *sh.ParsedYear {
			continue
		}
		if sh.Path == "" || ls.gone(filepath.Dir(sh.Path), sh.Path) {
			gone = append(gone, sh)
		}
	}
	if len(gone) != 1 {
		return nil, db.ErrNotFound
	}
	gone[0].Path, gone[0].ParsedTitle, gone[0].ParsedYear = dir, title, year
	return gone[0], s.Items.Update(gone[0])
}

// splitShow is the library's show whose folder, still there, has dir's
// name under another of the library's folders: a show may keep its
// seasons on several volumes, and stays one show with its own path.
// db.ErrNotFound when none.
func (s *Scanner) splitShow(lib *library.Library, dir string) (*item.Item, error) {
	shows, err := s.Items.ShowsNamed(lib.ID, filepath.Base(dir))
	if err != nil {
		return nil, err
	}
	ls := listings{}
	for _, sh := range shows {
		if !ls.gone(filepath.Dir(sh.Path), sh.Path) {
			return sh, nil
		}
	}
	return nil, db.ErrNotFound
}

func (s *Scanner) resolveEpisode(lib *library.Library, c candidate, sum *Summary) ([]uid.ID, error) {
	rel, err := filepath.Rel(c.root, c.path)
	if err != nil {
		return nil, err
	}
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) < 2 {
		return nil, nil // episodes live in a show folder
	}
	showDir := filepath.Join(c.root, parts[0])
	seasonDir, seasonNum, haveSeason := "", 0, false
	for i, p := range parts[1 : len(parts)-1] {
		if n, ok := parse.SeasonDir(p); ok {
			seasonDir, seasonNum, haveSeason = filepath.Join(append([]string{c.root}, parts[:i+2]...)...), n, true
			break
		}
	}
	file := parts[len(parts)-1]
	sn, ens, ok := parse.Episodes(file)
	if !ok && haveSeason {
		var en int
		sn = seasonNum
		en, ok = parse.EpisodeNumber(file)
		ens = []int{en}
	}
	if !ok {
		return nil, nil
	}
	if haveSeason && sn != seasonNum {
		seasonDir = "" // a stray file in the wrong season folder follows its own name
	}
	title, year := parse.Title(parts[0])
	show, err := s.homed(lib, item.Show, showDir, c.path)
	if err == nil && show.Path == showDir && (show.ParsedTitle != title || !sameYear(show.ParsedYear, year)) && sum.moved[c.path] {
		show.ParsedTitle, show.ParsedYear = title, year
		err = s.Items.Update(show)
	}
	if errors.Is(err, db.ErrNotFound) {
		show, err = s.splitShow(lib, showDir)
	}
	if errors.Is(err, db.ErrNotFound) {
		if show, err = s.renamedShow(lib, showDir, title, year); errors.Is(err, db.ErrNotFound) {
			show = &item.Item{LibraryID: lib.ID, Kind: item.Show, Path: showDir, ParsedTitle: title, ParsedYear: year}
			err = s.Items.Create(show)
			sum.Added[item.Show]++
		}
	}
	if err != nil {
		return nil, err
	}
	season, err := s.Items.Season(show.ID, sn)
	if errors.Is(err, db.ErrNotFound) {
		label := "Season " + strconv.Itoa(sn)
		if sn == 0 {
			label = "Specials"
		}
		season = &item.Item{LibraryID: lib.ID, ParentID: &show.ID, Kind: item.Season, Path: seasonDir, ParsedTitle: label, SeasonNumber: &sn}
		err = s.Items.Create(season)
		sum.Added[item.Season]++
	} else if err == nil && season.Path != seasonDir && (seasonDir != "" && show.Path == showDir || !fileExists(season.Path)) {
		// A season with files in two of a split show's folders keeps the one in the show's own.
		season.Path = seasonDir // its show's folder was renamed, with or without season folders
		err = s.Items.Update(season)
	}
	if err != nil {
		return nil, err
	}
	var ids []uid.ID
	for _, en := range ens {
		ep, err := s.Items.Episode(season.ID, en)
		if errors.Is(err, db.ErrNotFound) {
			ep = &item.Item{LibraryID: lib.ID, ParentID: &season.ID, Kind: item.Episode, ParsedTitle: fmt.Sprintf("S%02dE%02d", sn, en),
				SeasonNumber: &sn, EpisodeNumber: &en}
			err = s.Items.Create(ep)
			sum.Added[item.Episode]++
		}
		if err != nil {
			return nil, err
		}
		ids = append(ids, ep.ID)
	}
	return ids, nil
}
