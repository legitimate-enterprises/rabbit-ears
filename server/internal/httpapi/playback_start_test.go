package httpapi_test

import (
	"slices"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
)

// A started session keeps the snapshot as the start narrowed it, which a
// Cast retune and every update replan from: a Cast receiver's subtitles are
// WebVTT only, an AirPlay target is AirPlay. Every start answers a stream key.
func TestStartKeepsTheNarrowedSnapshotAndAnswersAStreamKey(t *testing.T) {
	e := newEnv(t)
	m, _ := e.playable()
	start := func(body map[string]any) api.PlaybackStream {
		t.Helper()
		var st api.PlaybackStream
		e.expect(201, "POST", "/playback/sessions", e.plain.token, body, &st)
		if st.StreamKey == nil || *st.StreamKey == "" {
			t.Fatalf("no stream key: %+v", st)
		}
		return st
	}
	cast := snapshot()
	cast["decoder"].(map[string]any)["subtitleFormats"] = []string{"webvtt", "pgs"}
	st := start(map[string]any{"profileId": e.plain.account.ID, "itemId": m, "snapshot": cast, "platform": "chromecast"})
	if snap, _, ok := e.svc.Playback.Live(st.SessionId); !ok || !slices.Equal(snap.Subtitles, []string{"webvtt"}) {
		t.Fatalf("a Cast session keeps subtitles %v (%v), want only webvtt", snap.Subtitles, ok)
	}
	air := snapshot()
	air["display"].(map[string]any)["target"] = "airplay"
	st = start(map[string]any{"profileId": e.plain.account.ID, "itemId": m, "snapshot": air})
	if snap, _, ok := e.svc.Playback.Live(st.SessionId); !ok || !snap.Display.AirPlay {
		t.Fatalf("an AirPlay session keeps display %+v (%v)", snap.Display, ok)
	}
	st = start(map[string]any{"profileId": e.plain.account.ID, "itemId": m, "snapshot": snapshot()})
	if snap, _, ok := e.svc.Playback.Live(st.SessionId); !ok || snap.Display.AirPlay {
		t.Fatalf("a plain session keeps display %+v (%v)", snap.Display, ok)
	}
}
