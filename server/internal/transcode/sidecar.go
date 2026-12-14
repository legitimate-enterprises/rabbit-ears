package transcode

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// sidecarTimeout bounds one extraction, which reads the whole file: long
// enough for an 80 GB remux on a volume reading 45 MB/s.
var sidecarTimeout = 30 * time.Minute

// Sidecar extracts the text subtitle track at streamIndex as WebVTT once per
// file, track and modification time. The first read takes the file's other
// text tracks among tracks with it, so asking for each in turn reads the
// file once; a track that read fails on is read alone, so a track ffmpeg
// cannot convert fails only itself. Writing sidecars removes the file's
// from before its modification time.
func (m *Manager) Sidecar(ctx context.Context, fileID uid.ID, input string, streamIndex int, tracks []*mediafile.Track) (string, error) {
	info, err := os.Stat(input)
	if err != nil {
		return "", err
	}
	dir, stamp := filepath.Join(m.root(), "sidecars"), info.ModTime().UnixNano()
	name := func(i int) string {
		return filepath.Join(dir, fmt.Sprintf("%s-%d-%d.vtt", fileID, i, stamp))
	}
	out := name(streamIndex)
	if exists(out) {
		return out, nil
	}
	// As with Bounds, a read outlives the request that started it and is
	// shared by the requests arriving while it runs under its key. It
	// reports the stream indexes it read, which its starter chose.
	extract := func(key string, ids func() []int) ([]int, error) {
		ch := m.probes.DoChan(key, func() (any, error) {
			read := ids()
			return read, extractSidecars(ctx, input, dir, read, name, fileID, stamp)
		})
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case r := <-ch:
			read, _ := r.Val.([]int)
			return read, r.Err
		}
	}
	read, err := extract(fmt.Sprintf("sidecars %s %d", fileID, stamp), func() []int {
		ids := []int{streamIndex}
		for _, t := range tracks {
			if t.StreamIndex != streamIndex && t.Kind == mediafile.Subtitle && t.SubtitleIsText != nil && *t.SubtitleIsText && !exists(name(t.StreamIndex)) {
				ids = append(ids, t.StreamIndex)
			}
		}
		return ids
	})
	switch {
	case exists(out):
		return out, nil
	case ctx.Err() != nil:
		return "", ctx.Err()
	case err != nil && slices.Equal(read, []int{streamIndex}):
		return "", err
	}
	// The shared read failed on some track or did not take this one.
	if _, err := extract(fmt.Sprintf("sidecar %s %d %d", fileID, streamIndex, stamp), func() []int { return []int{streamIndex} }); err != nil {
		return "", err
	}
	return out, nil
}

// extractSidecars writes the text tracks at the stream indexes ids, each to
// its name, in one read of input, all or none. Each read writes in a
// directory of its own, so reads of one track that overlap never write one
// file.
func extractSidecars(ctx context.Context, input, dir string, ids []int, name func(int) string, fileID uid.ID, stamp int64) error {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(dir, "tmp")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(tmp) }()
	outs := map[int]string{}
	for _, i := range ids {
		outs[i] = filepath.Join(tmp, filepath.Base(name(i)))
	}
	xctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), sidecarTimeout)
	defer cancel()
	//nolint:gosec // arguments are built from probed facts and server paths
	if b, err := exec.CommandContext(xctx, "nice", append([]string{"-n", "19", "ffmpeg"}, SidecarArgs(input, outs)...)...).CombinedOutput(); err != nil {
		return fmt.Errorf("%w: %w: %s", ErrEncoder, err, strings.TrimSpace(string(b)))
	}
	for _, i := range ids {
		if err := os.Rename(outs[i], name(i)); err != nil {
			return err
		}
	}
	// The file's sidecars named with another modification time, or with
	// none, are stale.
	old, _ := filepath.Glob(filepath.Join(dir, fmt.Sprintf("%s-*.vtt", fileID)))
	for _, p := range old {
		if !strings.HasSuffix(p, fmt.Sprintf("-%d.vtt", stamp)) {
			_ = os.Remove(p)
		}
	}
	return nil
}
