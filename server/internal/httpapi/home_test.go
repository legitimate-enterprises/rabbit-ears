package httpapi_test

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
)

// inSeason is a day Christmas is in season.
const inSeason = "2026-12-20"

func (e *env) home(token string, profile uid.ID) api.Home {
	e.t.Helper()
	var h api.Home
	e.expect(200, "GET", "/profiles/"+itoa(profile)+"/home?date="+inSeason, token, nil, &h)
	return h
}

func homeKinds(h api.Home) (out []api.HomeRowKind) {
	for _, r := range h.Rows {
		out = append(out, r.Kind)
	}
	return out
}

// homeRow is the first row of kind, empty when there is none.
func homeRow(h api.Home, kind api.HomeRowKind) api.HomeRow {
	for _, r := range h.Rows {
		if r.Kind == kind {
			return r
		}
	}
	return api.HomeRow{}
}

// homeIDs are the ids of a row's items, videos and stations, in order.
func homeIDs(r api.HomeRow) (out []uid.ID) {
	for _, en := range r.Entries {
		switch {
		case en.Item != nil:
			out = append(out, en.Item.Id)
		case en.Video != nil:
			out = append(out, en.Video.Id)
		case en.Station != nil:
			out = append(out, en.Station.Id)
		}
	}
	return out
}

// added sets when items were added, the first the newest, a minute apart.
func (e *env) added(ids ...uid.ID) {
	e.t.Helper()
	at := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	for i, id := range ids {
		_, err := e.db.Exec(`UPDATE item SET added_at = ? WHERE id = ?`, at.Add(-time.Duration(i)*time.Minute).UnixMilli(), id)
		must(e.t, err)
	}
}

// episodes adds n episodes, numbered from 1, to a new season of show.
func (e *env) episodes(lib, show uid.ID, season, n int) []uid.ID {
	e.t.Helper()
	se := e.child(lib, show, "season", season)
	out := make([]uid.ID, n)
	for i := range out {
		out[i] = e.child(lib, se, "episode", i+1)
	}
	return out
}

func TestHomeOfAnEmptyLibrary(t *testing.T) {
	e := newEnv(t)
	if h := e.home(e.plain.token, e.plain.account.ID); h.Rows == nil || len(h.Rows) != 0 {
		t.Fatalf("no rows, as an empty list: %+v", h)
	}
	e.expect(400, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/home", e.plain.token, nil, nil)
}

func TestHomeRowsInOrder(t *testing.T) {
	e := newEnv(t)
	at := e.stationClock()
	films := e.library("movies")
	lantern := e.film(films, "Lantern", "2001-01-01", "PG")
	e.station("Nights", e.nightsPlaylist(map[uid.ID]int64{lantern: 90}))
	at(16, 10)
	tv := e.library("tv")
	_, ep := e.show(tv, "Alpha", "TV-PG")
	e.child(tv, *e.parentOf(ep), "episode", 2)
	e.mark(ep, true, 0)
	e.mark(lantern, false, 60000)
	e.expect(204, "PUT", "/occasions/"+christmasID+"/members/"+itoa(lantern), e.admin.token, nil, nil)
	e.youtubeLibrary()

	got := homeKinds(e.home(e.plain.token, e.plain.account.ID))
	want := []api.HomeRowKind{api.HomeRowKindContinueWatching, api.HomeRowKindNextUp, api.HomeRowKindOnNow, api.HomeRowKindOccasion, api.HomeRowKindRecentlyAdded, api.HomeRowKindNewVideos}
	if !slices.Equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}

	// rows names the kinds wanted, which come in Home's order whatever the
	// order asked; occasion rows only when named.
	only := func(query string) []api.HomeRowKind {
		t.Helper()
		var h api.Home
		e.expect(200, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/home?date="+inSeason+query, e.plain.token, nil, &h)
		return homeKinds(h)
	}
	if got := only("&rows=on_now&rows=continue_watching&rows=next_up"); !slices.Equal(got,
		[]api.HomeRowKind{api.HomeRowKindContinueWatching, api.HomeRowKindNextUp, api.HomeRowKindOnNow}) {
		t.Fatalf("a watch-state refresh %v", got)
	}
	if got := only("&rows=occasion&rows=new_videos"); !slices.Equal(got, []api.HomeRowKind{api.HomeRowKindOccasion, api.HomeRowKindNewVideos}) {
		t.Fatalf("%v", got)
	}
	if got := only("&rows=recently_added"); !slices.Equal(got, []api.HomeRowKind{api.HomeRowKindRecentlyAdded}) {
		t.Fatalf("%v", got)
	}
	e.expect(400, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/home?date="+inSeason+"&rows=everything", e.plain.token, nil, nil)
}

func (e *env) parentOf(id uid.ID) *uid.ID {
	e.t.Helper()
	it, err := e.svc.Items.Repo().Get(id)
	must(e.t, err)
	return it.ParentID
}

// Continue watching is every movie, episode and video with a resume
// position, watched or not, most recently played first.
func TestHomeContinueWatching(t *testing.T) {
	e := newEnv(t)
	films, tv := e.library("movies"), e.library("tv")
	older, rewatch, done := e.movie(films, "Older"), e.movie(films, "Rewatch"), e.movie(films, "Done")
	show, ep := e.show(tv, "Alpha", "TV-PG")
	tb := e.youtubeLibrary()
	song := e.song(e.library("music"), "Hum")

	e.mark(older, false, 6000)
	e.mark(done, true, 0)
	e.mark(tb.older, false, 7000)
	e.mark(ep, false, 8000)
	e.mark(song, false, 9000)
	e.mark(rewatch, true, 10000)

	row := homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindContinueWatching)
	if got, want := homeIDs(row), []uid.ID{rewatch, ep, tb.older, older}; !slices.Equal(got, want) {
		t.Fatalf("in progress, latest played first, no song and nothing finished: %v, want %v", got, want)
	}
	en := row.Entries[1]
	if en.Show == nil || en.Show.Id != show || en.WatchState == nil || en.WatchState.PositionMs != 8000 {
		t.Fatalf("an episode carries its show and state: %+v", en)
	}
	if v := row.Entries[2].Video; v == nil || v.PositionMs != 7000 || row.Entries[2].Item != nil {
		t.Fatalf("a video carries its own position: %+v", row.Entries[2])
	}
	if w := row.Entries[0].WatchState; w == nil || !w.Watched || w.PositionMs != 10000 {
		t.Fatalf("a watched title played again is in progress: %+v", row.Entries[0])
	}

	e.expect(204, "DELETE", "/profiles/"+itoa(e.plain.account.ID)+"/watch-state/"+itoa(rewatch)+"/position", e.plain.token, nil, nil)
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindContinueWatching)); slices.Contains(got, rewatch) {
		t.Fatalf("a dismissed title leaves: %v", got)
	}
}

func TestHomeContinueWatchingHoldsTwenty(t *testing.T) {
	e := newEnv(t)
	films := e.library("movies")
	var ids []uid.ID
	for i := range 21 {
		ids = append(ids, e.movie(films, "Film "+itoa(i)))
	}
	for _, id := range ids[:20] {
		e.mark(id, false, 6000)
	}
	row := homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindContinueWatching)
	if len(row.Entries) != 20 || row.Entries[0].Item.Id != ids[19] {
		t.Fatalf("twenty: %v", homeIDs(row))
	}
	e.mark(ids[20], false, 6000)
	got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindContinueWatching))
	if len(got) != 20 || got[0] != ids[20] || slices.Contains(got, ids[0]) {
		t.Fatalf("the twenty latest of twenty-one: %v", got)
	}
}

// Next up is each played show at its next episode, latest played first.
func TestHomeNextUp(t *testing.T) {
	e := newEnv(t)
	tv := e.library("tv")
	alpha, a1 := e.show(tv, "Alpha", "TV-PG")
	a2 := e.child(tv, *e.parentOf(a1), "episode", 2)
	beta, b1 := e.show(tv, "Beta", "TV-PG")
	b2 := e.child(tv, *e.parentOf(b1), "episode", 2)
	e.show(tv, "Unplayed", "TV-PG")
	_, g1 := e.show(tv, "Going", "TV-PG")
	g2 := e.child(tv, *e.parentOf(g1), "episode", 2)

	e.mark(b1, true, 0)
	e.mark(a1, true, 0)
	e.mark(g1, true, 0)
	e.mark(g2, false, 9000)

	h := e.home(e.plain.token, e.plain.account.ID)
	row := homeRow(h, api.HomeRowKindNextUp)
	if got, want := homeIDs(row), []uid.ID{a2, b2}; !slices.Equal(got, want) {
		t.Fatalf("latest played first, not by title; none unplayed or in progress: %v, want %v", got, want)
	}
	if en := row.Entries[0]; en.Show == nil || en.Show.Id != alpha || en.WatchState != nil {
		t.Fatalf("an episode not started carries its show and no state: %+v", en)
	}
	if en := row.Entries[1]; en.Show.Id != beta {
		t.Fatalf("%+v", en)
	}
	if !slices.Contains(homeIDs(homeRow(h, api.HomeRowKindContinueWatching)), g2) {
		t.Fatal("the episode in progress is in Continue watching instead")
	}
	e.mark(a2, true, 0)
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNextUp)); !slices.Equal(got, []uid.ID{b2}) {
		t.Fatalf("a show watched through leaves: %v", got)
	}
}

// A show with nothing watched has nothing next, however its episodes were
// marked before: its first episode is not offered.
func TestHomeNextUpLeavesOutAShowSetBackToUnwatched(t *testing.T) {
	e := newEnv(t)
	tv := e.library("tv")
	_, a1 := e.show(tv, "Alpha", "TV-PG")
	e.child(tv, *e.parentOf(a1), "episode", 2)
	e.mark(a1, true, 0)
	e.mark(a1, false, 0)
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNextUp)); len(got) != 0 {
		t.Fatalf("a show set back to unwatched: %v", got)
	}
}

// Specials come last, as ShowProgress plays them.
func TestHomeNextUpSpecials(t *testing.T) {
	e := newEnv(t)
	tv := e.library("tv")
	show, s1e1 := e.show(tv, "Alpha", "TV-PG")
	s0 := e.episodes(tv, show, 0, 1)
	s1e2 := e.child(tv, *e.parentOf(s1e1), "episode", 2)
	e.mark(s1e1, true, 0)
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNextUp)); !slices.Equal(got, []uid.ID{s1e2}) {
		t.Fatalf("season 1 before the specials: %v", got)
	}
	e.mark(s1e2, true, 0)
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNextUp)); !slices.Equal(got, s0) {
		t.Fatalf("then the specials: %v", got)
	}
}

// A next episode with every file missing gives way to the first unwatched
// one after it with a file on disk.
func TestHomeNextUpSkipsWhatIsNotOnDisk(t *testing.T) {
	e := newEnv(t)
	tv := e.library("tv")
	show, _ := e.show(tv, "Alpha", "TV-PG")
	eps := e.episodes(tv, show, 2, 4)
	for _, ep := range eps {
		e.file(ep, 60000)
	}
	e.mark(eps[0], true, 0)
	e.gone(eps[1])
	e.mark(eps[2], true, 0)
	e.mark(eps[0], true, 0)
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNextUp)); !slices.Equal(got, eps[3:]) {
		t.Fatalf("past the missing one and the watched one: %v", got)
	}
	e.gone(eps[3])
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNextUp)); len(got) != 0 {
		t.Fatalf("nothing on disk follows: %v", got)
	}
}

func TestHomeNextUpHoldsTwelve(t *testing.T) {
	e := newEnv(t)
	tv := e.library("tv")
	var next []uid.ID
	for i := range 13 {
		_, ep := e.show(tv, "Show "+itoa(i), "TV-PG")
		next = append(next, e.child(tv, *e.parentOf(ep), "episode", 2))
		e.mark(ep, true, 0)
	}
	got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNextUp))
	slices.Reverse(next)
	if !slices.Equal(got, next[:12]) {
		t.Fatalf("the twelve latest of thirteen: %v", got)
	}
}

// Recently added is movies and shows, newest first, twenty at most.
func TestHomeRecentlyAdded(t *testing.T) {
	e := newEnv(t)
	films, tv := e.library("movies"), e.library("tv")
	show, ep := e.show(tv, "Alpha", "TV-PG")
	var order []uid.ID
	for i := range 20 {
		order = append(order, e.movie(films, "Film "+itoa(i)))
	}
	order = slices.Insert(order, 3, show)
	e.added(append(order, *e.parentOf(ep), ep)...)
	e.mark(order[0], false, 6000)

	row := homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindRecentlyAdded)
	if got := homeIDs(row); !slices.Equal(got, order[:20]) {
		t.Fatalf("the twenty newest movies and shows, no season or episode: %v, want %v", got, order[:20])
	}
	if p := row.Entries[3].ShowProgress; p == nil || p.ShowId != show || p.Episodes != 1 || p.Seasons != 1 {
		t.Fatalf("a show carries its progress: %+v", row.Entries[3])
	}
	if w := row.Entries[0].WatchState; w == nil || w.PositionMs != 6000 {
		t.Fatalf("a movie carries its state: %+v", row.Entries[0])
	}
}

func TestHomeOccasions(t *testing.T) {
	e := newEnv(t)
	films := e.library("movies")
	var members []uid.ID
	for i := range 21 {
		m := e.movie(films, "Film "+itoa(i))
		members = append(members, m)
		e.expect(204, "PUT", "/occasions/"+christmasID+"/members/"+itoa(m), e.admin.token, nil, nil)
	}
	row := homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindOccasion)
	if row.Occasion == nil || row.Occasion.Id.String() != christmasID || len(row.Entries) != 20 {
		t.Fatalf("an occasion in season, twenty of its members: %+v", row)
	}
	for _, id := range homeIDs(row) {
		if !slices.Contains(members, id) {
			t.Fatalf("not a member: %s", id)
		}
	}
	var h api.Home
	e.expect(200, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/home?date=2026-07-01", e.plain.token, nil, &h)
	if slices.Contains(homeKinds(h), api.HomeRowKindOccasion) {
		t.Fatalf("out of season: %v", homeKinds(h))
	}
}

func TestHomeNewVideos(t *testing.T) {
	e := newEnv(t)
	tb := e.youtubeLibrary()
	e.mark(tb.newer, true, 0)
	row := homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNewVideos)
	if got := homeIDs(row); len(got) != 2 || got[0] != tb.older || row.Entries[0].Video == nil {
		t.Fatalf("unwatched, newest published first: %v", got)
	}
	items := e.svc.Items.Repo()
	for i := range 20 {
		v := &item.Item{LibraryID: tb.lib, ParentID: &tb.channel, Kind: item.Video, ParsedTitle: "Extra " + itoa(i)}
		must(t, items.Create(v))
	}
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindNewVideos)); len(got) != 20 {
		t.Fatalf("twenty of twenty-two: %d", len(got))
	}
}

func TestHomeOnNow(t *testing.T) {
	e := newEnv(t)
	at := e.stationClock()
	lantern := e.film(e.library("movies"), "Lantern", "2001-01-01", "PG")
	pl := e.nightsPlaylist(map[uid.ID]int64{lantern: 90})
	var names []string
	for i := range 21 {
		names = append(names, "Nights "+string(rune('A'+i)))
		e.station(names[i], pl)
	}
	at(15, 5)
	if got := homeKinds(e.home(e.plain.token, e.plain.account.ID)); slices.Contains(got, api.HomeRowKindOnNow) {
		t.Fatalf("nothing on air yet: %v", got)
	}
	at(16, 10)
	row := homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindOnNow)
	if len(row.Entries) != 20 || row.Entries[0].Station.Name != names[0] || row.Entries[19].Station.Name != names[19] ||
		row.Entries[0].Station.OnAir.Status != api.OnAir {
		t.Fatalf("twenty on air, by name: %+v", row)
	}
}

// Every row holds what the profile may see: a kid's within their
// ceilings, whether the kid or their adult asks.
func TestHomeOfAKid(t *testing.T) {
	e := newEnv(t)
	c := e.catalog()
	k := e.kid(e.plain, "Kid") // PG and TV-Y7
	kid := e.kidDevice(e.plain, k.Id)
	// The API refuses a state above the ceilings, which an earlier ceiling may have let in.
	for _, id := range []uid.ID{c.pg, c.r, c.kidEp, c.adultEp} {
		must(t, e.svc.WatchStates.Repo().Save(&watchstate.State{AccountID: k.Id, ItemID: id, PositionMs: 1000, LastPlayedAt: ptr(time.Now()), ChangedAt: time.Now()}))
	}
	for _, id := range []uid.ID{c.g, c.r} {
		e.expect(204, "PUT", "/occasions/"+christmasID+"/members/"+itoa(id), e.admin.token, nil, nil)
	}
	for _, token := range []string{kid, e.plain.token} {
		h := e.home(token, k.Id)
		if got := homeIDs(homeRow(h, api.HomeRowKindContinueWatching)); len(got) != 2 || !slices.Contains(got, c.pg) || !slices.Contains(got, c.kidEp) {
			t.Fatalf("in progress within the ceilings: %v", got)
		}
		if got := homeIDs(homeRow(h, api.HomeRowKindRecentlyAdded)); len(got) != 3 || slices.Contains(got, c.r) || slices.Contains(got, c.adultShow) || slices.Contains(got, c.unrated) {
			t.Fatalf("added within the ceilings: %v", got)
		}
		if got := homeIDs(homeRow(h, api.HomeRowKindOccasion)); !slices.Equal(got, []uid.ID{c.g}) {
			t.Fatalf("an occasion's members within the ceilings: %v", got)
		}
	}
	if got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindContinueWatching)); len(got) != 0 {
		t.Fatalf("watch state is the profile's: %v", got)
	}
	e.expect(403, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/home?date="+inSeason, kid, nil, nil)
}

func TestHomeHidesKidsContent(t *testing.T) {
	e := newEnv(t)
	c := e.catalog()
	e.hideKids(e.plain, true)
	got := homeIDs(homeRow(e.home(e.plain.token, e.plain.account.ID), api.HomeRowKindRecentlyAdded))
	if slices.Contains(got, c.g) || slices.Contains(got, c.kidShow) || !slices.Contains(got, c.r) {
		t.Fatalf("an adult hiding kids' content is not listed it: %v", got)
	}
}

// Another household's profile, or another adult's, is not found; a
// locked device reaches no Home.
func TestHomeOfAnotherProfile(t *testing.T) {
	e := newEnv(t)
	theirs := e.kid(e.admin, "Their kid")
	path := func(id uid.ID) string { return "/profiles/" + itoa(id) + "/home?date=" + inSeason }
	e.expect(404, "GET", path(e.admin.account.ID), e.plain.token, nil, nil)
	e.expect(404, "GET", path(theirs.Id), e.plain.token, nil, nil)
	e.expect(204, "POST", "/me/lock", e.plain.token, nil, nil)
	var er api.Error
	must(t, json.Unmarshal(e.expect(403, "GET", path(e.plain.account.ID), e.plain.token, nil, nil), &er))
	if er.Code != api.ErrorCodeDeviceLocked {
		t.Fatalf("%+v", er)
	}
}
