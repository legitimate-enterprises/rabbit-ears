package playback_test

import (
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playback"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func in(t *mediafile.Track, lang string) *mediafile.Track { t.Language = lang; return t }

func mp4(ts ...*mediafile.Track) playback.Media {
	return playback.Media{Container: "mp4", Bitrate: 8e6, Tracks: ts}
}

// The profile's languages pick the tracks a selection leaves to the server:
// audio in the audio language, else the default; a full subtitle in the
// subtitle language under audio in another, a forced one in it under audio
// in it, else none. Blank languages and explicit ids keep their old picks.
func TestProfileLanguagesPickTracks(t *testing.T) {
	media := func() playback.Media {
		return mp4(h264(), in(audio(2, "aac", 2, true), "eng"), in(audio(3, "aac", 2, false), "fra"), in(audio(4, "aac", 2, false), "jpn"),
			in(sub(5, "subrip", true, true), "eng"), in(sub(6, "subrip", true, false), "fra"), in(sub(7, "subrip", true, true), "fra"),
			in(sub(8, "subrip", true, false), "spa"))
	}
	for _, c := range []struct {
		name          string
		sel           playback.Selection
		audio, subtle int // 0 is none
	}{
		{"blank keeps the default audio and the forced subtitle in its language", playback.Selection{}, 2, 5},
		{"audio language present", playback.Selection{AudioLanguage: "fra"}, 3, 7},
		{"audio language matches case-insensitively", playback.Selection{AudioLanguage: "JPN"}, 4, 5},
		{"audio language absent falls back to the default", playback.Selection{AudioLanguage: "deu"}, 2, 5},
		{"audio in another language turns on a full subtitle", playback.Selection{SubtitleLanguage: "fra"}, 2, 6},
		{"audio in the subtitle language turns on its forced subtitle", playback.Selection{AudioLanguage: "fra", SubtitleLanguage: "fra"}, 3, 7},
		{"audio in the subtitle language without a forced one is off", playback.Selection{AudioLanguage: "jpn", SubtitleLanguage: "jpn"}, 4, 0},
		{"no full subtitle in the language is off", playback.Selection{SubtitleLanguage: "deu"}, 2, 0},
		{"no full one while a forced one exists is off", playback.Selection{AudioLanguage: "jpn", SubtitleLanguage: "eng"}, 4, 0},
		{"an explicit audio track wins", playback.Selection{AudioTrackID: id(4), AudioLanguage: "fra", SubtitleLanguage: "spa"}, 4, 8},
		{"an explicit subtitle wins", playback.Selection{SubtitleTrackID: id(5), SubtitleLanguage: "spa"}, 2, 5},
	} {
		t.Run(c.name, func(t *testing.T) {
			p := playback.Decide(media(), web(), c.sel)
			if p[0].AudioTrackID == nil || *p[0].AudioTrackID != uid.N(c.audio) {
				t.Errorf("audio %v, want %d", p[0].AudioTrackID, c.audio)
			}
			if c.subtle == 0 && p[0].SubtitleTrackID != nil || c.subtle != 0 && (p[0].SubtitleTrackID == nil || *p[0].SubtitleTrackID != uid.N(c.subtle)) {
				t.Errorf("subtitle %v, want %d", p[0].SubtitleTrackID, c.subtle)
			}
		})
	}
}

// Audio whose language the file does not say counts as in the subtitle
// language: only a forced track in it turns on.
func TestUntaggedAudioTakesOnlyAForcedSubtitle(t *testing.T) {
	for _, lang := range []string{"", "und"} {
		m := mp4(h264(), in(audio(2, "aac", 2, true), lang), in(sub(5, "subrip", true, false), "fra"))
		if p := playback.Decide(m, web(), playback.Selection{SubtitleLanguage: "fra"}); p[0].SubtitleTrackID != nil {
			t.Errorf("%q: subtitle %v", lang, *p[0].SubtitleTrackID)
		}
		m.Tracks = append(m.Tracks, in(sub(6, "subrip", true, true), "fra"))
		if p := playback.Decide(m, web(), playback.Selection{SubtitleLanguage: "fra"}); p[0].SubtitleTrackID == nil || *p[0].SubtitleTrackID != uid.N(6) {
			t.Errorf("%q: subtitle %v, want the forced one", lang, p[0].SubtitleTrackID)
		}
	}
}
