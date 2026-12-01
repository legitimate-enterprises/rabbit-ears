package transcode

import (
	"math"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
)

// toneFile writes 3 s of a 1 kHz tone at rate in layout, at the given peak
// in each channel, as lossless FLAC.
func toneFile(t *testing.T, layout string, peaks []float64, rate int) string {
	t.Helper()
	if _, err := exec.LookPath("ffmpeg"); err != nil || testing.Short() {
		t.Skip("ffmpeg not installed")
	}
	exprs := make([]string, len(peaks))
	for i, p := range peaks {
		exprs[i] = strconv.FormatFloat(p, 'f', -1, 64) + "*sin(2*PI*1000*t)"
	}
	p := filepath.Join(t.TempDir(), "tone.flac")
	src := "aevalsrc=" + strings.Join(exprs, "|") + ":c=" + layout + ":s=" + strconv.Itoa(rate) + ":d=3"
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", src, "-c:a", "flac", p).CombinedOutput(); err != nil { //nolint:gosec // test temp path
		t.Fatalf("%v %s", err, out)
	}
	return p
}

// downmixed converts input, of channels, to out channels as a download
// does, and decodes the result.
func downmixed(t *testing.T, input string, channels, out int) []float32 {
	t.Helper()
	return decodeAudio(t, converted(t, input, channels, out, 48000))
}

// converted converts input, of channels at rate, to out channels as a
// download does, and returns the file.
func converted(t *testing.T, input string, channels, out, rate int) string {
	t.Helper()
	j := Job{Input: input, Entry: &session.PlanEntry{VideoAction: "copy", AudioAction: "convert", AudioChannels: out},
		Audio: &mediafile.Track{StreamIndex: 0, Kind: mediafile.Audio, Codec: "flac", Channels: ptr(channels), SampleRate: ptr(rate)}}
	m4a := filepath.Join(t.TempDir(), "out.m4a")
	if b, err := exec.Command("ffmpeg", FileArgs(j, m4a)...).CombinedOutput(); err != nil { //nolint:gosec // test temp path
		t.Fatalf("%v %s", err, b)
	}
	return m4a
}

func peak(s []float32) float64 {
	p := 0.0
	for _, v := range s {
		p = max(p, math.Abs(float64(v)))
	}
	return p
}

// Fewer channels than the source's never sum past full scale: a tone in
// every channel at -3 dBFS, which the downmix matrix adds up to +4.6 dBFS,
// comes out under -1 dBFS.
func TestDownmixStaysUnderFullScale(t *testing.T) {
	const ceiling = 0.891 // -1 dBFS
	cases := []struct {
		name, layout string
		channels     int
		out          int
	}{
		{"5.1 to stereo", "5.1", 6, 2},
		{"7.1 to 5.1", "7.1", 8, 6},
		{"7.1 to stereo", "7.1", 8, 2},
		{"stereo to mono", "stereo", 2, 1},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			peaks := make([]float64, c.channels)
			for i := range peaks {
				peaks[i] = 0.708
			}
			p := peak(downmixed(t, toneFile(t, c.layout, peaks, 48000), c.channels, c.out))
			if p > ceiling {
				t.Errorf("peak %.3f (%+.2f dBFS), over %.3f", p, 20*math.Log10(p), ceiling)
			}
			t.Logf("peak %+.2f dBFS", 20*math.Log10(p))
		})
	}
}

// A downmix that never neared full scale is the plain matrix's, sample for
// sample: dialog in the center at -20 dBFS and ambience in the rest at -30.
func TestDownmixLeavesQuietMaterial(t *testing.T) {
	in := toneFile(t, "5.1", []float64{0.0316, 0.0316, 0.1, 0.0316, 0.0316, 0.0316}, 48000)
	got := downmixed(t, in, 6, 2)
	ref := filepath.Join(t.TempDir(), "ref.m4a")
	if b, err := exec.Command("ffmpeg", "-v", "error", "-i", in, "-c:a", "aac", "-ac", "2", "-b:a", "128000", ref).CombinedOutput(); err != nil { //nolint:gosec // test temp path
		t.Fatalf("%v %s", err, b)
	}
	want := decodeAudio(t, ref)
	if len(got) != len(want) {
		t.Fatalf("%d samples, the plain matrix makes %d", len(got), len(want))
	}
	worst := 0.0
	for i := range got {
		worst = max(worst, math.Abs(float64(got[i]-want[i])))
	}
	if worst > 1e-6 {
		t.Errorf("departs from the plain matrix by %.6f", worst)
	}
}

// Audio above 48 kHz converts to the 44.1 or 48 kHz it is a multiple of;
// anything at or below 48 kHz keeps its rate.
func TestHiResAudioResamples(t *testing.T) {
	for src, want := range map[int]int{192000: 48000, 176400: 44100, 96000: 48000, 88200: 44100, 48000: 48000, 44100: 44100, 22050: 22050} {
		if got := AudioRate(&mediafile.Track{SampleRate: ptr(src)}); got != want {
			t.Errorf("AudioRate(%d) = %d, want %d", src, got, want)
		}
		j := Job{Entry: &session.PlanEntry{VideoAction: "copy", AudioAction: "convert", AudioChannels: 2}, OutDir: "/out",
			Audio: &mediafile.Track{StreamIndex: 0, Kind: mediafile.Audio, Codec: "flac", Channels: ptr(2), SampleRate: ptr(src)}}
		args := strings.Join(Args(j), " ")
		if resampled := strings.Contains(args, "osr="+strconv.Itoa(want)+":filter_size=64"); resampled != (src != want) {
			t.Errorf("%d Hz: %s", src, args)
		}
	}
	out, err := exec.Command("ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate", "-of", "csv=p=0", //nolint:gosec // test temp path
		converted(t, toneFile(t, "stereo", []float64{0.5, 0.5}, 88200), 2, 2, 88200)).Output()
	must(t, err)
	if got := strings.TrimSpace(string(out)); got != "44100" {
		t.Errorf("an 88.2 kHz source encodes at %s Hz", got)
	}
}
