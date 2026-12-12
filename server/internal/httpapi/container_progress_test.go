package httpapi_test

import (
	"slices"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// filmMs is the runtime of every film these tests add.
const filmMs = int64(100_000)

// films adds movies with a file of a filmMs's duration, rated G.
func (e *env) films(titles ...string) []uid.ID {
	e.t.Helper()
	lib := e.library("movies")
	var out []uid.ID
	for _, title := range titles {
		m := e.movie(lib, title)
		e.rate(m, "G")
		e.file(m, filmMs)
		out = append(out, m)
	}
	return out
}

// moviePlaylist makes a movies playlist of the plain adult holding items in
// order and answers its id.
func (e *env) moviePlaylist(name string, items ...uid.ID) uid.ID {
	e.t.Helper()
	base := "/profiles/" + itoa(e.plain.account.ID) + "/playlists"
	var pl api.Playlist
	e.expect(201, "POST", base, e.plain.token, map[string]any{"name": name, "kind": "movies"}, &pl)
	for _, m := range items {
		e.expect(201, "POST", base+"/"+itoa(pl.Id)+"/entries", e.plain.token, map[string]any{"itemId": m}, nil)
	}
	return pl.Id
}

// playIn starts item as the plain adult with the extra request fields, as
// a container's row, and answers the session's path.
func (e *env) playIn(item uid.ID, extra map[string]any) string {
	e.t.Helper()
	body := map[string]any{"profileId": e.plain.account.ID, "itemId": item, "snapshot": snapshot()}
	for k, v := range extra {
		body[k] = v
	}
	var st api.PlaybackStream
	e.expect(201, "POST", "/playback/sessions", e.plain.token, body, &st)
	return "/playback/sessions/" + itoa(st.SessionId)
}

func (e *env) report(sid string, ms int64) {
	e.t.Helper()
	e.expect(204, "PUT", sid+"/position", e.plain.token, map[string]any{"positionMs": ms}, nil)
}

// finish plays item to the end as a container's row.
func (e *env) finish(item uid.ID, extra map[string]any) {
	e.t.Helper()
	e.report(e.playIn(item, extra), filmMs*9/10)
}

func (e *env) playlistProgress(pl uid.ID) (api.PlaylistProgress, int) {
	e.t.Helper()
	var p api.PlaylistProgress
	code, _ := e.do("GET", "/profiles/"+itoa(e.plain.account.ID)+"/playlists/"+itoa(pl)+"/progress", e.plain.token, nil, &p)
	return p, code
}

func (e *env) collectionProgress(token string, profile, c uid.ID) (api.CollectionProgress, int) {
	e.t.Helper()
	var p api.CollectionProgress
	code, _ := e.do("GET", "/profiles/"+itoa(profile)+"/collections/"+itoa(c)+"/progress", token, nil, &p)
	return p, code
}

// stands checks where playlist progress stands: its status, index and item.
func stands(t *testing.T, what string, p api.PlaylistProgress, code int, status api.ContainerProgressStatus, index int, item *uid.ID) {
	t.Helper()
	if code != 200 || p.Status != status || p.Index != index || (item == nil) != (p.ItemId == nil) || item != nil && *p.ItemId != *item {
		t.Fatalf("%s: %d %+v, want %s at %d", what, code, p, status, index)
	}
}

func rowOf(pl uid.ID, index int) map[string]any {
	return map[string]any{"playlistId": pl, "index": index}
}

// Only a play to the end in a session started at a row of the playlist
// moves its progress: not a hand mark, a play elsewhere or a shuffle. A
// row of an item finished earlier in the run is skipped, the last finish
// completes the run, and the next start begins a new one.
func TestPlaylistProgressFollowsFinishesInIt(t *testing.T) {
	e := newEnv(t)
	f := e.films("Alpha", "Bravo", "Charlie", "Delta")
	a, b, c, d := f[0], f[1], f[2], f[3]
	pl := e.moviePlaylist("Marathon", a, b, c, a, d)
	if _, code := e.playlistProgress(pl); code != 404 {
		t.Fatalf("no progress before a play: %d", code)
	}

	sid := e.playIn(a, rowOf(pl, 0))
	p, code := e.playlistProgress(pl)
	stands(t, "started", p, code, api.Next, 0, &a)
	if p.Count != 5 || p.EntryId == nil {
		t.Fatalf("%+v", p)
	}
	e.report(sid, 30_000)
	p, code = e.playlistProgress(pl)
	stands(t, "part way", p, code, api.Resuming, 0, &a)
	e.report(sid, 90_000)
	p, code = e.playlistProgress(pl)
	stands(t, "finished", p, code, api.Next, 1, &b)
	run := p.StartedAt

	e.expect(200, "PUT", "/profiles/"+itoa(e.plain.account.ID)+"/watch-state/"+itoa(b), e.plain.token, map[string]any{"watched": true}, nil)
	e.finish(b, nil)
	e.finish(b, map[string]any{"playlistId": pl})
	p, code = e.playlistProgress(pl)
	stands(t, "a hand mark, a play elsewhere and a shuffle count for nothing", p, code, api.Next, 1, &b)
	if ws := e.watchState(b); !ws.Watched {
		t.Fatalf("progress never unmarks: %+v", ws)
	}

	e.finish(b, rowOf(pl, 1))
	e.finish(c, rowOf(pl, 2))
	p, code = e.playlistProgress(pl)
	stands(t, "the second Alpha, finished in the run, is skipped", p, code, api.Next, 4, &d)
	if !p.StartedAt.Equal(run) {
		t.Fatalf("the run went on: %v, was %v", p.StartedAt, run)
	}
	if got := e.upNext(e.plain.token, e.plain.account.ID, c, "?playlistId="+itoa(pl)+"&index=2"); got.ItemId != d || got.Index == nil || *got.Index != 4 {
		t.Fatalf("up next from the anchor follows the progress: %+v", got)
	}
	if ws := e.watchState(b); ws.PlayCount != 4 {
		t.Fatalf("every play to the end counts, a watched title's too: %+v", ws)
	}

	e.finish(d, rowOf(pl, 4))
	p, code = e.playlistProgress(pl)
	stands(t, "complete", p, code, api.Complete, 5, nil)
	if got := e.upNext(e.plain.token, e.plain.account.ID, d, "?playlistId="+itoa(pl)+"&index=4"); !got.ItemId.IsZero() {
		t.Fatalf("nothing after the last row: %+v", got)
	}
	time.Sleep(2 * time.Millisecond)
	e.playIn(a, rowOf(pl, 0))
	p, code = e.playlistProgress(pl)
	stands(t, "a start after completing", p, code, api.Next, 0, &a)
	if !p.StartedAt.After(run) {
		t.Fatalf("a new run: %v, was %v", p.StartedAt, run)
	}
}

// The same movie in two playlists moves each only by plays in it.
func TestProgressIsPerContainer(t *testing.T) {
	e := newEnv(t)
	f := e.films("Alpha", "Bravo", "Charlie")
	one, two := e.moviePlaylist("One", f[0], f[1]), e.moviePlaylist("Two", f[0], f[2])
	e.finish(f[0], rowOf(one, 0))
	p, code := e.playlistProgress(one)
	stands(t, "one", p, code, api.Next, 1, &f[1])
	if _, code := e.playlistProgress(two); code != 404 {
		t.Fatalf("two has none: %d", code)
	}
	e.playIn(f[0], rowOf(two, 0))
	p, code = e.playlistProgress(two)
	stands(t, "a finish in another playlist is not this one's", p, code, api.Next, 0, &f[0])
}

// Skip, Start over and Clear; a move or clear from before the stored one is
// dropped; an item outside the order and a music playlist are refused; a
// move is told to the profile alone.
func TestPlaylistProgressMoves(t *testing.T) {
	e := newEnv(t)
	e.quiet()
	f := e.films("Alpha", "Bravo", "Charlie", "Delta")
	other := f[3]
	f = f[:3]
	pl := e.moviePlaylist("Marathon", f...)
	path := "/profiles/" + itoa(e.plain.account.ID) + "/playlists/" + itoa(pl) + "/progress"
	cursor, theirs := e.cursor(e.plain.token), e.cursor(e.admin.token)
	var p api.PlaylistProgress
	e.expect(200, "PUT", path, e.plain.token, map[string]any{"index": 1, "itemId": f[1]}, &p)
	stands(t, "put", p, 200, api.Next, 1, &f[1])
	got := e.heard(e.plain.token, &cursor, "&kinds=progress")
	if len(got) != 1 || got[0].Kind != api.EventKindProgress || *got[0].PlaylistId != pl {
		t.Fatalf("told: %+v", got)
	}
	if got := e.heard(e.admin.token, &theirs, "&kinds=progress&kinds=playlist"); len(got) != 0 {
		t.Fatalf("told to another: %+v", got)
	}
	run := p.StartedAt

	e.expect(200, "PUT", path, e.plain.token, map[string]any{"index": 7, "itemId": f[2], "skip": true}, &p)
	stands(t, "skip from the item's row", p, 200, api.Complete, 3, nil)
	e.expect(200, "PUT", path, e.plain.token, map[string]any{"index": 0, "itemId": f[0], "at": "2020-01-01T00:00:00Z"}, &p)
	stands(t, "an older move answers the stored progress", p, 200, api.Complete, 3, nil)
	time.Sleep(2 * time.Millisecond)
	e.expect(200, "PUT", path, e.plain.token, map[string]any{"index": 0, "itemId": f[0], "skip": true}, &p)
	stands(t, "skip", p, 200, api.Next, 1, &f[1])
	if !p.StartedAt.After(run) {
		t.Fatal("a move from a complete run starts a new one")
	}
	run = p.StartedAt
	e.expect(200, "PUT", path, e.plain.token, map[string]any{"index": 2, "itemId": f[2]}, &p)
	if !p.StartedAt.Equal(run) {
		t.Fatal("a move goes on with the run")
	}
	time.Sleep(2 * time.Millisecond)
	e.expect(200, "PUT", path, e.plain.token, map[string]any{"index": 0, "itemId": f[0], "restart": true}, &p)
	stands(t, "start over", p, 200, api.Next, 0, &f[0])
	if !p.StartedAt.After(run) {
		t.Fatal("start over begins a run")
	}

	e.expect(400, "PUT", path, e.plain.token, map[string]any{"index": 0, "itemId": other}, nil)
	e.expect(400, "POST", "/playback/sessions", e.plain.token, map[string]any{"profileId": e.plain.account.ID, "itemId": other,
		"snapshot": snapshot(), "playlistId": pl, "index": 0}, nil)
	e.expect(400, "POST", "/playback/sessions", e.plain.token, map[string]any{"profileId": e.plain.account.ID, "itemId": other,
		"snapshot": snapshot(), "index": 0}, nil)

	e.expect(204, "DELETE", path+"?at=2020-01-01T00:00:00Z", e.plain.token, nil, nil)
	if _, code := e.playlistProgress(pl); code != 200 {
		t.Fatalf("an older clear leaves it: %d", code)
	}
	var list api.PlaylistProgressPage
	e.expect(200, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/playlist-progress", e.plain.token, nil, &list)
	if len(list.Items) != 1 || list.Items[0].PlaylistId != pl {
		t.Fatalf("listed %+v", list)
	}
	e.expect(204, "DELETE", path, e.plain.token, nil, nil)
	if _, code := e.playlistProgress(pl); code != 404 {
		t.Fatalf("cleared: %d", code)
	}
	e.expect(404, "DELETE", path, e.plain.token, nil, nil)

	base := "/profiles/" + itoa(e.plain.account.ID) + "/playlists"
	var music api.Playlist
	e.expect(201, "POST", base, e.plain.token, map[string]any{"name": "Songs", "kind": "music"}, &music)
	song := e.song(e.library("music"), "Opening")
	e.expect(201, "POST", base+"/"+itoa(music.Id)+"/entries", e.plain.token, map[string]any{"itemId": song}, nil)
	e.expect(409, "PUT", base+"/"+itoa(music.Id)+"/progress", e.plain.token, map[string]any{"index": 0, "itemId": song}, nil)
	e.expect(404, "GET", base+"/"+itoa(music.Id)+"/progress", e.plain.token, nil, nil)
}

// A collection's progress is over the movies its profile may see, moves by
// plays started with collectionId, and answers up next from its anchor.
func TestCollectionProgress(t *testing.T) {
	e := newEnv(t)
	lib := e.library("movies")
	f := []uid.ID{e.film(lib, "One", "2001-05-01", "G"), e.film(lib, "Two", "2003-05-01", "R"), e.film(lib, "Three", "2005-05-01", "G")}
	for _, m := range f {
		e.file(m, filmMs)
	}
	c := e.tmdbCollection(10, "Saga", f...)
	me, tok := e.plain.account.ID, e.plain.token
	in := map[string]any{"collectionId": c}

	e.finish(f[0], in)
	p, code := e.collectionProgress(tok, me, c)
	if code != 200 || p.Status != api.Next || p.Index != 1 || *p.ItemId != f[1] || p.Count != 3 {
		t.Fatalf("after the first: %d %+v", code, p)
	}
	got := e.upNext(tok, me, f[0], "?collectionId="+itoa(c))
	if got.ItemId != f[1] || got.CollectionId == nil || *got.CollectionId != c {
		t.Fatalf("up next from the anchor: %+v", got)
	}
	e.expect(400, "GET", "/profiles/"+itoa(me)+"/up-next/"+itoa(f[0])+"?collectionId="+itoa(c)+"&playlistId="+itoa(c), tok, nil, nil)

	k := e.kid(e.plain, "Kid")
	kid := e.kidDevice(e.plain, k.Id)
	path := "/profiles/" + itoa(k.Id) + "/collections/" + itoa(c) + "/progress"
	e.expect(400, "PUT", path, kid, map[string]any{"index": 1, "itemId": f[1]}, nil)
	var kp api.CollectionProgress
	e.expect(200, "PUT", path, kid, map[string]any{"index": 0, "itemId": f[0], "skip": true}, &kp)
	if kp.Count != 2 || kp.Index != 1 || *kp.ItemId != f[2] {
		t.Fatalf("a kid's progress skips what they may not see: %+v", kp)
	}
	if p, _ := e.collectionProgress(tok, me, c); p.Index != 1 {
		t.Fatalf("progress is per profile: %+v", p)
	}
	var list api.CollectionProgressPage
	e.expect(200, "GET", "/profiles/"+itoa(me)+"/collection-progress", tok, nil, &list)
	if len(list.Items) != 1 || list.Items[0].CollectionId != c {
		t.Fatalf("listed %+v", list)
	}
}

// Home: a title resuming as a container's current item carries the
// container in Continue watching; one at its next item is a Next up entry,
// in the place of a show's tile for the same episode, and nothing in
// progress is in Next up.
func TestHomeShowsContainerProgress(t *testing.T) {
	e := newEnv(t)
	f := e.films("Alpha", "Bravo")
	pl := e.moviePlaylist("Marathon", f...)
	me, tok := e.plain.account.ID, e.plain.token

	sid := e.playIn(f[0], rowOf(pl, 0))
	e.report(sid, 30_000)
	h := e.home(tok, me)
	cw := homeRow(h, api.HomeRowKindContinueWatching)
	if len(cw.Entries) != 1 || cw.Entries[0].Playlist == nil || cw.Entries[0].Playlist.Id != pl || cw.Entries[0].PlaylistProgress == nil ||
		cw.Entries[0].PlaylistProgress.Status != api.Resuming {
		t.Fatalf("continue watching: %+v", cw)
	}
	if ids := homeIDs(homeRow(h, api.HomeRowKindNextUp)); len(ids) != 0 {
		t.Fatalf("nothing in progress is in next up: %v", ids)
	}

	e.report(sid, 90_000)
	h = e.home(tok, me)
	nu := homeRow(h, api.HomeRowKindNextUp)
	if len(nu.Entries) != 1 || nu.Entries[0].Item.Id != f[1] || nu.Entries[0].Playlist == nil || nu.Entries[0].PlaylistProgress.Index != 1 {
		t.Fatalf("next up: %+v", nu)
	}

	// A show whose next episode is a tv playlist's next row shows once, as
	// the playlist's.
	tv := e.library("tv")
	show, e1 := e.show(tv, "Show", "TV-PG")
	var season uid.ID
	{
		var page api.ItemPage
		e.expect(200, "GET", "/items?parentId="+itoa(show), e.admin.token, nil, &page)
		season = page.Items[0].Id
	}
	e2 := e.child(tv, season, "episode", 2)
	e.file(e1, filmMs)
	e.file(e2, filmMs)
	e.finish(e1, nil)
	base := "/profiles/" + itoa(me) + "/playlists"
	var tvl api.Playlist
	e.expect(201, "POST", base, tok, map[string]any{"name": "Binge", "kind": "tv"}, &tvl)
	e.expect(201, "POST", base+"/"+itoa(tvl.Id)+"/entries", tok, map[string]any{"itemId": e2}, nil)
	// Moved before the show was played, so the show's tile comes first.
	e.expect(200, "PUT", base+"/"+itoa(tvl.Id)+"/progress", tok, map[string]any{"index": 0, "itemId": e2, "at": "2020-01-01T00:00:00Z"}, nil)
	nu = homeRow(e.home(tok, me), api.HomeRowKindNextUp)
	if ids := homeIDs(nu); !slices.Equal(ids, []uid.ID{e2, f[1]}) || nu.Entries[0].Playlist == nil || nu.Entries[0].Playlist.Id != tvl.Id {
		t.Fatalf("one tile for the episode, the playlist's: %v %+v", ids, nu.Entries[0])
	}
}
