// Package scan turns library folders into items, probed tracks, chapter
// thumbnails and provider metadata, and runs that on a schedule and on file
// change. A provider failure never fails a scan.
package scan

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/edition"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/genre"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/musicbrainz"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/parse"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/person"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/probe"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/review"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/seekpreview"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/serverinfo"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/thumbs"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/tmdb"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/youtube"
)

// Provider is the metadata source; *tmdb.Client implements it.
type Provider interface {
	Enabled() bool
	Find(ctx context.Context, source, id string) (movies, shows []tmdb.Result, err error)
	SearchMovie(ctx context.Context, title string, year *int) ([]tmdb.Result, error)
	SearchTV(ctx context.Context, title string, year *int) ([]tmdb.Result, error)
	Movie(ctx context.Context, id int64) (*tmdb.Details, error)
	TV(ctx context.Context, id int64) (*tmdb.Details, error)
	Season(ctx context.Context, tvID int64, season int) ([]tmdb.Episode, error)
	Collection(ctx context.Context, id int64) (*tmdb.CollectionRef, error)
	CacheImage(ctx context.Context, dir, size, path string) (string, error)
}

// MusicProvider is the music metadata source; *musicbrainz.Client implements it.
type MusicProvider interface {
	SearchRelease(ctx context.Context, artist, album string) ([]musicbrainz.Release, error)
	Release(ctx context.Context, id string) (*musicbrainz.Details, error)
	ReleaseGroup(ctx context.Context, id string) (*musicbrainz.Details, error)
	Artist(ctx context.Context, id string) (*musicbrainz.Details, error)
	CacheCover(ctx context.Context, dir, releaseID string) (string, error)
}

// ChannelAvatars is YouTube's channel pictures; *youtube.Avatars implements it.
type ChannelAvatars interface {
	Fetch(ctx context.Context, channelID string) (string, error)
}

// Config wires a Scanner. Empty ImageDir or ThumbDir disables that output.
type Config struct {
	Libraries *library.Repo
	Items     *item.Repo
	Files     *mediafile.Repo
	Editions  *edition.Repo
	Genres    *genre.Repo
	People    *person.Repo
	// Collections records the TMDB collection each matched movie is in;
	// nil records none.
	Collections *collection.Repo
	Provider    Provider
	// Music looks albums up; nil leaves them with what their files say.
	Music    MusicProvider
	ImageDir string
	ThumbDir string
	// Previews records the seek preview frames made under PreviewDir, one
	// directory per file ID.
	Previews   *seekpreview.Repo
	PreviewDir string
	Now        func() time.Time
	// Probe and Thumb default to ffprobe and ffmpeg; tests replace them.
	Probe func(ctx context.Context, path string) (*probe.Result, error)
	// Fingerprint identifies a file by its media; it defaults to ffmpeg.
	Fingerprint func(ctx context.Context, path string) (string, error)
	Thumb       func(ctx context.Context, input string, position int, startMs, endMs int64, out string) error
	// Cover extracts an audio file's embedded picture; it defaults to ffmpeg.
	Cover func(ctx context.Context, input, out string) error
	// Picture extracts a video's attached picture by stream, and Art a
	// video's frame and the poster cropped from it; both default to ffmpeg.
	Picture func(ctx context.Context, input string, stream int, out string) error
	Art     func(ctx context.Context, input string, durationMs int64, frame, poster string) error
	// YouTube records videos' publish times and sidecar stamps; scanning
	// a YouTube library needs it.
	YouTube *youtube.Repo
	// Avatars gives a channel folder without a square poster its
	// uploader's picture; nil leaves it the art the folder has.
	Avatars ChannelAvatars
	// Reviews records the titles and files whose identity a scan would
	// not decide alone; nil records none.
	Reviews *review.Repo
	// Settings holds the metadata settings; while they use no remote data,
	// and while Settings is nil, no provider is called.
	Settings *serverinfo.Repo
	// Bounds probes and keeps a file's keyframes for copied video
	// (transcode.Manager.BoundsAhead); nil probes none.
	Bounds func(ctx context.Context, f *mediafile.File) error
}

// Scanner scans libraries.
type Scanner struct{ Config }

// New returns a Scanner.
func New(c Config) *Scanner {
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Probe == nil {
		c.Probe = probe.Run
	}
	if c.Fingerprint == nil {
		c.Fingerprint = probe.Fingerprint
	}
	if c.Thumb == nil {
		c.Thumb = thumbs.Chapter
	}
	if c.Cover == nil {
		c.Cover = thumbs.Cover
	}
	if c.Picture == nil {
		c.Picture = thumbs.Picture
	}
	if c.Art == nil {
		c.Art = thumbs.Art
	}
	return &Scanner{c}
}

// One ffprobe or ffmpeg run gets this long, so a file that never finishes
// fails alone and the task loop reaches the next. Previews read a whole
// file: theirs is twice its runtime, and no less than the floor.
var (
	runLimit      = 2 * time.Minute
	previewsFloor = time.Hour
)

func previewsLimit(f *mediafile.File) time.Duration {
	if f.DurationMs == nil {
		return previewsFloor
	}
	return max(previewsFloor, 2*time.Duration(*f.DurationMs)*time.Millisecond)
}

// remote reports whether the metadata settings let providers be called.
func (s *Scanner) remote() bool {
	if s.Settings == nil {
		return false
	}
	src, err := s.Settings.Sources()
	return err == nil && src.UseRemote()
}

func (s *Scanner) probe(ctx context.Context, path string) (*probe.Result, error) {
	ctx, cancel := context.WithTimeout(ctx, runLimit)
	defer cancel()
	return s.Probe(ctx, path)
}

// fingerprint is the file's fingerprint, "" when it gives none; the next
// scan asks again.
func (s *Scanner) fingerprint(ctx context.Context, path string) string {
	ctx, cancel := context.WithTimeout(ctx, runLimit)
	defer cancel()
	fp, err := s.Fingerprint(ctx, path)
	if err != nil {
		logstore.Log("scan").Warn("File not fingerprinted", "path", path, "err", err)
	}
	return fp
}

// backfill gives a file recorded without a fingerprint as they are made
// now its own, without probing it again.
func (s *Scanner) backfill(ctx context.Context, f *mediafile.File) error {
	if probe.Fingerprinted(f.Fingerprint) {
		return nil
	}
	if f.Fingerprint = s.fingerprint(ctx, f.Path); f.Fingerprint == "" {
		return nil
	}
	return s.Files.UpdateFile(f)
}

var videoExt = map[string]bool{".mkv": true, ".mp4": true, ".m4v": true, ".avi": true, ".mov": true, ".ts": true, ".webm": true, ".wmv": true}

var extrasDirs = map[string]bool{"extras": true, "featurettes": true, "trailers": true, "behind the scenes": true, "sample": true, "samples": true}

// skipDir reports whether scans and watches leave the folder p of a library
// of this kind under root alone: hidden folders and a NAS's index anywhere,
// and the extras of a movie or a show. A TV library's folder directly under
// its root is a show, which may be named for extras; music and YouTube
// folders are named for what they hold.
func skipDir(kind, root, p string) bool {
	name := strings.ToLower(filepath.Base(p))
	switch {
	case strings.HasPrefix(name, "."), name == "@eadir":
		return true
	case kind == library.Movies:
		return extrasDirs[name]
	case kind == library.TV:
		return extrasDirs[name] && filepath.Dir(p) != filepath.Clean(root)
	}
	return false
}

// A downloader's unmerged stream, "name.f137.mp4", or its merge in
// progress, "name.temp.mp4".
var partialDownload = regexp.MustCompile(`\.(f\d+|temp)$`)

func skipFile(name string, exts map[string]bool) bool {
	l := strings.ToLower(name)
	if strings.HasPrefix(l, ".") || !exts[filepath.Ext(l)] {
		return true
	}
	base := strings.TrimSuffix(l, filepath.Ext(l))
	return strings.HasSuffix(base, "-trailer") || strings.HasSuffix(base, "-sample") || strings.HasSuffix(base, "-featurette") ||
		partialDownload.MatchString(base)
}

type candidate struct {
	path string
	root string
	size int64
	mod  time.Time
}

// walk lists the files with these extensions under root, a folder of a
// library of this kind, that it can read. The error names each folder it
// could not read, whose files it did not see.
func walk(root, kind string, exts map[string]bool) ([]candidate, error) {
	if st, err := os.Stat(root); err != nil || !st.IsDir() {
		return nil, fmt.Errorf("library folder %s unreadable", root)
	}
	var out []candidate
	var unread []error
	// The trailing separator makes WalkDir follow a root that is a symlink;
	// children come back joined to the clean root.
	top := root + string(filepath.Separator)
	_ = filepath.WalkDir(top, func(p string, d fs.DirEntry, err error) error {
		switch {
		case err != nil:
			if d != nil && d.IsDir() {
				unread = append(unread, err)
				return fs.SkipDir
			}
			return nil
		case d.IsDir():
			if p != top && skipDir(kind, root, p) {
				return fs.SkipDir
			}
		case !skipFile(d.Name(), exts):
			if info, err := os.Stat(p); err == nil {
				out = append(out, candidate{p, root, info.Size(), db.Instant(info.ModTime())})
			}
		}
		return nil
	})
	return out, errors.Join(unread...)
}

// Scan brings one library in line with its folders: new and changed files
// are probed, and files it does not see are marked missing or, when gone
// and spare, deleted (see markMissing). It calls no provider and makes no
// image: looking titles up, art and thumbnails are the Runner's later
// tasks, which find their work in what Scan stored. It never deletes a
// title for not being on disk; a volume that is not mounted looks the
// same. progress, if set, is called with 0 to 1 as files are processed.
// The Summary is never nil and covers what was done even when an error
// ends the scan.
func (s *Scanner) Scan(ctx context.Context, lib *library.Library, progress func(float64)) (*Summary, error) {
	leaf, exts, sync := item.Movie, videoExt, s.syncFile
	switch lib.Kind {
	case library.TV:
		leaf = item.Episode
	case library.Music:
		leaf, exts, sync = item.Song, audioExt, s.syncSong
	case library.YouTube:
		leaf, sync = item.Video, s.syncVideo
	}
	sum := newSummary(leaf)
	folders, err := s.Libraries.Folders(lib.ID)
	if err != nil {
		return sum, err
	}
	var cands []candidate
	var walkErrs []error
	for _, f := range folders {
		c, err := walk(f.Path, lib.Kind, exts)
		if err != nil {
			walkErrs = append(walkErrs, err)
		}
		cands = append(cands, c...)
	}
	sum.Checked, sum.partial = len(cands), len(walkErrs) > 0
	if err := s.reconcileMoves(ctx, lib, folders, cands, sum); err != nil {
		return sum, err
	}
	seen := make(map[string]bool, len(cands))
	for i, c := range cands {
		if err := ctx.Err(); err != nil {
			return sum, err
		}
		seen[c.path] = true
		if err := sync(ctx, lib, c, sum); err != nil {
			logstore.Log("scan").Warn("File skipped", "path", c.path, "err", err)
		}
		if progress != nil {
			progress(float64(i+1) / float64(len(cands)+1))
		}
	}
	if err := s.markMissing(lib, folders, seen, sum); err != nil {
		return sum, err
	}
	if err := s.foldSongs(lib, folders, sum); err != nil {
		return sum, err
	}
	if err := s.reviewLoose(lib, sum); err != nil {
		return sum, err
	}
	if lib.Kind == library.YouTube {
		if _, _, err := s.describeChannels(ctx, lib, false, nil); err != nil {
			return sum, err
		}
	}
	if err := s.foldMovies(lib.ID, sum); err != nil {
		return sum, err
	}
	return sum, errors.Join(walkErrs...)
}

// matcher is what looks up a library's items in a metadata run.
func (s *Scanner) matcher(lib *library.Library) func(context.Context, *library.Library, func() bool) (int, bool, error) {
	switch lib.Kind {
	case library.Music:
		return s.MatchMusic
	case library.YouTube:
		return func(ctx context.Context, lib *library.Library, yield func() bool) (int, bool, error) {
			return s.describeChannels(ctx, lib, true, yield)
		}
	}
	return s.MatchLibrary
}

// foldMovies folds each of the library's movies matched to an older
// movie's TMDB id into that movie, so a copy in another folder or under
// another name joins the movie everything already points at. sum, if set,
// counts each as a file added to the older.
func (s *Scanner) foldMovies(libraryID uid.ID, sum *Summary) error {
	pairs, err := s.Items.MovieDuplicates(libraryID)
	if err != nil {
		return err
	}
	for _, p := range pairs {
		if err := s.Editions.Fold(p[0], p[1]); err != nil {
			return err
		}
		logstore.Log("scan").Info("Duplicate movie folded into the older one", "item_id", p[0], "folded_id", p[1])
		if sum == nil {
			continue
		}
		if slices.Contains(sum.created, p[1]) {
			sum.Added[item.Movie]--
		} else {
			sum.Removed[item.Movie]++
		}
		sum.Updated[item.Movie]++
	}
	return nil
}

// foldSongs folds each of the music library's songs whose files are all
// gone into its one twin with a file on disk (see item.Repo.SongTwins), as
// a file renamed without a fingerprint to tell it by is made again at its
// new path. sum counts each as a file moved to the twin. A scan that could
// not walk every library folder folds nothing.
func (s *Scanner) foldSongs(lib *library.Library, folders []*library.Folder, sum *Summary) error {
	if lib.Kind != library.Music || sum.partial {
		return nil
	}
	pairs, err := s.Items.SongTwins(lib.ID)
	if err != nil {
		return err
	}
	ls := listings{}
	for _, p := range pairs {
		files, err := s.Files.FilesForItem(p[1])
		if err != nil {
			return err
		}
		if slices.ContainsFunc(files, func(f *mediafile.File) bool { return !ls.gone(rootOf(folders, f.Path), f.Path) }) {
			continue
		}
		dead, err := s.Items.Get(p[1])
		if err != nil {
			return err
		}
		if err := s.Editions.Fold(p[0], p[1]); err != nil {
			return err
		}
		logstore.Log("scan").Info("Song with every file gone folded into its twin", "item_id", p[0], "folded_id", p[1])
		if err := s.pruneArtists(dead, sum); err != nil {
			return err
		}
		if slices.Contains(sum.created, p[0]) {
			sum.Added[item.Song]--
		} else {
			sum.Removed[item.Song]++
		}
		sum.Updated[item.Song]++
	}
	return nil
}

func (s *Scanner) syncFile(ctx context.Context, lib *library.Library, c candidate, sum *Summary) error {
	before := sum.added()
	itemIDs, err := s.resolve(lib, c, sum)
	if err != nil || len(itemIDs) == 0 {
		if err == nil {
			sum.loose = append(sum.loose, c.path)
		}
		return err
	}
	f, err := s.Files.FileByPath(c.path)
	switch {
	case errors.Is(err, db.ErrNotFound):
		f = &mediafile.File{Path: c.path, SizeBytes: c.size, FileModifiedAt: c.mod}
		if err := s.Files.CreateFile(f); err != nil {
			return err
		}
		if sum.added() == before {
			sum.Updated[sum.leaf]++ // another file for an item we already had
		}
	case err != nil:
		return err
	case f.SizeBytes != c.size || !f.FileModifiedAt.Equal(c.mod):
		f.SizeBytes, f.FileModifiedAt, f.ProbedAt = c.size, c.mod, nil
		if err := s.Files.UpdateFile(f); err != nil {
			return err
		}
		if err := s.dropPreviews(f.ID); err != nil {
			return err
		}
		if lib.Kind == library.Movies || lib.Kind == library.TV {
			if err := s.Items.DeleteLocal(itemIDs); err != nil {
				return err
			}
		}
		sum.Updated[sum.leaf]++
	}
	fresh := f.ProbedAt == nil
	var probeErr error
	if fresh {
		if probeErr = s.probeFile(ctx, f); probeErr != nil {
			sum.ProbeFailed++ // stays unprobed, so the next scan tries again
		}
	} else if err := s.backfill(ctx, f); err != nil {
		return err
	}
	return errors.Join(s.place(lib, f, itemIDs, fresh, sum), probeErr)
}

// place files f under each of its items, then takes it from items it no
// longer belongs to, pruning them if that empties them. In a Movies library
// the {edition-Name} tag picks the edition and untagged runtimes tell cuts
// apart; every other item has one edition. A file already in exactly these
// items and not just probed stays where it is.
func (s *Scanner) place(lib *library.Library, f *mediafile.File, itemIDs []uid.ID, fresh bool, sum *Summary) error {
	linked, err := s.Editions.ItemIDs(f.ID)
	if err != nil {
		return err
	}
	want := slices.SortedFunc(slices.Values(itemIDs), uid.ID.Compare)
	if !fresh && slices.Equal(linked, want) {
		return nil
	}
	tag, cuts := "", lib.Kind == library.Movies
	if cuts {
		tag = parse.Edition(f.Path)
	}
	for _, id := range want {
		if _, err := s.Editions.Place(f.ID, id, tag, f.DurationMs, cuts); err != nil {
			return err
		}
	}
	for _, id := range linked {
		if slices.Contains(want, id) {
			continue
		}
		if err := s.Editions.Unlink(f.ID, id); err != nil {
			return err
		}
		if err := s.pruneEmpty(id, sum); err != nil {
			return err
		}
	}
	return nil
}

// probeFile records a file's container, tracks and chapters. A failure is
// recorded on the file unless the scan itself was stopped.
func (s *Scanner) probeFile(ctx context.Context, f *mediafile.File) error {
	res, err := s.probe(ctx, f.Path)
	now := s.Now().UTC()
	if err != nil {
		if ctx.Err() == nil {
			f.ProbeFailedAt, f.ProbeError = &now, err.Error()
			err = errors.Join(err, s.Files.UpdateFile(f))
		}
		return err
	}
	f.Container, f.DurationMs, f.Bitrate, f.ProbedAt = res.Container, res.DurationMs, res.Bitrate, &now
	f.ProbeFailedAt, f.ProbeError, f.Fingerprint = nil, "", s.fingerprint(ctx, f.Path)
	if err := s.Files.UpdateFile(f); err != nil {
		return err
	}
	for _, t := range res.Tracks {
		t.MediaFileID = f.ID
	}
	for _, ch := range res.Chapters {
		ch.MediaFileID = f.ID
	}
	if err := s.Files.ReplaceTracks(f.ID, res.Tracks); err != nil {
		return err
	}
	return s.Files.ReplaceChapters(f.ID, res.Chapters)
}

// chapterThumbs makes the thumbnail of each of f's chapters not yet tried,
// and returns how many it made. A failure is recorded on its chapter unless
// the run itself was stopped.
func (s *Scanner) chapterThumbs(ctx context.Context, f *mediafile.File) (int, error) {
	chs, err := s.Files.Chapters(f.ID)
	if err != nil {
		return 0, err
	}
	made := 0
	for _, ch := range chs {
		if ch.ThumbnailTried() {
			continue
		}
		out := filepath.Join(s.ThumbDir, f.ID.String(), strconv.Itoa(ch.Position)+".jpg")
		tctx, cancel := context.WithTimeout(ctx, runLimit)
		err := s.Thumb(tctx, f.Path, ch.Position, ch.StartMs, ch.EndMs, out)
		cancel()
		switch {
		case ctx.Err() != nil:
			return made, ctx.Err()
		case err != nil:
			logstore.Log("scan").Warn("Chapter thumbnail failed", "path", f.Path, "chapter", ch.Position, "err", err)
			err = s.Files.ChapterThumbnailFailed(ch.ID)
		default:
			made++
			err = s.Files.SetChapterThumbnail(ch.ID, out)
		}
		// The file's title or library was deleted while its thumbnails were made.
		if errors.Is(err, db.ErrNotFound) {
			return made, os.RemoveAll(filepath.Dir(out))
		} else if err != nil {
			return made, err
		}
	}
	return made, nil
}
