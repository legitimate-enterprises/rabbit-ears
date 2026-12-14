package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// forwarded sends body as JSON from the address a reverse proxy on the
// server's host forwarded for, or from the proxy itself when from is empty.
func (e *env) forwarded(want int, method, path, token, from string, body, out any) {
	e.t.Helper()
	b, err := json.Marshal(body)
	must(e.t, err)
	var header []string
	if from != "" {
		header = []string{"X-Forwarded-For", from}
	}
	got, _, raw := e.send(method, path, token, "application/json", b, header...)
	if got != want {
		e.t.Fatalf("%s %s = %d, want %d: %s", method, path, got, want, raw)
	}
	if out != nil {
		must(e.t, json.Unmarshal(raw, out))
	}
}

// timedTracks is a playable movie whose file has tracks and a length, so a
// device away remuxes it.
func (e *env) timedTracks() uid.ID {
	e.t.Helper()
	m, _ := e.playable()
	e.tracks(m)
	fs, err := e.svc.MediaFiles.Repo().FilesForItem(m)
	must(e.t, err)
	fs[0].DurationMs = ptr(int64(600000))
	must(e.t, e.svc.MediaFiles.Repo().UpdateFile(fs[0]))
	return m
}

func (e *env) adminSession(id uid.ID) api.Session {
	e.t.Helper()
	var s api.Session
	e.expect(200, "GET", "/sessions/"+itoa(id), e.admin.token, nil, &s)
	return s
}

// An admin reads, per session, where the device is, whether it is paused,
// what it plays and how the stream fares, without asking anything else.
func TestAdminSessionsReportTheClientAndItsStream(t *testing.T) {
	e := newEnv(t)
	m := e.timedTracks()
	k := e.kid(e.plain, "Kid")
	var st api.PlaybackStream
	e.forwarded(201, "POST", "/playback/sessions", e.plain.token, "203.0.113.7", map[string]any{"profileId": k.Id, "itemId": m, "snapshot": snapshot()}, &st)
	sid := "/playback/sessions/" + itoa(st.SessionId)

	s := e.adminSession(st.SessionId)
	if s.ClientIp == nil || *s.ClientIp != "203.0.113.7" || s.Local == nil || *s.Local {
		t.Fatalf("a device away is recorded at its address and not local: %+v", s)
	}
	if s.AccountId != k.Id || s.DeviceAccountId != e.plain.account.ID || s.DeviceName != "Laptop" || s.Platform != api.PlatformWeb {
		t.Fatalf("the profile playing and the adult signed in are both named: %+v", s)
	}
	if s.Playing.Kind != api.SessionPlayingKindMovie || s.Playing.Title != "Film" || s.Playing.StationId != nil || s.Playing.ShowId != nil {
		t.Fatalf("%+v", s.Playing)
	}
	if s.Paused || s.PauseChangedAt != nil || s.MeasuredBitrate != nil || s.MeasuredBitrateBps != nil || s.TelemetryAt != nil {
		t.Fatalf("nothing reported yet: %+v", s)
	}
	if s.VideoCodec == nil || *s.VideoCodec != "h264" || s.AudioCodec == nil || *s.AudioCodec != "aac" || s.VideoHeight == nil || *s.VideoHeight != 1080 ||
		s.VideoWidth == nil || *s.VideoWidth != 1920 {
		t.Fatalf("a remux delivers the file's own streams: %+v", s)
	}

	e.forwarded(204, "PUT", sid+"/position", e.plain.token, "198.51.100.9", map[string]any{"positionMs": 5000, "paused": true}, nil)
	s = e.adminSession(st.SessionId)
	if *s.ClientIp != "198.51.100.9" || !s.Paused || s.PauseChangedAt == nil || s.PositionMs != 5000 {
		t.Fatalf("a report from a new address while paused: %+v", s)
	}
	pausedAt := *s.PauseChangedAt
	e.forwarded(204, "PUT", sid+"/position", e.plain.token, "198.51.100.9", map[string]any{"positionMs": 5000, "paused": true}, nil)
	if s = e.adminSession(st.SessionId); !s.PauseChangedAt.Equal(pausedAt) {
		t.Fatalf("still paused is no change: %v, was %v", s.PauseChangedAt, pausedAt)
	}
	e.forwarded(204, "PUT", sid+"/position", e.plain.token, "198.51.100.9", map[string]any{"positionMs": 6000}, nil)
	if s = e.adminSession(st.SessionId); s.Paused || s.PauseChangedAt.Before(pausedAt) {
		t.Fatalf("a report without paused plays: %+v", s)
	}

	e.forwarded(200, "PUT", sid+"/throughput", e.plain.token, "198.51.100.9", map[string]any{"measuredBitrate": 5000000, "bufferMs": 12000,
		"stallCount": 2, "rungHeight": 720, "rungBitrate": 3000000}, nil)
	s = e.adminSession(st.SessionId)
	if s.MeasuredBitrate == nil || *s.MeasuredBitrate != 5000000 || *s.BufferMs != 12000 || *s.StallCount != 2 || *s.RungHeight != 720 ||
		*s.RungBitrate != 3000000 || s.TelemetryAt == nil {
		t.Fatalf("the latest telemetry: %+v", s)
	}
	// The deprecated names say the same.
	for _, p := range [][2]*int64{{s.MeasuredBitrate, s.MeasuredBitrateBps}, {s.RungBitrate, s.RungBitrateBps}} {
		if p[1] == nil || *p[1] != *p[0] {
			t.Fatalf("a deprecated bitrate %v, want %d", p[1], *p[0])
		}
	}

	network := map[string]any{"discoveredLocally": true, "metered": false, "lowData": false, "vpn": false, "auto": true}
	e.forwarded(200, "PUT", sid+"/network", e.plain.token, "", network, nil)
	if s = e.adminSession(st.SessionId); *s.ClientIp != "127.0.0.1" || !*s.Local {
		t.Fatalf("a device back home, found locally: %+v", s)
	}

	e.expect(204, "DELETE", sid, e.plain.token, nil, nil)
	var page api.SessionPage
	e.expect(200, "GET", "/sessions", e.admin.token, nil, &page)
	if len(page.Items) != 1 || page.Items[0].ClientIp == nil || page.Items[0].MeasuredBitrate != nil || page.Items[0].MeasuredBitrateBps != nil {
		t.Fatalf("an ended session keeps its address and drops its telemetry: %+v", page)
	}
}

// What admins read of a device's network is theirs: the profile's own view
// of its sessions, its events and its replica never carry the address.
func TestClientAddressesReachOnlyAdmins(t *testing.T) {
	e := synced(t)
	e.quiet()
	m, _ := e.playable()
	tv, _ := e.secondDevice(e.plain, "TV", "roku")
	at := e.cursor(tv)
	var st api.PlaybackStream
	e.forwarded(201, "POST", "/playback/sessions", e.plain.token, "203.0.113.7", map[string]any{"profileId": e.plain.account.ID, "itemId": m, "snapshot": snapshot()}, &st)
	e.forwarded(204, "PUT", "/playback/sessions/"+itoa(st.SessionId)+"/position", e.plain.token, "203.0.113.7", map[string]any{"positionMs": 1000}, nil)
	ip := []byte("203.0.113.7")
	for _, path := range []string{"/playback/sessions", "/playback/sessions/" + itoa(st.SessionId), "/events?after=" + at, "/sync/changes?schema=1"} {
		res := e.syncGet(path, tv)
		raw, err := io.ReadAll(res.Body)
		must(t, err)
		_ = res.Body.Close()
		if res.StatusCode != 200 || bytes.Contains(raw, ip) || bytes.Contains(raw, []byte("clientIp")) {
			t.Fatalf("%s = %d carries the address: %s", path, res.StatusCode, raw)
		}
	}
	if body, _, _ := e.snapshot(tv); bytes.Contains(body, ip) {
		t.Fatal("the replica carries the address")
	}
	e.expect(403, "GET", "/sessions/"+itoa(st.SessionId), e.plain.token, nil, nil)
	e.expect(403, "GET", "/sessions", tv, nil, nil)
}

// An episode is named with its show and number, a song with its album and
// artist.
func TestAdminSessionsNameWhatPlays(t *testing.T) {
	e := newEnv(t)
	show, ep := e.show(e.library("tv"), "Harbor", "TV-PG")
	e.file(ep, 600000)
	p := e.adminSession(e.startOn(e.plain.token, e.plain.account.ID, ep).SessionId).Playing
	if p.Kind != api.SessionPlayingKindEpisode || p.ShowId == nil || *p.ShowId != show || *p.ShowTitle != "Harbor" || *p.SeasonNumber != 1 ||
		*p.EpisodeNumber != 1 || p.AlbumId != nil {
		t.Fatalf("%+v", p)
	}
	m := e.music()
	st := e.start(m.songs[0].Id, songSnapshot(true, false))
	s := e.adminSession(st.SessionId)
	if p := s.Playing; p.Kind != api.SessionPlayingKindSong || p.Title != m.songs[0].Title || *p.AlbumId != m.album.Id || *p.ArtistId != m.band.Id ||
		*p.ArtistName != m.band.Name || p.ShowId != nil {
		t.Fatalf("%+v", p)
	}
	if s.VideoCodec != nil || s.AudioCodec == nil || *s.AudioCodec != "flac" || s.DurationMs == nil {
		t.Fatalf("a song at home is its own FLAC: %+v", s)
	}
}

// An admin's stop ends a session, its stream and its encoder and tells its
// device why, and the record stays for history.
func TestStoppingASessionKeepsItsHistory(t *testing.T) {
	e := newEnv(t)
	e.quiet()
	m, _ := e.playable()
	at := e.cursor(e.plain.token)
	st := e.startOn(e.plain.token, e.plain.account.ID, m)
	e.expect(204, "DELETE", "/sessions/"+itoa(st.SessionId), e.admin.token, nil, nil)
	e.signedOutOf(st)
	s := e.adminSession(st.SessionId)
	if s.EndedAt == nil || s.EndReason == nil || *s.EndReason != api.SessionEndReasonAdmin || s.EndMessage != nil {
		t.Fatalf("%+v", s)
	}
	e.expect(204, "DELETE", "/sessions/"+itoa(st.SessionId), e.admin.token, nil, nil)
	e.expect(409, "POST", "/sessions/"+itoa(st.SessionId)+"/end", e.admin.token, map[string]any{}, nil)
	e.expect(404, "DELETE", "/sessions/"+itoa(uid.N(999)), e.admin.token, nil, nil)
	e.expect(404, "POST", "/sessions/"+itoa(uid.N(999))+"/end", e.admin.token, map[string]any{}, nil)

	again := e.startOn(e.plain.token, e.plain.account.ID, m)
	e.expect(400, "POST", "/sessions/"+itoa(again.SessionId)+"/end", e.admin.token, map[string]any{"message": strings.Repeat("x", 201)}, nil)
	e.expect(403, "POST", "/sessions/"+itoa(again.SessionId)+"/end", e.plain.token, map[string]any{"message": "Bedtime"}, nil)
	e.expect(200, "POST", "/sessions/"+itoa(again.SessionId)+"/end", e.admin.token, map[string]any{"message": "Bedtime"}, &s)
	if s.EndedAt == nil || *s.EndReason != api.SessionEndReasonAdmin || *s.EndMessage != "Bedtime" {
		t.Fatalf("%+v", s)
	}
	e.signedOutOf(again)
	var mine api.PlaybackSession
	e.expect(200, "GET", "/playback/sessions/"+itoa(again.SessionId), e.plain.token, nil, &mine)
	if mine.EndReason == nil || *mine.EndReason != api.SessionEndReasonAdmin || *mine.EndMessage != "Bedtime" {
		t.Fatalf("the viewer reads why: %+v", mine)
	}
	ended := 0
	for _, ev := range e.heard(e.plain.token, &at) {
		if is(ev, api.EventKindPlayback, "ended") {
			ended++
		}
	}
	if ended != 2 {
		t.Fatalf("the device hears each stop once: %d", ended)
	}
	e.expect(404, "PUT", "/playback/sessions/"+itoa(again.SessionId)+"/position", e.plain.token, map[string]any{"positionMs": 1}, nil)
}

// A song's device, which hears nothing of its own sessions otherwise,
// hears an admin stop it.
func TestStoppingASongTellsItsDevice(t *testing.T) {
	e := newEnv(t)
	e.quiet()
	m := e.music()
	at := e.cursor(e.plain.token)
	st := e.start(m.songs[0].Id, songSnapshot(true, false))
	if evs := e.heard(e.plain.token, &at); len(evs) != 0 {
		t.Fatalf("a song's start is not told: %+v", evs)
	}
	e.expect(204, "DELETE", "/sessions/"+itoa(st.SessionId), e.admin.token, nil, nil)
	if evs := e.heard(e.plain.token, &at); len(evs) != 1 || !is(evs[0], api.EventKindPlayback, "ended") || *evs[0].SessionId != st.SessionId {
		t.Fatalf("%+v", evs)
	}
}

// Deleting a device removes it from the admin's lists and keeps what it
// played.
func TestDeletingADeviceKeepsItsSessions(t *testing.T) {
	e := newEnv(t)
	m, _ := e.playable()
	tv, id := e.secondDevice(e.plain, "Den TV", "roku")
	st := e.startOn(tv, e.plain.account.ID, m)
	e.expect(204, "DELETE", "/devices/"+itoa(id), e.admin.token, nil, nil)
	e.signedOutOf(st)
	e.expect(404, "GET", "/devices/"+itoa(id), e.admin.token, nil, nil)
	e.expect(404, "PUT", "/devices/"+itoa(id), e.admin.token, map[string]any{"name": "Back", "revoked": false}, nil)
	e.expect(404, "DELETE", "/devices/"+itoa(id), e.admin.token, nil, nil)
	e.expect(401, "GET", "/me", tv, nil, nil)
	var page api.DevicePage
	e.expect(200, "GET", "/devices?accountId="+itoa(e.plain.account.ID), e.admin.token, nil, &page)
	if len(page.Items) != 1 || page.Items[0].Id != e.plain.deviceID {
		t.Fatalf("%+v", page)
	}
	if s := e.adminSession(st.SessionId); s.EndedAt == nil || s.DeviceName != "Den TV" || s.Platform != api.PlatformRoku || s.DeviceAccountId != e.plain.account.ID {
		t.Fatalf("the session keeps its device's name: %+v", s)
	}
	var sessions api.SessionPage
	e.expect(200, "GET", "/sessions", e.admin.token, nil, &sessions)
	if len(sessions.Items) != 1 {
		t.Fatalf("%+v", sessions)
	}
}

// sessionEvents polls the admin stream once from *cursor as token, moves it
// on and returns each event as its change.
func (e *env) sessionEvents(token string, cursor *string) []string {
	e.t.Helper()
	var p api.SessionEventPage
	e.expect(200, "GET", "/session-events?after="+*cursor, token, nil, &p)
	if p.Resync {
		e.t.Fatalf("resync from %q", *cursor)
	}
	*cursor = p.Cursor
	var out []string
	for _, ev := range p.Events {
		out = append(out, string(ev.Change)+" "+itoa(ev.SessionId))
	}
	return out
}

// An admin or an integration follows every session's start, pause, stall
// and end, a song's too; no profile hears of them.
func TestSessionEventsFollowEverySession(t *testing.T) {
	e := newEnv(t)
	e.quiet()
	key := e.key("admin", nil).Secret
	var first api.SessionEventPage
	e.expect(200, "GET", "/session-events", key, nil, &first)
	at, profile := first.Cursor, e.cursor(e.plain.token)
	e.expect(403, "GET", "/session-events", e.plain.token, nil, nil)
	e.expect(400, "GET", "/events?after="+profile+"&kinds=session", e.plain.token, nil, nil)

	m, _ := e.playable()
	st := e.startOn(e.plain.token, e.plain.account.ID, m)
	sid, id := "/playback/sessions/"+itoa(st.SessionId), itoa(st.SessionId)
	e.expect(204, "PUT", sid+"/position", e.plain.token, map[string]any{"positionMs": 1000, "paused": true}, nil)
	e.expect(204, "PUT", sid+"/position", e.plain.token, map[string]any{"positionMs": 1000, "paused": true}, nil)
	e.expect(204, "PUT", sid+"/position", e.plain.token, map[string]any{"positionMs": 2000}, nil)
	e.expect(200, "POST", sid+"/events", e.plain.token, map[string]any{"kind": "stall", "positionMs": 2000}, nil)
	e.expect(204, "DELETE", sid, e.plain.token, nil, nil)
	want := []string{"started " + id, "paused " + id, "resumed " + id, "stalled " + id, "ended " + id}
	if got := e.sessionEvents(key, &at); !slices.Equal(got, want) {
		t.Fatalf("%v\nwant %v", got, want)
	}

	song := e.start(e.music().songs[0].Id, songSnapshot(true, false))
	e.expect(204, "DELETE", "/sessions/"+itoa(song.SessionId), e.admin.token, nil, nil)
	want = []string{"started " + itoa(song.SessionId), "ended " + itoa(song.SessionId)}
	if got := e.sessionEvents(e.admin.token, &at); !slices.Equal(got, want) {
		t.Fatalf("%v\nwant %v", got, want)
	}

	// A device signed out ends what it played.
	again := e.startOn(e.plain.token, e.plain.account.ID, m)
	e.expect(204, "DELETE", "/devices/"+itoa(e.plain.deviceID), e.admin.token, nil, nil)
	want = []string{"started " + itoa(again.SessionId), "ended " + itoa(again.SessionId)}
	if got := e.sessionEvents(key, &at); !slices.Equal(got, want) {
		t.Fatalf("%v\nwant %v", got, want)
	}
	for _, ev := range e.heard(e.admin.token, &profile) {
		if ev.Kind != api.EventKindPlayback {
			t.Fatalf("a profile hears a session event: %+v", ev)
		}
	}
}

// A session names the hardware and app version its device reports, absent
// until the device reports them.
func TestAdminSessionsNameTheDevicesModelAndAppVersion(t *testing.T) {
	e := newEnv(t)
	m, _ := e.playable()
	st := e.startOn(e.plain.token, e.plain.account.ID, m)
	if s := e.adminSession(st.SessionId); s.DeviceModel != nil || s.AppVersion != nil {
		t.Fatalf("a device that reported neither: %+v", s)
	}
	must(t, e.svc.Devices.Repo().Touch(e.plain.deviceID, time.Now().UTC(), "iPhone17,1", "0.37.0"))
	if s := e.adminSession(st.SessionId); s.DeviceModel == nil || *s.DeviceModel != "iPhone17,1" || s.AppVersion == nil || *s.AppVersion != "0.37.0" {
		t.Fatalf("%+v", s)
	}
}
