// Package transcode turns a plan entry into ffmpeg invocations and runs them:
// HLS fragmented MP4 or MPEG-TS segments encoded lazily near the playhead,
// one encoder per session, a limit on simultaneous video transcodes, and
// subtitle sidecars.
package transcode

import (
	"fmt"
	"maps"
	"math"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playback"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
)

// SegmentSeconds is the HLS segment length. Converted video forces a
// keyframe on every boundary so segments are exactly this long.
const SegmentSeconds = 6

// InitName is the fMP4 initialization segment in an encoder's directory.
const InitName = "init.mp4"

// runInit is where one encoder run writes its initialization segment; the
// Manager publishes the first run's as InitName and keeps it.
const runInit = "run.mp4"

// SegmentName is the file of fMP4 segment n in an encoder's directory.
func SegmentName(n int) string { return segmentName(n, false) }

// segmentName is the file of segment n, MPEG-TS when ts.
func segmentName(n int, ts bool) string { return strconv.Itoa(n) + segmentExt(ts) }

func segmentExt(ts bool) string {
	if ts {
		return ".ts"
	}
	return ".m4s"
}

// Job is one encoder run: an entry at one rung, starting at a segment.
type Job struct {
	Input    string
	Entry    *session.PlanEntry
	Video    *mediafile.Track // nil for a file without video
	Audio    *mediafile.Track // nil for a file without audio
	Subtitle *mediafile.Track // read only when the entry burns it in
	Rung     playback.Rung
	Segment  int
	OutDir   string
	// Bounds are the segment starts, as StreamBounds gives them. With video
	// the encoder writes one file per keyframe and the Manager joins them
	// into segments.
	Bounds []Bound
	// AudioFrom is the frame on the AAC grid that converted audio starts
	// at in a run past segment zero; nil starts it where the run's first
	// segment nominally does.
	AudioFrom *int64
}

// gops reports whether the encoder writes one file per keyframe.
func (j Job) gops() bool {
	return j.Bounds != nil && j.Video != nil
}

// gopName is the encoder's file for the n-th keyframe of its run, when
// copying video against Bounds.
func gopName(n int, ts bool) string { return "g" + segmentName(n, ts) }

// vtDecodes is the source codecs every Apple silicon VideoToolbox decodes. The
// hardware path keeps frames on the GPU, so a source outside it must decode
// in software; the encoder stays in hardware either way.
var vtDecodes = map[string]bool{"h264": true, "hevc": true, "mpeg2video": true, "prores": true}

const sdr = "color_matrix=bt709:color_primaries=bt709:color_transfer=bt709"

// lead is how many seconds after the source's timeline every run's sits. A
// muxer handed a time before zero, as a run from the start is by leading
// B-frames' decode times and by an audio encoder's first packet, moves that
// whole run later, off every other run's timeline.
const lead = 1

// Shift is the seconds a stream's media timeline sits after the source's:
// lead, and for MPEG-TS the muxer's delay too.
func Shift(ts bool) float64 {
	if ts {
		return lead + tsDelay
	}
	return lead
}

// Args builds the ffmpeg command line for j. Timestamps sit lead seconds
// after the source's timeline, so segment n starts at lead+n*SegmentSeconds
// whichever segment the encoder started from; the keyframe expression sees
// time from the seek point, so it needs no offset. Copied video can only
// split on the source's keyframes; with Bounds its segments follow them
// exactly. Converted audio of a stream with Bounds, or of a song, reads the
// file a second time, from before the run's first segment, so its AAC
// frames continue the run before's (see audioArgs).
func Args(j Job) []string {
	e := j.Entry
	convert, _, hwDecode := j.modes()
	start := j.Segment * SegmentSeconds
	gops, aligned := j.gops(), j.aligned()
	a := []string{"-hide_banner", "-nostdin", "-v", "error", "-y"}
	if hwDecode {
		a = append(a, "-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld")
	}
	audioIn := 0
	if aligned && j.Video == nil {
		a = append(append(a, j.audioSeek()...), "-copyts", "-i", j.Input)
	} else {
		seek := strconv.Itoa(start)
		if gops && !convert {
			// Just before the keyframe: ffmpeg seeks a container that is not
			// indexed by presentation time, such as Matroska with B-frames, to
			// an earlier keyframe, and -copypriorss 0 drops what comes before
			// the seek.
			seek = strconv.FormatFloat(j.Bounds[j.Segment].At-0.0005, 'f', -1, 64)
		}
		a = append(a, "-ss", seek, "-copyts", "-i", j.Input)
		if aligned {
			a = append(append(a, j.audioSeek()...), "-i", j.Input)
			audioIn = 1
		}
	}
	offset := lead
	if convert && !gops {
		// Trim copied audio to the seek point too, or the muxer measures the
		// first segment from an earlier audio packet and cuts it short.
		a = append(a, "-ss", strconv.Itoa(start))
		offset += start
	}
	a = append(a, "-output_ts_offset", strconv.Itoa(offset))
	if gops {
		a = append(a, "-copypriorss", "0")
	}
	a = append(a, streamArgs(j, audioIn, aligned)...)
	hlsTime, first, name := strconv.Itoa(SegmentSeconds), j.Segment, "%d"+segmentExt(e.TS)
	switch {
	case gops:
		// A cut at every keyframe; the Manager groups them by Bounds.
		hlsTime, first, name = "0.001", 0, "g%d"+segmentExt(e.TS)
	case aligned:
		hlsTime = songTime(AudioRate(j.Audio))
	}
	a = append(a, "-map_metadata", "-1", "-map_chapters", "-1", "-f", "hls", "-hls_time", hlsTime)
	if e.TS {
		a = append(a, "-hls_segment_type", "mpegts")
	} else {
		// frag_discont writes every fragment at its own decode time, so
		// segments from encoders started at different points line up.
		a = append(a, "-hls_segment_type", "fmp4", "-hls_segment_options", "movflags=+frag_discont", "-hls_fmp4_init_filename", runInit)
	}
	return append(a, "-hls_flags", "temp_file", "-hls_list_size", "0", "-start_number", strconv.Itoa(first),
		"-hls_segment_filename", filepath.Join(j.OutDir, name), filepath.Join(j.OutDir, "encoder.m3u8"))
}

// modes reports whether j converts video, burns a subtitle into it, and
// decodes it in hardware.
func (j Job) modes() (convert, burn, hwDecode bool) {
	e := j.Entry
	convert = e.VideoAction == session.ActionConvert && j.Video != nil
	burn = convert && e.SubtitleAction == session.SubtitleBurn && j.Subtitle != nil
	hwDecode = convert && e.Encoder == session.EncoderHardware && !burn && vtDecodes[j.Video.Codec]
	return
}

// streamArgs maps j's video and audio, each encoded or copied as its entry
// says; the audio from input audioIn, on the shared AAC grid when aligned.
func streamArgs(j Job, audioIn int, aligned bool) []string {
	e := j.Entry
	convert, burn, hwDecode := j.modes()
	var a []string
	if j.Video != nil {
		switch {
		case !convert:
			a = append(a, "-map", stream(j.Video), "-c:v", "copy")
			if j.Video.Codec == "hevc" && !e.TS {
				// As Annex B the muxer builds the init segment's parameter
				// sets from the stream; a source that keeps them only there
				// otherwise gets none, and no Apple player decodes that.
				a = append(a, "-tag:v", "hvc1", "-bsf:v", "hevc_mp4toannexb")
			}
		case burn:
			// A subtitle's canvas has a size of its own, as a UHD disc's 1080p
			// PGS, so picture and subtitle each scale to the rung to meet.
			size := fmt.Sprintf("scale=w=%d:h=%d", j.Rung.Width, j.Rung.Height)
			overlay := "overlay=eof_action=pass"
			if e.VideoCodec == "hevc" {
				// overlay blends in 8 bits unless told otherwise.
				overlay += ":format=yuv420p10"
			}
			a = append(a, "-filter_complex", fmt.Sprintf("[%s]%s%s[v];[%s]%s[s];[v][s]%s,format=%s[out]",
				stream(j.Video), size, swToneMap(e), stream(j.Subtitle), size, overlay, pixFmt(e)), "-map", "[out]")
		case hwDecode:
			vf := fmt.Sprintf("scale_vt=w=%d:h=%d", j.Rung.Width, j.Rung.Height)
			if e.ToneMap {
				vf += ":" + sdr
			}
			a = append(a, "-map", stream(j.Video), "-vf", vf)
		default:
			a = append(a, "-map", stream(j.Video), "-vf", fmt.Sprintf("scale=w=%d:h=%d%s,format=%s", j.Rung.Width, j.Rung.Height, swToneMap(e), pixFmt(e)))
		}
		if convert {
			a = append(a, videoEncoder(e)...)
			b := j.Rung.Bitrate
			// A huge GOP leaves the forced boundary keyframes as the only ones.
			a = append(a, "-b:v", strconv.FormatInt(b, 10), "-maxrate", strconv.FormatInt(b, 10), "-bufsize", strconv.FormatInt(2*b, 10),
				"-g", "100000", "-force_key_frames", fmt.Sprintf("expr:gte(t,n_forced*%d)", SegmentSeconds))
		}
	}
	if j.Audio != nil {
		a = append(a, "-map", strconv.Itoa(audioIn)+":"+strconv.Itoa(j.Audio.StreamIndex))
		if e.AudioAction == session.ActionConvert {
			a = append(a, audioArgs(j, aligned)...)
		} else {
			a = append(a, "-c:a", "copy")
		}
	}
	return a
}

// FileArgs builds the ffmpeg command line converting j into one MP4 (an
// M4A for a song) at out, whole and with its index first so it plays
// while still arriving. ffmpeg reports its progress on stdout.
func FileArgs(j Job, out string) []string {
	_, _, hwDecode := j.modes()
	a := []string{"-hide_banner", "-nostdin", "-v", "error", "-y", "-progress", "pipe:1", "-nostats"}
	if hwDecode {
		a = append(a, "-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld")
	}
	a = append(append(a, "-i", j.Input), streamArgs(j, 0, false)...)
	return append(a, "-map_metadata", "-1", "-movflags", "+faststart", "-f", "mp4", out)
}

func stream(t *mediafile.Track) string { return "0:" + strconv.Itoa(t.StreamIndex) }

// aacFrame is the samples in one AAC frame.
const aacFrame = 1024

// preroll is how many AAC frames a run encodes before its first kept one,
// for the encoder's overlapping transform and adaptive state to settle into
// what an earlier run reached there: about two seconds, which a join needs
// to match one run to within the codec's noise.
const preroll = 96

// aligned reports whether j's converted audio sits on the shared AAC grid:
// frame k starts at k*aacFrame samples of AudioRate from the source's zero,
// in every run of the stream.
func (j Job) aligned() bool {
	return j.Audio != nil && j.Entry.AudioAction == session.ActionConvert && j.Bounds != nil
}

// AudioRate is the sample rate t converts to: its own, or for a source
// above 48 kHz the 44.1 kHz or 48 kHz it is a multiple of.
func AudioRate(t *mediafile.Track) int {
	if t == nil || t.SampleRate == nil {
		return 48000
	}
	switch r := *t.SampleRate; {
	case r <= 48000:
		return r
	case r%44100 == 0:
		return 44100
	}
	return 48000
}

// songFrames is the AAC frames in each segment of a song at rate r.
func songFrames(r int) int64 { return int64(math.Round(SegmentSeconds * float64(r) / aacFrame)) }

// songTime is the muxer's segment length for a song at rate r: a hair
// under songFrames, so a frame on the cut, its time rounded to MPEG-TS's
// 90 kHz clock, still starts the next segment; the hair adds up across a
// run's segments to under a frame within three hours.
func songTime(r int) string {
	return strconv.FormatFloat(float64(songFrames(r))*aacFrame/float64(r)-0.000012, 'f', 6, 64)
}

// audioFrom is the frame of the grid j's first kept AAC frame starts at.
// Without AudioFrom: a song's segment n starts a frame before n songFrames,
// as the run from zero writes one of encoder priming first; a segment with
// video, at the first frame not before its bound, where the muxer puts the
// first audio packet after a keyframe without B-frames before it.
func (j Job) audioFrom() int64 {
	if j.AudioFrom != nil {
		return *j.AudioFrom
	}
	r := float64(AudioRate(j.Audio))
	if j.Video == nil {
		return int64(j.Segment)*songFrames(int(r)) - 1
	}
	return int64(math.Ceil(j.Bounds[j.Segment].At*r/aacFrame - 1e-9))
}

// audioSeek is the input options reading j's audio from preroll frames
// before its first kept one, and a second more for the seek to land in.
// The run from zero reads from the start: a seek to zero can lose a
// container's first frame.
func (j Job) audioSeek() []string {
	if j.Segment == 0 {
		return nil
	}
	at := float64(max(j.audioFrom()-preroll, 0))*aacFrame/float64(AudioRate(j.Audio)) - 1
	if at <= 0 {
		return nil
	}
	return []string{"-ss", strconv.FormatFloat(at, 'f', 6, 64)}
}

// audioArgs encodes j's audio as AAC. Aligned, a run past segment zero
// starts its audio on the grid preroll frames early and drops the packets
// before audioFrom, so its first kept frame is the one an earlier run wrote
// there, bit for bit in all but the encoder's rounding.
func audioArgs(j Job, aligned bool) []string {
	e := j.Entry
	out := max(e.AudioChannels, 1)
	a := []string{"-c:a", "aac", "-ac", strconv.Itoa(out), "-b:a", strconv.FormatInt(playback.AudioBitrate(e, j.Video == nil), 10)}
	var resample []string
	if aligned {
		first := int64(0)
		if j.Segment > 0 {
			k := j.audioFrom()
			first = max(k-preroll, 0) * aacFrame
			// The filter sees encoder time, before -output_ts_offset.
			drop := strconv.FormatFloat((float64(k)-0.5)*aacFrame/float64(AudioRate(j.Audio)), 'f', 9, 64)
			a = append(a, "-bsf:a", "noise=drop=lt(pts*tb\\,"+drop+")")
		}
		// async pads or trims the start to first, on the grid.
		resample = append(resample, "async=1", "first_pts="+strconv.FormatInt(first, 10))
	}
	if r := AudioRate(j.Audio); j.Audio == nil || j.Audio.SampleRate == nil || *j.Audio.SampleRate != r {
		// Twice the default filter keeps what folds back from above the
		// new Nyquist frequency 50 dB down rather than 20.
		resample = append(resample, "osr="+strconv.Itoa(r), "filter_size=64")
	}
	src := 2
	if j.Audio != nil && j.Audio.Channels != nil {
		src = *j.Audio.Channels
	}
	if out >= src {
		if resample == nil {
			return a
		}
		return append(a, "-af", "aresample="+strings.Join(resample, ":"))
	}
	// The downmix matrix sums channels at full weight, so correlated ones
	// pass full scale; the limiter, with its lookahead's delay taken back
	// out, leaves every sample under its ceiling as it was. The ceiling,
	// -3 dBFS, leaves the AAC encoder room to overshoot and stay under -1.
	resample = append(resample, "ochl="+downmixLayouts[out])
	return append(a, "-af", "aresample="+strings.Join(resample, ":")+",alimiter=limit=0.708:attack=5:release=50:level=0:latency=1")
}

// downmixLayouts is the layout each channel count downmixes to, as AAC
// codes it.
var downmixLayouts = map[int]string{1: "mono", 2: "stereo", 3: "3.0", 4: "4.0", 5: "5.0", 6: "5.1", 7: "6.1(back)", 8: "7.1"}

// swToneMap is swscale's perceptual HDR-to-SDR mapping, as options that
// follow a scale filter's size.
func swToneMap(e *session.PlanEntry) string {
	if !e.ToneMap {
		return ""
	}
	return ":out_transfer=bt709:out_primaries=bt709:out_color_matrix=bt709:intent=perceptual"
}

func pixFmt(e *session.PlanEntry) string {
	switch {
	case e.VideoCodec != "hevc":
		return "yuv420p"
	case e.Encoder == session.EncoderHardware:
		return "p010le"
	}
	return "yuv420p10le"
}

// videoEncoder names the encoder for e. The software ones make no B-frames:
// those shift only a run that starts at zero, off every other run's timeline.
func videoEncoder(e *session.PlanEntry) []string {
	hw := e.Encoder == session.EncoderHardware
	if e.VideoCodec == "hevc" {
		enc := []string{"-c:v", "libx265", "-preset", "fast", "-bf", "0", "-x265-params", "log-level=error:hdr10=1"}
		if hw {
			enc = []string{"-c:v", "hevc_videotoolbox"}
		}
		return append(enc, "-profile:v", "main10", "-tag:v", "hvc1",
			"-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc")
	}
	if hw {
		return []string{"-c:v", "h264_videotoolbox", "-profile:v", "high"}
	}
	return []string{"-c:v", "libx264", "-preset", "veryfast", "-bf", "0", "-profile:v", "high"}
}

// SidecarArgs extracts text subtitle tracks as WebVTT in one read of input:
// the track at each stream index of outs to its file.
func SidecarArgs(input string, outs map[int]string) []string {
	a := []string{"-hide_banner", "-nostdin", "-v", "error", "-y", "-i", input}
	for _, i := range slices.Sorted(maps.Keys(outs)) {
		a = append(a, "-map", "0:"+strconv.Itoa(i), "-c:s", "webvtt", "-f", "webvtt", outs[i])
	}
	return a
}
