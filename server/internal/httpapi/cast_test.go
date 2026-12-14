package httpapi_test

import (
	"errors"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/httpapi"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// subtitled is a movie of plain's whose mp4 plays directly at home and
// holds langTracks' text subtitles, a forced English one picked by default.
func (e *env) subtitled() uid.ID {
	e.t.Helper()
	m, _ := e.playable()
	e.langTracks(m)
	fs, err := e.svc.MediaFiles.Repo().FilesForItem(m)
	must(e.t, err)
	fs[0].DurationMs = ptr(int64(600000))
	must(e.t, e.svc.MediaFiles.Repo().UpdateFile(fs[0]))
	return m
}

func airplay(snap map[string]any) map[string]any {
	snap["display"].(map[string]any)["target"] = "airplay"
	return snap
}

// hlsOnly is snapshot() without direct play: no container plays as a file.
func hlsOnly() map[string]any {
	s := snapshot()
	s["decoder"].(map[string]any)["containers"] = []string{}
	return s
}

func TestChromecastBurnsBitmapSubtitles(t *testing.T) {
	e := newEnv(t)
	m, _ := e.playable()
	fs, err := e.svc.MediaFiles.Repo().FilesForItem(m)
	must(t, err)
	fs[0].Container, fs[0].DurationMs = "mp4", ptr(int64(600000))
	must(t, e.svc.MediaFiles.Repo().UpdateFile(fs[0]))
	must(t, e.svc.MediaFiles.Repo().ReplaceTracks(fs[0].ID, []*mediafile.Track{
		{StreamIndex: 0, Kind: mediafile.Video, Codec: "h264", Profile: "High", Level: ptr(41), Width: ptr(1920), Height: ptr(1080),
			FrameRate: ptr(24.0), BitDepth: ptr(8), PixelFormat: "yuv420p"},
		{StreamIndex: 1, Kind: mediafile.Audio, Codec: "aac", Channels: ptr(2), IsDefault: true, Language: "eng"},
		{StreamIndex: 2, Kind: mediafile.Subtitle, Codec: "hdmv_pgs_subtitle", SubtitleIsText: ptr(false), Language: "eng", IsForced: true},
	}))
	snap := snapshot()
	snap["decoder"].(map[string]any)["subtitleFormats"] = []string{"webvtt", "pgs"}
	var st api.PlaybackStream
	e.expect(201, "POST", "/playback/sessions", e.plain.token, map[string]any{"profileId": e.plain.account.ID, "itemId": m, "snapshot": snap}, &st)
	if st.Entry.Verdict != api.DirectPlay {
		t.Fatalf("a player that renders PGS takes the file: %+v", st.Entry)
	}
	e.expect(201, "POST", "/playback/sessions", e.plain.token, map[string]any{"profileId": e.plain.account.ID, "itemId": m, "snapshot": snap,
		"platform": "chromecast"}, &st)
	if st.Entry.SubtitleAction != api.PlanEntrySubtitleActionBurn || st.Entry.Verdict != api.VideoTranscode {
		t.Fatalf("a Cast receiver renders only WebVTT: %+v", st.Entry)
	}
	var sess api.PlaybackSession
	e.expect(200, "GET", "/playback/sessions/"+itoa(st.SessionId), e.plain.token, nil, &sess)
	var d api.Device
	e.expect(200, "GET", "/devices/"+itoa(e.plain.deviceID), e.admin.token, nil, &d)
	if sess.Platform != d.Platform || sess.Platform == "chromecast" {
		t.Fatalf("a cast session reports its sender's platform: %q, device %q", sess.Platform, d.Platform)
	}
}

// chromecast plays streams; no device signs in as one, so no Platform a
// client decodes ever carries it.
func TestChromecastIsNoDevicePlatform(t *testing.T) {
	e := newEnv(t)
	e.expect(400, "POST", "/device-links", "", map[string]any{"deviceName": "TV", "platform": "chromecast"}, nil)
	e.expect(400, "POST", "/auth/sign-in", "", device("email", "nobody@example.test", "password", "longenough", "platform", "chromecast"), nil)
}

func TestAirPlayListsSubtitleRenditions(t *testing.T) {
	e := newEnv(t)
	m := e.subtitled()
	start := func(snap map[string]any) api.PlaybackStream {
		t.Helper()
		var st api.PlaybackStream
		e.expect(201, "POST", "/playback/sessions", e.plain.token, map[string]any{"profileId": e.plain.account.ID, "itemId": m, "snapshot": snap}, &st)
		return st
	}
	if st := start(snapshot()); st.Entry.Verdict != api.DirectPlay || len(st.Sidecars) != 1 {
		t.Fatalf("at home the file plays directly, its subtitle a sidecar: %+v", st)
	}
	if st := start(airplay(snapshot())); st.Entry.Verdict != api.Remux {
		t.Fatalf("over AirPlay a text subtitle needs HLS: %+v", st.Entry)
	}
	if st := start(airplay(snapshot())); st.StreamKey == nil || !strings.Contains(st.StreamUrl, *st.StreamKey) {
		t.Fatalf("the stream names its key: %+v", st)
	}

	// Outside AirPlay an HLS master playlist is as it always was.
	st := start(hlsOnly())
	if _, b := e.get(st.StreamUrl); strings.Contains(string(b), "EXT-X-MEDIA") || strings.Contains(string(b), "SUBTITLES") {
		t.Fatalf("%s", b)
	}

	st = start(airplay(hlsOnly()))
	res, b := e.get(st.StreamUrl)
	master := string(b)
	if res.StatusCode != 200 || strings.Count(master, "#EXT-X-MEDIA:TYPE=SUBTITLES") != 3 || !strings.Contains(master, `SUBTITLES="subs"`) {
		t.Fatalf("%s", master)
	}
	forced := st.Sidecars[0].TrackId
	var picked string
	for _, line := range strings.Split(master, "\n") {
		if strings.Contains(line, "DEFAULT=YES") {
			picked = line
		}
	}
	if !strings.Contains(picked, forced.String()+".m3u8") || !strings.Contains(picked, "FORCED=YES") || !strings.Contains(picked, `LANGUAGE="eng"`) ||
		strings.Count(master, "DEFAULT=YES") != 1 {
		t.Fatalf("the selected track is the default rendition: %s", master)
	}
	base := strings.TrimSuffix(st.StreamUrl, "master.m3u8")
	res, b = e.get(base + "subtitles/" + forced.String() + ".m3u8")
	list := string(b)
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/vnd.apple.mpegurl" ||
		!strings.Contains(list, "#EXTINF:600.000,\n"+forced.String()+".webvtt\n") || !strings.HasSuffix(list, "#EXT-X-ENDLIST\n") {
		t.Fatalf("%d %s", res.StatusCode, list)
	}
	if res, _ := e.get(base + "subtitles/" + uid.N(999).String() + ".m3u8"); res.StatusCode != 404 {
		t.Fatalf("a track not in the file: %d", res.StatusCode)
	}

	// The route leaving AirPlay restarts the stream without renditions, at
	// the same position; the sender reloads the stream the answer names.
	sid := "/playback/sessions/" + itoa(st.SessionId)
	e.expect(204, "PUT", sid+"/position", e.plain.token, map[string]any{"positionMs": 7000}, nil)
	var up api.PlaybackUpdate
	e.expect(200, "PUT", sid+"/display", e.plain.token, snapshot()["display"], &up)
	if up.Action != api.Restart || up.Stream.StreamUrl == st.StreamUrl || up.Stream.PositionMs != 7000 || *up.Stream.StreamKey == *st.StreamKey {
		t.Fatalf("%+v", up)
	}
	if _, b := e.get(up.Stream.StreamUrl); strings.Contains(string(b), "EXT-X-MEDIA") {
		t.Fatalf("%s", b)
	}
	if res, _ := e.get(st.StreamUrl); res.StatusCode != 404 {
		t.Fatal("the old stream is gone")
	}
	e.expect(200, "PUT", sid+"/display", e.plain.token, snapshot()["display"], &up)
	if up.Action != api.Continue {
		t.Fatalf("the same display continues: %+v", up)
	}
	e.expect(200, "PUT", sid+"/display", e.plain.token, airplay(snapshot())["display"], &up)
	if up.Action != api.Restart {
		t.Fatalf("the route reaching AirPlay restarts: %+v", up)
	}
	if _, b := e.get(up.Stream.StreamUrl); !strings.Contains(string(b), "EXT-X-MEDIA") {
		t.Fatalf("%s", b)
	}

	// A direct play session moving to AirPlay with a subtitle on becomes HLS.
	st = start(snapshot())
	e.expect(200, "PUT", "/playback/sessions/"+itoa(st.SessionId)+"/display", e.plain.token, airplay(snapshot())["display"], &up)
	if up.Action != api.Restart || up.Stream.StreamKind != api.PlaybackStreamStreamKindHls {
		t.Fatalf("%+v", up)
	}
}

// An HLS quoted string holds no double quote, CR or LF (RFC 8216 4.2).
func TestAirPlayRenditionNamesAreQuotable(t *testing.T) {
	e := newEnv(t)
	m := e.subtitled()
	fs, err := e.svc.MediaFiles.Repo().FilesForItem(m)
	must(t, err)
	must(t, e.svc.MediaFiles.Repo().ReplaceTracks(fs[0].ID, []*mediafile.Track{
		{StreamIndex: 0, Kind: mediafile.Video, Codec: "h264", Profile: "High", Level: ptr(41), Width: ptr(1920), Height: ptr(1080),
			FrameRate: ptr(24.0), BitDepth: ptr(8), PixelFormat: "yuv420p"},
		{StreamIndex: 1, Kind: mediafile.Audio, Codec: "aac", Channels: ptr(2), IsDefault: true, Language: "eng"},
		{StreamIndex: 2, Kind: mediafile.Subtitle, Codec: "subrip", SubtitleIsText: ptr(true), Language: "e\"n\ng", Title: "The \"Director\"\r\nCut \\ HD"},
	}))
	var st api.PlaybackStream
	e.expect(201, "POST", "/playback/sessions", e.plain.token, map[string]any{"profileId": e.plain.account.ID, "itemId": m, "snapshot": airplay(hlsOnly())}, &st)
	_, b := e.get(st.StreamUrl)
	master := string(b)
	var media []string
	for _, line := range strings.Split(master, "\n") {
		if line != "" && !strings.HasPrefix(line, "#") && !strings.HasSuffix(line, ".m3u8") {
			t.Fatalf("a stray line %q: %s", line, master)
		}
		if strings.HasPrefix(line, "#EXT-X-MEDIA:") {
			media = append(media, line)
		}
	}
	// A backslash is no escape in HLS: it stays as it is.
	if len(media) != 1 || strings.Count(media[0], `"`)%2 != 0 ||
		!strings.Contains(media[0], `NAME="The 'Director'  Cut \ HD"`) || !strings.Contains(media[0], `LANGUAGE="e'n g"`) {
		t.Fatalf("%s", master)
	}
}

// hlsQuote quotes every attribute it writes: NAME, LANGUAGE and CODECS.
func TestHLSQuote(t *testing.T) {
	for in, want := range map[string]string{
		"avc1.640028,mp4a.40.2": `"avc1.640028,mp4a.40.2"`,
		`The "Cut"`:             `"The 'Cut'"`,
		"a\r\nb":                `"a  b"`,
		`C:\subs`:               `"C:\subs"`,
		"Café\t2":               "\"Café\t2\"",
	} {
		if got := httpapi.HLSQuote(in); got != want {
			t.Errorf("%q: %s, want %s", in, got, want)
		}
	}
}

func TestAirPlayRenditionIsTimedToTheStream(t *testing.T) {
	e := newEnv(t)
	m := e.probed("hdr10-main10.mkv", "")
	srt := e.trackID(m, "subrip")
	var st api.PlaybackStream
	e.expect(201, "POST", "/playback/sessions", e.plain.token, map[string]any{"profileId": e.plain.account.ID, "itemId": m,
		"snapshot": airplay(sdrWeb()), "subtitleTrackId": srt}, &st)
	res, b := e.get(strings.TrimSuffix(st.StreamUrl, "master.m3u8") + "subtitles/" + srt.String() + ".webvtt")
	// fMP4 segments sit a second after the source's timeline.
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "text/vtt" ||
		!strings.HasPrefix(string(b), "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:90000,LOCAL:00:00:00.000\n") {
		t.Fatalf("%d %q", res.StatusCode, b)
	}
	if _, side := e.get(st.Sidecars[0].Url); strings.Contains(string(side), "X-TIMESTAMP-MAP") {
		t.Fatal("the sidecar is unchanged")
	}
}

func TestStreamCORS(t *testing.T) {
	e := newEnv(t)
	m, _ := e.playable()
	st := e.start(m, snapshot())
	root := strings.TrimSuffix(e.url, "/api/v2")
	send := func(method, path string, hdr map[string]string) *http.Response {
		t.Helper()
		req, err := http.NewRequest(method, root+path, nil)
		must(t, err)
		req.Header.Set("Origin", "https://receiver.example")
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		res, err := http.DefaultClient.Do(req)
		must(t, err)
		_ = res.Body.Close()
		return res
	}
	res := send("GET", st.StreamUrl, map[string]string{"Range": "bytes=0-0"})
	if res.Header.Get("Access-Control-Allow-Origin") != "*" || !strings.Contains(res.Header.Get("Access-Control-Expose-Headers"), "Content-Range") {
		t.Fatalf("%d %v", res.StatusCode, res.Header)
	}
	if res.Header.Get("Access-Control-Allow-Credentials") != "" {
		t.Fatal("no credentials")
	}
	// Every route, normal and preflighted, sends CORS headers exactly when
	// it is under a stream key's subtree. No token goes with them: the path
	// alone decides, and an authorized walk would sign the device out.
	open := []string{"/api/v2/streams/", "/api/v2/channels/", "/api/v2/playback/streams/"}
	opened := map[string]int{}
	wildcard := regexp.MustCompile(`\{[^}]*\}`)
	routes := httpapi.Routes()
	if len(routes) < 100 {
		t.Fatalf("%d routes", len(routes))
	}
	for _, r := range routes {
		method, pattern, _ := strings.Cut(r, " ")
		path := wildcard.ReplaceAllString(pattern, "k")
		want := slices.IndexFunc(open, func(p string) bool { return strings.HasPrefix(path, p) })
		if want >= 0 {
			opened[open[want]]++
		}
		for _, res := range []*http.Response{
			send(method, path, nil),
			send("OPTIONS", path, map[string]string{"Access-Control-Request-Method": method, "Access-Control-Request-Headers": "range, content-type"}),
		} {
			cors := slices.ContainsFunc(slices.Collect(maps.Keys(res.Header)), func(k string) bool { return strings.HasPrefix(k, "Access-Control-") })
			if cors != (want >= 0) || want >= 0 && (res.Header.Get("Access-Control-Allow-Origin") != "*" || res.Header.Get("Access-Control-Allow-Credentials") != "") {
				t.Fatalf("%s %s (%s): %d %v", res.Request.Method, path, r, res.StatusCode, res.Header)
			}
			if want >= 0 && res.Request.Method == "OPTIONS" && (res.StatusCode != 204 ||
				!strings.Contains(strings.ToLower(res.Header.Get("Access-Control-Allow-Headers")), "range") ||
				!strings.Contains(res.Header.Get("Access-Control-Allow-Methods"), method)) {
				t.Fatalf("%s preflight: %d %v", path, res.StatusCode, res.Header)
			}
		}
	}
	if len(opened) != len(open) {
		t.Fatalf("routes under each open prefix: %v", opened)
	}
}

func TestStreamKeyReportsKeepTheSessionLive(t *testing.T) {
	e := newEnv(t)
	m, _ := e.playable()
	st := e.start(m, snapshot())
	key := "/playback/streams/" + *st.StreamKey
	e.expect(404, "PUT", "/playback/streams/nope/position", "", map[string]any{"positionMs": 1}, nil)
	e.expect(404, "DELETE", "/playback/streams/nope", "", nil, nil)

	cutoff := time.Now().UTC()
	time.Sleep(5 * time.Millisecond)
	raw := e.expect(204, "PUT", key+"/position", "", map[string]any{"positionMs": 90000, "paused": true}, nil)
	if len(raw) != 0 {
		t.Fatalf("%s", raw)
	}
	must(t, e.svc.Playback.Reap(cutoff))
	var ws api.WatchState
	e.expect(200, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/watch-state/"+itoa(m), e.plain.token, nil, &ws)
	if ws.PositionMs != 90000 {
		t.Fatalf("%+v", ws)
	}
	var sess api.Session
	e.expect(200, "GET", "/sessions/"+itoa(st.SessionId), e.admin.token, nil, &sess)
	if sess.EndedAt != nil || !sess.Paused {
		t.Fatalf("a receiver's report keeps the session from the reaper: %+v", sess)
	}

	e.expect(204, "DELETE", key+"?positionMs=95000", "", nil, nil)
	e.expect(200, "GET", "/sessions/"+itoa(st.SessionId), e.admin.token, nil, &sess)
	if sess.EndedAt == nil || sess.PositionMs != 95000 {
		t.Fatalf("%+v", sess)
	}
	e.expect(404, "PUT", key+"/position", "", map[string]any{"positionMs": 1}, nil)
	e.expect(404, "DELETE", key, "", nil, nil)
	if res, _ := e.get(st.StreamUrl); res.StatusCode != 404 {
		t.Fatal("an ended session streams nothing")
	}
}

func TestStreamKeyRetunesAStation(t *testing.T) {
	e := newEnv(t)
	at := e.stationClock()
	lantern := e.film(e.library("movies"), "Lantern", "2001-01-01", "PG")
	pl := e.nightsPlaylist(map[uid.ID]int64{lantern: 90})
	var stn api.Station
	e.expect(201, "POST", "/stations", e.plain.token, map[string]any{"name": "Nights", "playlistId": pl}, &stn)
	at(16, 10)
	var got api.StationPlayback
	e.expect(201, "POST", "/stations/"+itoa(stn.Id)+"/playback", e.plain.token, map[string]any{"snapshot": snapshot(), "platform": "chromecast"}, &got)
	key := "/playback/streams/" + *got.Stream.StreamKey

	at(17, 40)
	raw := e.expect(409, "POST", key+"/retune", "", map[string]any{}, nil)
	if errorCode(t, raw) != "off_air" {
		t.Fatalf("%s", raw)
	}
	e.expect(204, "PUT", key+"/position", "", map[string]any{"positionMs": 1}, nil)

	at(18, 5)
	var again api.StationPlayback
	raw = e.expect(201, "POST", key+"/retune", "", nil, &again)
	if again.Stream.SessionId == got.Stream.SessionId || *again.Stream.StreamKey == *got.Stream.StreamKey || again.OnAir.Now == nil ||
		again.Stream.PositionMs != 300000 {
		t.Fatalf("%+v", again)
	}
	for _, name := range []string{e.plain.account.Name, e.plain.account.Email, e.plain.account.ID.String(), "Laptop"} {
		if strings.Contains(string(raw), name) {
			t.Fatalf("the answer names %q: %s", name, raw)
		}
	}
	var sess api.Session
	e.expect(200, "GET", "/sessions/"+itoa(again.Stream.SessionId), e.admin.token, nil, &sess)
	if sess.AccountId != e.plain.account.ID || sess.DeviceId != e.plain.deviceID {
		t.Fatalf("the same profile on the same device: %+v", sess)
	}
	e.expect(404, "POST", key+"/retune", "", nil, nil)

	st := e.start(lantern, snapshot())
	e.expect(404, "POST", "/playback/streams/"+*st.StreamKey+"/retune", "", nil, nil)
}

// An encoder failure moves the session down its plan under the same key,
// so a receiver whose media now answers 404 picks up the fallback by key.
func TestStreamKeyAnswersTheFallbackStream(t *testing.T) {
	e := newEnv(t)
	m := e.subtitled()
	st := e.start(m, hlsOnly())
	key := "/playback/streams/" + *st.StreamKey
	e.expect(404, "GET", "/playback/streams/nope", "", nil, nil)

	var got api.PlaybackStream
	e.expect(200, "GET", key, "", nil, &got)
	if got.StreamUrl != st.StreamUrl || got.SessionId != st.SessionId {
		t.Fatalf("%+v", got)
	}

	v, err := e.svc.Sessions.Repo().ByStreamKey(*st.StreamKey)
	must(t, err)
	e.svc.Playback.ServerFailed(v, v.CurrentEntry, errors.New("ffmpeg exited"))
	if res, _ := e.get(st.StreamUrl); res.StatusCode != 404 {
		t.Fatal("the failed entry's URLs are gone")
	}
	raw := e.expect(200, "GET", key, "", nil, &got)
	if *got.StreamKey != *st.StreamKey || got.StreamUrl == st.StreamUrl {
		t.Fatalf("the fallback, under the same key: %+v", got)
	}
	if res, _ := e.get(got.StreamUrl); res.StatusCode != 200 {
		t.Fatalf("the fallback streams: %d", res.StatusCode)
	}
	for _, name := range []string{e.plain.account.Name, e.plain.account.Email, e.plain.account.ID.String(), "Laptop"} {
		if strings.Contains(string(raw), name) {
			t.Fatalf("the answer names %q: %s", name, raw)
		}
	}

	// A restart replaces the key; the sender loads the new one.
	var up api.PlaybackUpdate
	e.expect(200, "PUT", "/playback/sessions/"+itoa(st.SessionId)+"/display", e.plain.token, airplay(hlsOnly())["display"], &up)
	if up.Action != api.Restart {
		t.Fatalf("%+v", up)
	}
	e.expect(404, "GET", key, "", nil, nil)
	key = "/playback/streams/" + *up.Stream.StreamKey
	e.expect(200, "GET", key, "", nil, &got)
	e.expect(204, "DELETE", key, "", nil, nil)
	e.expect(404, "GET", key, "", nil, nil)
}

// A receiver shows the poster each client shows for the item playing,
// and nothing else: the key reaches no other item or image.
func TestStreamKeyServesThePlayingPoster(t *testing.T) {
	e := newEnv(t)
	data := t.TempDir()
	dbtest.DataDir(t, data)
	e.svc.Items.Images, e.svc.Items.ImageDir = &fakeImages{}, filepath.Join(data, "images")
	items, tok := e.svc.Items.Repo(), e.plain.token
	stored := func(rel string) string {
		p := filepath.Join(data, rel)
		must(t, os.MkdirAll(filepath.Dir(p), 0o750))
		must(t, os.WriteFile(p, []byte(rel), 0o600))
		return p
	}
	artwork := func(key, ifNoneMatch string) (*http.Response, string) {
		t.Helper()
		req, err := http.NewRequest("GET", e.url+"/playback/streams/"+key+"/artwork?itemId="+uid.N(1).String(), nil)
		must(t, err)
		if ifNoneMatch != "" {
			req.Header.Set("If-None-Match", ifNoneMatch)
		}
		res, err := http.DefaultClient.Do(req)
		must(t, err)
		defer func() { _ = res.Body.Close() }()
		var b strings.Builder
		_, _ = io.Copy(&b, res.Body)
		return res, b.String()
	}

	films := e.library("movies")
	movie := e.film(films, "Paper Kite", "2001-01-01", "PG")
	must(t, items.SetMetadata(&item.Metadata{ItemID: movie, Status: item.Matched, PosterPath: "/kite.jpg", BackdropPath: "/kite-wide.jpg"}))
	show, ep := e.show(e.library("tv"), "Harbor", "TV-PG")
	must(t, items.SetMetadata(&item.Metadata{ItemID: show, Status: item.Matched, ContentRating: "TV-PG", PosterPath: "/harbor.jpg"}))
	must(t, items.SetMetadata(&item.Metadata{ItemID: ep, Status: item.Matched, PosterPath: "/still.jpg"}))
	song := e.song(e.library("music"), "Opening")
	s, err := items.Get(song)
	must(t, err)
	must(t, items.SetLocal(&item.Metadata{ItemID: *s.ParentID, PosterPath: stored("thumbnails/music/beef.jpg")}))
	tb := e.youtubeLibrary()
	must(t, items.SetLocal(&item.Metadata{ItemID: tb.channel, Status: item.Matched, PosterPath: stored("cache/youtube/UCabc.jpg")}))

	var it api.Item
	var gotSong api.MusicSong
	var video api.YouTubeVideo
	e.expect(200, "GET", "/music/songs/"+itoa(song), tok, nil, &gotSong)
	e.expect(200, "GET", "/youtube/videos/"+itoa(tb.newer), tok, nil, &video)
	shows := map[uid.ID]*string{song: gotSong.PosterUrl, tb.newer: video.PosterUrl}
	for _, id := range []uid.ID{movie, ep} {
		e.expect(200, "GET", "/items/"+itoa(id), tok, nil, &it)
		shows[id] = it.PosterUrl
	}
	for _, id := range []uid.ID{movie, ep, song} {
		e.file(id, 600000)
	}
	for id, url := range shows {
		_, want := e.art(tok, url)
		st := e.start(id, snapshot())
		res, got := artwork(*st.StreamKey, "")
		if res.StatusCode != 200 || got != want || res.Header.Get("Cache-Control") != "private, no-cache" ||
			res.Header.Get("Access-Control-Allow-Origin") != "*" {
			t.Errorf("%s: %d %q, want %q, %v", want, res.StatusCode, got, want, res.Header)
		}
		if res, _ := artwork(*st.StreamKey, res.Header.Get("ETag")); res.StatusCode != 304 {
			t.Errorf("%s: revalidation %d", want, res.StatusCode)
		}
	}

	// A title without a poster shows none, not its backdrop or another's.
	bare := e.film(films, "Zinc Kite", "2001-01-01", "PG")
	must(t, items.SetMetadata(&item.Metadata{ItemID: bare, Status: item.Matched, ContentRating: "PG", BackdropPath: "/zinc-wide.jpg"}))
	e.file(bare, 600000)
	st := e.start(bare, snapshot())
	if res, b := artwork(*st.StreamKey, ""); res.StatusCode != 404 {
		t.Fatalf("%d %q", res.StatusCode, b)
	}
	e.expect(204, "DELETE", "/playback/streams/"+*st.StreamKey, "", nil, nil)
	if res, _ := artwork(*st.StreamKey, ""); res.StatusCode != 404 {
		t.Fatal("an ended session shows nothing")
	}
	if res, _ := artwork("nope", ""); res.StatusCode != 404 {
		t.Fatal("an unknown key shows nothing")
	}
}
