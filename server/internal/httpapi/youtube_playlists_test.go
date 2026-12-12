package httpapi_test

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func (e *env) youtubePlaylist(u user, name string) (pl api.Playlist, path string) {
	e.t.Helper()
	e.expect(201, "POST", "/profiles/"+itoa(u.account.ID)+"/playlists", u.token, map[string]any{"name": name, "kind": "youtube"}, &pl)
	return pl, "/profiles/" + itoa(u.account.ID) + "/playlists/" + itoa(pl.Id)
}

func (e *env) playOrder(token, path string) (ids []uid.ID, page api.PlaylistPlayOrderPage) {
	e.t.Helper()
	e.expect(200, "GET", path+"/play-order", token, nil, &page)
	for _, it := range page.Items {
		ids = append(ids, it.ItemId)
	}
	return ids, page
}

// A YouTube playlist holds videos and channels and nothing else; a channel
// stands for its videos, oldest first, and a video for itself.
func TestYouTubePlaylistLifecycle(t *testing.T) {
	e := newEnv(t)
	tb := e.youtubeLibrary()
	films := e.library("movies")
	music := e.library("music")
	tok, me := e.plain.token, e.plain.account.ID
	pl, path := e.youtubePlaylist(e.plain, "Workshop")
	if pl.Kind != api.PlaylistKindYoutube || pl.UnwatchedCount == nil || *pl.UnwatchedCount != 0 {
		t.Fatalf("created %+v", pl)
	}

	for _, wrong := range []uid.ID{e.movie(films, "Kite"), e.song(music, "Opening")} {
		e.expect(400, "POST", path+"/entries", tok, map[string]any{"itemId": wrong}, nil)
	}
	var vid, ch api.PlaylistEntry
	e.expect(201, "POST", path+"/entries", tok, map[string]any{"itemId": tb.newer}, &vid)
	if vid.Kind != api.PlaylistEntryKindVideo || vid.Video == nil || vid.Video.Id != tb.newer || vid.Channel != nil {
		t.Fatalf("a video entry %+v", vid)
	}
	e.expect(201, "POST", path+"/entries", tok, map[string]any{"itemId": tb.channel}, &ch)
	if ch.Kind != api.PlaylistEntryKindChannel || ch.Channel == nil || ch.Channel.Id != tb.channel || ch.Video != nil || ch.ItemCount != 2 {
		t.Fatalf("a channel entry %+v", ch)
	}
	var entries api.PlaylistEntryPage
	e.expect(200, "GET", path+"/entries", tok, nil, &entries)
	if len(entries.Items) != 2 || entries.Items[0].Id != vid.Id || entries.Items[1].Id != ch.Id {
		t.Fatalf("entries in the order added: %+v", entries)
	}

	// The video, then the channel's two, oldest first: the newer video
	// plays twice because a playlist plays what it holds.
	ids, order := e.playOrder(tok, path)
	if !slices.Equal(ids, []uid.ID{tb.newer, tb.older, tb.newer}) {
		t.Fatalf("play order %v", ids)
	}
	for _, it := range order.Items {
		if it.Kind != api.PlaylistEntryKindVideo || it.Video == nil || it.Video.Id != it.ItemId {
			t.Fatalf("a row is a video: %+v", it)
		}
	}
	var got api.Playlist
	e.expect(200, "GET", path, tok, nil, &got)
	if got.ItemCount != 3 || got.UnwatchedCount == nil || *got.UnwatchedCount != 3 || got.ArtItemId == nil || *got.ArtItemId != tb.newer {
		t.Fatalf("counted %+v", got)
	}

	// Up next follows the play order, including across the channel.
	if n := e.upNext(tok, me, tb.newer, "?playlistId="+itoa(pl.Id)+"&index=0"); n.ItemId != tb.older || n.Kind != "video" {
		t.Fatalf("after the first row %+v", n)
	}
	if n := e.upNext(tok, me, tb.older, "?playlistId="+itoa(pl.Id)+"&index=1"); n.ItemId != tb.newer {
		t.Fatalf("after the second row %+v", n)
	}
	if n := e.upNext(tok, me, tb.newer, "?playlistId="+itoa(pl.Id)+"&index=2"); n.Kind != "" {
		t.Fatalf("nothing after the last %+v", n)
	}

	// Marking the playlist watched marks its videos, and the count follows.
	batch := func(watched bool) {
		e.expect(204, "PUT", "/profiles/"+itoa(me)+"/watch-state/batch", tok, map[string]any{"itemIds": []uid.ID{pl.Id}, "watched": watched}, nil)
	}
	batch(true)
	batch(true)
	e.expect(200, "GET", path, tok, nil, &got)
	if *got.UnwatchedCount != 0 {
		t.Fatalf("watched %+v", got)
	}
	batch(false)
	e.expect(200, "GET", path, tok, nil, &got)
	if *got.UnwatchedCount != 3 {
		t.Fatalf("unwatched %+v", got)
	}

	// Smart rules over videos.
	_, spath := e.youtubePlaylist(e.plain, "Chisels")
	var rules api.SmartRules
	e.expect(200, "PUT", spath+"/rules", tok, map[string]any{"match": "all", "groups": []any{map[string]any{"match": "all",
		"conditions": []any{map[string]any{"field": "title", "operator": "contains", "text": "chisel"}}}}}, &rules)
	if ids, _ := e.playOrder(tok, spath); !slices.Equal(ids, []uid.ID{tb.older}) {
		t.Fatalf("a smart playlist holds the videos its rules match: %v", ids)
	}
	e.expect(400, "PUT", spath+"/rules", tok, map[string]any{"match": "all", "groups": []any{map[string]any{"match": "all",
		"conditions": []any{map[string]any{"field": "artist", "operator": "contains", "text": "x"}}}}}, nil)

	// A cover can be a video's thumbnail.
	thumb := filepath.Join(t.TempDir(), "thumb.jpg")
	must(t, os.WriteFile(thumb, []byte("jpeg"), 0o600))
	must(t, e.svc.Items.Repo().SetLocal(&item.Metadata{ItemID: tb.newer, Status: item.Matched, Title: "Building a bench",
		ExternalID: "aaaaaaaaaaa", PosterPath: thumb}))
	must(t, e.svc.YouTube.Repo().SetSource(tb.newer, time.Date(2026, 3, 1, 23, 30, 0, 0, time.UTC), 0))
	e.expect(200, "PUT", path+"/image", tok, map[string]any{"itemId": tb.newer}, nil)
	e.expect(400, "PUT", path+"/image", tok, map[string]any{"itemId": tb.older}, nil)

	// Sharing carries it; the receiver sees the videos.
	other := e.admin.account.ID
	e.makeFriends(me, other)
	e.expect(201, "POST", path+"/shares", tok, map[string]any{"profileId": other, "access": "read"}, nil)
	if ids, _ := e.playOrder(e.admin.token, "/profiles/"+itoa(other)+"/playlists/"+itoa(pl.Id)); len(ids) != 3 {
		t.Fatalf("a shared playlist plays for the receiver: %v", ids)
	}
}

// A kid sees the videos of channels marked for kids or everyone, and a
// playlist or station with none of that is not theirs.
func TestYouTubePlaylistsAndStationsForKids(t *testing.T) {
	a := newAudienceEnv(t)
	e, tb := a.env, a.tb
	me := e.plain.account.ID
	kidProfile := e.kid(e.plain, "Pup") // PG, a second kid, shares the audience rules
	kt := e.kidDevice(e.plain, kidProfile.Id)
	tok := e.plain.token

	pl, path := e.youtubePlaylist(e.plain, "Workshop")
	e.expect(201, "POST", path+"/entries", tok, map[string]any{"itemId": tb.channel}, nil)
	e.expect(201, "POST", path+"/entries", tok, map[string]any{"itemId": tb.playlist}, nil)
	for _, id := range []uid.ID{tb.newer, tb.older} {
		e.file(id, 60000)
	}
	e.makeFriends(me, kidProfile.Id)

	// Unmarked, a channel is for adults: the kid has nothing.
	e.expect(201, "POST", path+"/shares", tok, map[string]any{"profileId": kidProfile.Id, "access": "read"}, nil)
	kpath := "/profiles/" + itoa(kidProfile.Id) + "/playlists/" + itoa(pl.Id)
	e.expect(404, "GET", kpath, kt, nil, nil)

	a.mark(tb.channel, "kids")
	var seen api.Playlist
	e.expect(200, "GET", kpath, kt, nil, &seen)
	if seen.ItemCount != 2 {
		t.Fatalf("the kid counts only the visible channel's videos: %+v", seen)
	}
	if ids, _ := e.playOrder(kt, kpath); !slices.Equal(ids, []uid.ID{tb.older, tb.newer}) {
		t.Fatalf("the kid's play order %v", ids)
	}
	var entries api.PlaylistEntryPage
	e.expect(200, "GET", kpath+"/entries", kt, nil, &entries)
	if len(entries.Items) != 1 || entries.Items[0].Channel == nil || entries.Items[0].Channel.Id != tb.channel {
		t.Fatalf("the kid's entries leave out the adult channel: %+v", entries)
	}

	// A station over it: the kid lists it only while every row is visible.
	var st api.Station
	e.expect(201, "POST", "/stations", tok, map[string]any{"name": "Shop", "playlistId": pl.Id, "visibility": "household"}, &st)
	if st.Kind != api.PlaylistKindYoutube || st.Timing != api.Continuous {
		t.Fatalf("a YouTube station %+v", st)
	}
	if len(st.OnAir.UpNext) == 0 || st.OnAir.UpNext[0].Video == nil || st.OnAir.UpNext[0].Kind != api.PlaylistEntryKindVideo {
		t.Fatalf("a YouTube station schedules videos: %+v", st.OnAir)
	}
	var page api.StationPage
	e.expect(200, "GET", "/stations", kt, nil, &page)
	if len(page.Items) != 0 {
		t.Fatalf("the kid sees a station only when every row is theirs: %+v", page)
	}
	a.mark(tb.playlist, "everyone")
	e.expect(200, "GET", "/stations", kt, nil, &page)
	if !slices.Equal(stationIDs(page), []uid.ID{st.Id}) {
		t.Fatalf("every row visible now: %+v", page)
	}
	e.expect(200, "GET", "/stations/"+itoa(st.Id), kt, nil, nil)
	a.mark(tb.playlist, "adults")
	e.expect(404, "GET", "/stations/"+itoa(st.Id), kt, nil, nil)

	// A station of its own takes the kind too.
	var own api.Station
	e.expect(201, "POST", "/stations", tok, map[string]any{"name": "Own", "kind": "youtube"}, &own)
	if own.Kind != api.PlaylistKindYoutube {
		t.Fatalf("an own station %+v", own)
	}
}

// A YouTube playlist keeps progress as a movies or tv one does: finishing a
// row moves it on, and Home shows its video, with the playlist, in
// continue watching while it resumes and in next up once it is next.
func TestYouTubePlaylistKeepsProgress(t *testing.T) {
	e := newEnv(t)
	tb := e.youtubeLibrary()
	tok, me := e.plain.token, e.plain.account.ID
	pl, _ := e.youtubePlaylist(e.plain, "Workshop")
	base := "/profiles/" + itoa(me) + "/playlists/" + itoa(pl.Id)
	e.expect(201, "POST", base+"/entries", tok, map[string]any{"itemId": tb.channel}, nil)

	sid := e.playIn(tb.older, rowOf(pl.Id, 0))
	e.report(sid, 60_000)
	cw := homeRow(e.home(tok, me), api.HomeRowKindContinueWatching)
	if len(cw.Entries) != 1 || cw.Entries[0].Video == nil || cw.Entries[0].Video.Id != tb.older ||
		cw.Entries[0].Playlist == nil || cw.Entries[0].Playlist.Id != pl.Id || cw.Entries[0].PlaylistProgress == nil ||
		cw.Entries[0].PlaylistProgress.Status != api.Resuming {
		t.Fatalf("continue watching: %+v", cw)
	}
	e.report(sid, 612_000*9/10)
	p, code := e.playlistProgress(pl.Id)
	stands(t, "finished", p, code, api.Next, 1, &tb.newer)
	nu := homeRow(e.home(tok, me), api.HomeRowKindNextUp)
	if len(nu.Entries) != 1 || nu.Entries[0].Video == nil || nu.Entries[0].Video.Id != tb.newer || nu.Entries[0].Item != nil ||
		nu.Entries[0].Playlist == nil || nu.Entries[0].PlaylistProgress.Index != 1 {
		t.Fatalf("next up: %+v", nu)
	}
	if got := e.upNext(tok, me, tb.older, "?playlistId="+itoa(pl.Id)+"&index=0"); got.ItemId != tb.newer || got.Video == nil {
		t.Fatalf("up next %+v", got)
	}
	e.report(e.playIn(tb.newer, rowOf(pl.Id, 1)), 612_000*9/10)
	p, code = e.playlistProgress(pl.Id)
	stands(t, "complete", p, code, api.Complete, 2, nil)
}
