package transcode

import (
	"context"
	"encoding/binary"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playback"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// seamSource synthesizes 39 s of a steady 1 kHz tone, at rate for a song,
// so any sample lost, repeated or garbled where two runs meet stands out,
// with H.264 keyframes every 2 s and B-frames when video. Timestamps in MP4
// and FLAC are exact.
func seamSource(t *testing.T, video bool, rate int) string {
	t.Helper()
	if _, err := exec.LookPath("ffmpeg"); err != nil || testing.Short() {
		t.Skip("ffmpeg not installed")
	}
	p := filepath.Join(t.TempDir(), "tone.flac")
	args := []string{"-v", "error", "-f", "lavfi", "-i", "sine=f=1000:r=" + strconv.Itoa(rate) + ":d=39,volume=4", "-ac", "2", "-c:a", "flac", p}
	if video {
		p = filepath.Join(t.TempDir(), "tone.mp4")
		// The tone is in the front left of a 5.1 track, so a stereo
		// conversion downmixes it.
		args = []string{"-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=39", "-f", "lavfi", "-i", "sine=f=1000:r=48000:d=39,volume=4",
			"-filter_complex", "[1]pan=5.1|FL=c0|FR=0*c0|FC=0*c0|LFE=0*c0|BL=0*c0|BR=0*c0[a]", "-map", "0:v", "-map", "[a]",
			"-c:v", "libx264", "-preset", "ultrafast", "-g", "48", "-keyint_min", "48", "-sc_threshold", "0", "-bf", "2", "-c:a", "aac", "-b:a", "384k", p}
	}
	if out, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil { //nolint:gosec // test temp path
		t.Fatalf("%v %s", err, out)
	}
	return p
}

// servedTwoRuns plays job's segments from a first encoder run, then encodes
// them again from segment k in a second run, as after a seek back past
// segments deleted behind the playhead, and joins what a player is served:
// the first run's segments before k and the second's from k. With orphan,
// segment k-1 is gone too when the second run starts, as for a run started
// by a seek that a later one, from further back, runs into. It returns that
// join and the first run's own, each a playable file.
func servedTwoRuns(t *testing.T, job Job, segs, k int, orphan bool) (joined, whole string) {
	t.Helper()
	m := New(Config{Root: t.TempDir(), Ahead: 1000, Reach: 1000})
	defer m.Close()
	ctx := context.Background()
	st := Stream{SessionID: uid.N(1), Key: "0-0", Job: job}
	ts := job.Entry.TS
	var head []byte
	if !ts {
		p, err := m.Init(ctx, st, 0)
		must(t, err)
		head, err = os.ReadFile(p) //nolint:gosec // test temp path
		must(t, err)
	}
	read := func(n int) []byte {
		p, err := m.Segment(ctx, st, n)
		must(t, err)
		b, err := os.ReadFile(p) //nolint:gosec // test temp path
		must(t, err)
		return b
	}
	first := make([][]byte, segs)
	for n := range segs {
		first[n] = read(n)
	}
	dir := m.dir(st)
	gone := k
	if orphan {
		gone = k - 1
	}
	for n := gone; n < segs; n++ {
		must(t, os.Remove(filepath.Join(dir, segmentName(n, ts))))
	}
	j, w := append([]byte{}, head...), append([]byte{}, head...)
	for n := range segs {
		w = append(w, first[n]...)
		if n < k {
			j = append(j, first[n]...)
		} else {
			j = append(j, read(n)...)
		}
	}
	ext := ".mp4"
	if ts {
		ext = ".ts"
	}
	joined, whole = filepath.Join(t.TempDir(), "joined"+ext), filepath.Join(t.TempDir(), "whole"+ext)
	must(t, os.WriteFile(joined, j, 0o600)) //nolint:gosec // test temp path
	must(t, os.WriteFile(whole, w, 0o600))  //nolint:gosec // test temp path
	return joined, whole
}

// audioPackets lists the first audio track's packets as pts and duration in
// its own time base.
func audioPackets(t *testing.T, path string) [][2]int64 {
	t.Helper()
	out, err := exec.Command("ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "packet=pts,duration", "-of", "csv=p=0", path).Output() //nolint:gosec // test temp path
	must(t, err)
	var ps [][2]int64
	for l := range strings.FieldsSeq(string(out)) {
		f := strings.Split(strings.TrimSuffix(l, ","), ",")
		pts, err1 := strconv.ParseInt(f[0], 10, 64)
		dur, err2 := strconv.ParseInt(f[1], 10, 64)
		if err1 != nil || err2 != nil {
			t.Fatalf("packet %q", l)
		}
		ps = append(ps, [2]int64{pts, dur})
	}
	return ps
}

func decodeAudio(t *testing.T, path string) []float32 {
	t.Helper()
	out, err := exec.Command("ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-f", "f32le", "-").Output() //nolint:gosec // test temp path
	must(t, err)
	s := make([]float32, len(out)/4)
	for i := range s {
		s[i] = math.Float32frombits(binary.LittleEndian.Uint32(out[4*i:]))
	}
	return s
}

// Converted audio of two encoder runs joins where the second starts as if
// one run had made it all: each AAC frame follows the one before, none
// repeated or missing, and the decoded tone matches one run's to within the
// codec's own noise.
func TestAudioContinuesAcrossRuns(t *testing.T) {
	const durMs, k = 39_000, 5
	song := func(ts bool, rate int) Job {
		return Job{Entry: &session.PlanEntry{VideoAction: "copy", AudioAction: "convert", AudioChannels: 2, TopBitrate: 256e3, TS: ts},
			Audio: &mediafile.Track{StreamIndex: 0, Kind: mediafile.Audio, Codec: "flac", Channels: ptr(2), SampleRate: ptr(rate)}}
	}
	video := func(convert, ts bool) Job {
		e := &session.PlanEntry{VideoAction: "copy", AudioAction: "convert", AudioChannels: 2, TS: ts}
		fps := 24.0
		if convert {
			e.VideoAction, e.VideoCodec, e.Encoder = "convert", "h264", session.EncoderSoftware
		}
		return Job{Entry: e, Rung: playback.Rung{Width: 320, Height: 180, Bitrate: 300e3},
			Video: &mediafile.Track{StreamIndex: 0, Kind: mediafile.Video, Codec: "h264", Width: ptr(320), Height: ptr(180), FrameRate: &fps},
			Audio: &mediafile.Track{StreamIndex: 1, Kind: mediafile.Audio, Codec: "aac", Channels: ptr(6), SampleRate: ptr(48000)}}
	}
	cases := []struct {
		name string
		job  Job
		// Matroska keeps times in milliseconds, so a run starting past zero
		// meets the AAC grid up to half of one away from where a run from
		// zero, counting samples, does: no frame is lost or repeated, but
		// the tone steps by that much.
		mkv bool
	}{
		{"song", song(false, 44100), false},
		{"song MPEG-TS", song(true, 44100), false},
		{"96 kHz song", song(false, 96000), false},
		{"copied video", video(false, false), false},
		{"copied video MPEG-TS", video(false, true), false},
		{"copied video Matroska", video(false, false), true},
		{"converted video", video(true, false), false},
		{"converted video MPEG-TS", video(true, true), false},
	}
	for _, c := range cases {
		for _, orphan := range []bool{false, true} {
			name := c.name
			if orphan {
				name += " without its predecessor"
			}
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				j := c.job
				j.Input = seamSource(t, j.Video != nil, *j.Audio.SampleRate)
				if c.mkv {
					mkv := filepath.Join(t.TempDir(), "tone.mkv")
					if out, err := exec.Command("ffmpeg", "-v", "error", "-i", j.Input, "-c", "copy", mkv).CombinedOutput(); err != nil { //nolint:gosec // test temp path
						t.Fatalf("%v %s", err, out)
					}
					j.Input = mkv
				}
				var probed []Bound
				if j.Video != nil && j.Entry.VideoAction == session.ActionCopy {
					var err error
					probed, err = New(Config{Root: t.TempDir()}).Bounds(context.Background(), fileOf(j.Input, durMs))
					must(t, err)
				}
				j.Bounds = StreamBounds(j.Entry, j.Video, j.Audio, probed, durMs)
				segs := len(Durations(j.Bounds, durMs))
				joined, whole := servedTwoRuns(t, j, segs, k, orphan)

				ps := audioPackets(t, joined)
				for i := 1; i < len(ps); i++ {
					// MPEG-TS rounds each time to its 90 kHz clock on its own.
					if want := ps[i-1][0] + ps[i-1][1]; ps[i][0] < want-1 || ps[i][0] > want+1 {
						t.Fatalf("audio packet %d of %d is at %d, the one before ends at %d", i, len(ps), ps[i][0], want)
					}
				}
				if c.mkv {
					return
				}
				a, b := decodeAudio(t, joined), decodeAudio(t, whole)
				if len(a) != len(b) {
					t.Fatalf("the join decodes to %d samples, one run to %d", len(a), len(b))
				}
				worst, at := 0.0, 0
				for i := range a {
					if d := math.Abs(float64(a[i] - b[i])); d > worst {
						worst, at = d, i
					}
				}
				// The tone peaks at 0.5, and one run's coding noise on it is
				// under 0.001; a sample lost or repeated departs by 0.06.
				if worst > 0.002 {
					t.Errorf("the join departs from one run by %.4f (%.1f dBFS) at sample %d of %d", worst, 20*math.Log10(worst), at, len(a))
				}
				t.Logf("%d packets contiguous, worst departure %.5f (%.1f dBFS)", len(ps), worst, 20*math.Log10(max(worst, 1e-9)))
			})
		}
	}
}
