package scan

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/seekpreview"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/thumbs"
)

// MakePreviews keeps the keyframes of every file not yet probed for them,
// then makes the chapter thumbnails not yet tried of every file, then seek
// preview frames for every file that has none. After each file it stops if
// yield reports another task waiting, and then reports more: the files left
// are what NeedingKeyframes, NeedingChapterThumbnails and NeedingPreviews
// return next time. A file whose keyframes or previews fail is recorded and
// left out until it changes, and a chapter whose thumbnail fails until its
// file is probed again; a file that is not on disk is passed over.
func (s *Scanner) MakePreviews(ctx context.Context, progress func(float64), yield func() bool) (string, bool, error) {
	var chaptered []*mediafile.File
	if s.ThumbDir != "" {
		var err error
		if chaptered, err = s.Files.NeedingChapterThumbnails(); err != nil {
			return "", false, err
		}
	}
	var keyed []*mediafile.File
	if s.Bounds != nil {
		var err error
		if keyed, err = s.Files.NeedingKeyframes(); err != nil {
			return "", false, err
		}
	}
	files, err := s.Files.NeedingPreviews()
	if err != nil {
		return "", false, err
	}
	steps, step := len(keyed)+len(chaptered)+len(files), 0
	// The first file always gets its turn, so a run that gives way gets on.
	gaveWay := func() bool {
		step++
		return step > 1 && yield != nil && yield()
	}
	report := func() {
		if progress != nil {
			progress(float64(step) / float64(steps))
		}
	}
	keyframed, thumbed, done, failed, more := 0, 0, 0, 0, false
	summary := func() string { return previewsSummary(keyframed, thumbed, done, failed, more) }
	for _, f := range keyed {
		if more = gaveWay(); more {
			return summary(), more, nil
		}
		if !fileExists(f.Path) {
			continue
		}
		err := s.Bounds(ctx, f)
		if err != nil && ctx.Err() != nil {
			return "", false, ctx.Err()
		}
		if err != nil {
			failed++
			logstore.Log("scan").Warn("Keyframes failed", "path", f.Path, "err", err)
			if err := s.Files.KeyframesFailed(f.ID, f.FileModifiedAt); err != nil && !s.gone(f.ID) {
				return "", false, err
			}
		} else {
			keyframed++
		}
		report()
	}
	for _, f := range chaptered {
		if more = gaveWay(); more {
			return summary(), more, nil
		}
		if fileExists(f.Path) {
			n, err := s.chapterThumbs(ctx, f)
			if thumbed += n; err != nil {
				return "", false, err
			}
		}
		report()
	}
	for _, f := range files {
		if err := ctx.Err(); err != nil {
			return "", false, err
		}
		if more = gaveWay(); more {
			break
		}
		if !fileExists(f.Path) {
			continue // a failure recorded now would outlast the outage
		}
		dir := filepath.Join(s.PreviewDir, f.ID.String())
		pctx, cancel := context.WithTimeout(ctx, previewsLimit(f))
		fr, err := thumbs.Previews(pctx, f.Path, dir)
		cancel()
		if err == nil {
			err = s.Previews.Put(&seekpreview.SeekPreview{MediaFileID: f.ID, Dir: dir, IntervalMs: fr.IntervalMs, Count: fr.Count, Width: fr.Width, Height: fr.Height})
			// The file's title or library was deleted while its frames were made.
			if err != nil && s.gone(f.ID) {
				_ = os.RemoveAll(dir)
				continue
			}
		} else if ctx.Err() == nil {
			err = errors.Join(err, s.Files.PreviewsFailed(f))
		}
		if err != nil {
			failed++
			logstore.Log("scan").Warn("Seek previews failed", "path", f.Path, "err", err)
		}
		done++
		report()
	}
	return summary(), more, nil
}

// previewsSummary is "4 keyframe probes, 2 chapter thumbnails, 3 files, 1
// failed, more to do", the probes and thumbnails only when there are some.
func previewsSummary(keyframed, thumbed, done, failed int, more bool) string {
	sum := plural(done, "file")
	if thumbed > 0 {
		sum = plural(thumbed, "chapter thumbnail") + ", " + sum
	}
	if keyframed > 0 {
		sum = plural(keyframed, "keyframe probe") + ", " + sum
	}
	if failed > 0 {
		sum += fmt.Sprintf(", %d failed", failed)
	}
	if more {
		sum += ", more to do"
	}
	return sum
}
