package httpapi_test

import (
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Every profile, kids too, keeps a default audio and subtitle language,
// blank until set and blank again when set to "".
func TestProfileLanguages(t *testing.T) {
	e := newEnv(t)
	tok := e.plain.token
	me := "/profiles/" + itoa(e.plain.account.ID)
	type langs struct{ AudioLanguage, SubtitleLanguage *string }
	str := func(p *string) string {
		if p == nil {
			return "<absent>"
		}
		return *p
	}
	check := func(what string, got langs, audio, subtitle string) {
		t.Helper()
		if str(got.AudioLanguage) != audio || str(got.SubtitleLanguage) != subtitle {
			t.Fatalf("%s: %s, %s; want %s, %s", what, str(got.AudioLanguage), str(got.SubtitleLanguage), audio, subtitle)
		}
	}
	var got langs
	e.expect(200, "GET", me, tok, nil, &got)
	check("a new profile", got, "<absent>", "<absent>")
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"audioLanguage": "fra"}, &got)
	check("audio alone", got, "fra", "<absent>")
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"subtitleLanguage": "eng", "autoplay": false}, &got)
	check("subtitle keeps audio", got, "fra", "eng")
	e.expect(200, "GET", me, tok, nil, &got)
	check("stored", got, "fra", "eng")
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"audioLanguage": ""}, &got)
	check("blank clears", got, "<absent>", "eng")
	for _, field := range []string{"audioLanguage", "subtitleLanguage"} {
		for _, bad := range []any{"e", "english language", "fr_FR", 3, "abcdefghijklmnopqrstuvwxyzabcdefghij"} {
			e.expect(400, "PUT", me+"/preferences", tok, map[string]any{field: bad}, nil)
		}
	}
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"subtitleLanguage": "pt-BR"}, &got)
	check("a tag with a region", got, "<absent>", "pt-BR")

	k := e.kid(e.plain, "Kid")
	kp := "/profiles/" + itoa(k.Id) + "/preferences"
	e.expect(200, "PUT", kp, tok, map[string]any{"audioLanguage": "jpn"}, &got)
	check("an adult sets a kid's", got, "jpn", "<absent>")
	kid := e.kidDevice(e.plain, k.Id)
	e.expect(200, "PUT", kp, kid, map[string]any{"subtitleLanguage": "eng"}, &got)
	check("a kid sets their own", got, "jpn", "eng")
	e.expect(403, "PUT", me+"/preferences", kid, map[string]any{"audioLanguage": "deu"}, nil)
}

// langTracks gives an item's file English audio by default, French audio,
// undetermined audio, and French, forced English and English text
// subtitles.
func (e *env) langTracks(itemID uid.ID) {
	e.t.Helper()
	fs, err := e.svc.MediaFiles.Repo().FilesForItem(itemID)
	must(e.t, err)
	fs[0].Container = "mp4"
	must(e.t, e.svc.MediaFiles.Repo().UpdateFile(fs[0]))
	must(e.t, e.svc.MediaFiles.Repo().ReplaceTracks(fs[0].ID, []*mediafile.Track{
		{StreamIndex: 0, Kind: mediafile.Video, Codec: "h264", Profile: "High", Level: ptr(41), Width: ptr(1920), Height: ptr(1080),
			FrameRate: ptr(24.0), BitDepth: ptr(8), PixelFormat: "yuv420p"},
		{StreamIndex: 1, Kind: mediafile.Audio, Codec: "aac", Channels: ptr(2), IsDefault: true, Language: "eng"},
		{StreamIndex: 2, Kind: mediafile.Audio, Codec: "aac", Channels: ptr(2), Language: "fra"},
		{StreamIndex: 3, Kind: mediafile.Subtitle, Codec: "subrip", SubtitleIsText: ptr(true), Language: "fra"},
		{StreamIndex: 4, Kind: mediafile.Subtitle, Codec: "subrip", SubtitleIsText: ptr(true), Language: "eng", IsForced: true},
		{StreamIndex: 5, Kind: mediafile.Subtitle, Codec: "subrip", SubtitleIsText: ptr(true), Language: "eng"},
		{StreamIndex: 6, Kind: mediafile.Audio, Codec: "aac", Channels: ptr(2), Language: "und"},
	}))
}

// startPlayback picks the tracks the request leaves out by the playing
// profile's languages.
func TestPlaybackFollowsTheProfileLanguages(t *testing.T) {
	e := newEnv(t)
	m, _ := e.playable()
	e.langTracks(m)
	k := e.kid(e.plain, "Kid")
	prefs := "/profiles/" + itoa(k.Id) + "/preferences"
	play := func(what, audio, subtitle string, forced bool) {
		t.Helper()
		var st api.PlaybackStream
		e.expect(201, "POST", "/playback/sessions", e.plain.token, map[string]any{"profileId": k.Id, "itemId": m, "snapshot": snapshot()}, &st)
		plan, err := e.svc.Sessions.Repo().Plan(st.SessionId)
		must(t, err)
		a, err := e.svc.MediaFiles.Repo().Track(*plan[0].AudioTrackID)
		must(t, err)
		if a.Language != audio {
			t.Errorf("%s: audio %s, want %s", what, a.Language, audio)
		}
		if subtitle == "" && len(st.Sidecars) != 0 ||
			subtitle != "" && (len(st.Sidecars) != 1 || *st.Sidecars[0].Language != subtitle || st.Sidecars[0].Forced != forced) {
			t.Errorf("%s: sidecars %+v, want %s forced %v", what, st.Sidecars, subtitle, forced)
		}
	}
	play("blank", "eng", "eng", true)
	e.expect(200, "PUT", prefs, e.plain.token, map[string]any{"audioLanguage": "fra", "subtitleLanguage": "eng"}, nil)
	play("French audio, English subtitles", "fra", "eng", false)
	e.expect(200, "PUT", prefs, e.plain.token, map[string]any{"audioLanguage": "", "subtitleLanguage": "fra"}, nil)
	play("English audio, French subtitles", "eng", "fra", false)
	e.expect(200, "PUT", prefs, e.plain.token, map[string]any{"audioLanguage": "fra", "subtitleLanguage": "fra"}, nil)
	play("French audio, French subtitles, none forced", "fra", "", false)
	e.expect(200, "PUT", prefs, e.plain.token, map[string]any{"audioLanguage": "deu", "subtitleLanguage": ""}, nil)
	play("no German audio", "eng", "eng", true)
}

// listTrackLanguages names every language of the library's audio and
// subtitle tracks once, sorted, leaving out untagged and undetermined ones.
func TestListTrackLanguages(t *testing.T) {
	e := newEnv(t)
	var got api.TrackLanguages
	e.expect(200, "GET", "/track-languages", e.plain.token, nil, &got)
	if len(got.Audio) != 0 || len(got.Subtitle) != 0 {
		t.Fatalf("empty library: %+v", got)
	}
	m, _ := e.playable()
	e.langTracks(m)
	e.expect(200, "GET", "/track-languages", e.plain.token, nil, &got)
	if len(got.Audio) != 2 || got.Audio[0] != "eng" || got.Audio[1] != "fra" || len(got.Subtitle) != 2 || got.Subtitle[0] != "eng" || got.Subtitle[1] != "fra" {
		t.Fatalf("%+v", got)
	}
	e.expect(401, "GET", "/track-languages", "", nil, nil)
}
