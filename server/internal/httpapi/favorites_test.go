package httpapi_test

import (
	"net/url"
	"slices"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func favoritesOf(profile uid.ID) string { return "/profiles/" + itoa(profile) + "/favorites" }

// at is t as an `at` query.
func at(t time.Time) string { return "?at=" + url.QueryEscape(t.Format(time.RFC3339Nano)) }

func (e *env) favorites(u user, profile uid.ID, query string) api.FavoritePage {
	e.t.Helper()
	var page api.FavoritePage
	e.expect(200, "GET", favoritesOf(profile)+query, u.token, nil, &page)
	return page
}

func favoriteIDs(page api.FavoritePage) []uid.ID {
	out := []uid.ID{}
	for _, f := range page.Items {
		out = append(out, f.ItemId)
	}
	return out
}

// A star and an unstar are idempotent, so a queued one can replay: the
// first star's instant stays, and an unstar older than the star leaves it.
func TestAFavoriteIsSetAndUnsetIdempotently(t *testing.T) {
	e := newEnv(t)
	m := e.movie(e.library("movies"), "Kite")
	me := e.plain.account.ID
	p := favoritesOf(me) + "/" + itoa(m)
	first := time.Date(2026, 1, 2, 3, 4, 5, 678_000_000, time.UTC)
	e.expect(204, "PUT", p+at(first), e.plain.token, nil, nil)
	e.expect(204, "PUT", p+at(first.Add(time.Hour)), e.plain.token, nil, nil)
	page := e.favorites(e.plain, me, "")
	if len(page.Items) != 1 || page.Items[0].ItemId != m || page.Items[0].Kind != api.FavoriteKindMovie ||
		!page.Items[0].CreatedAt.Equal(first) || page.NextOffset != nil {
		t.Fatalf("after two stars %+v", page)
	}
	var one api.Favorite
	e.expect(200, "GET", p, e.plain.token, nil, &one)
	if one != page.Items[0] {
		t.Fatalf("read one %+v, listed %+v", one, page.Items[0])
	}
	e.expect(204, "DELETE", p+at(first.Add(-time.Minute)), e.plain.token, nil, nil)
	if got := favoriteIDs(e.favorites(e.plain, me, "")); !slices.Equal(got, []uid.ID{m}) {
		t.Fatalf("an unstar older than the star removed it: %v", got)
	}
	e.expect(204, "DELETE", p+at(first.Add(time.Minute)), e.plain.token, nil, nil)
	e.expect(204, "DELETE", p, e.plain.token, nil, nil)
	if got := e.favorites(e.plain, me, ""); len(got.Items) != 0 {
		t.Fatalf("after unstarring %+v", got)
	}
	e.expect(404, "GET", p, e.plain.token, nil, nil)
	// A time ahead of the server's is now; absent is now.
	before := time.Now().UTC().Truncate(time.Millisecond)
	e.expect(204, "PUT", p+at(time.Now().Add(24*time.Hour)), e.plain.token, nil, nil)
	if c := e.favorites(e.plain, me, "").Items[0].CreatedAt; c.Before(before) || c.After(time.Now()) {
		t.Fatalf("a future star at %v", c)
	}
	e.expect(204, "DELETE", p, e.plain.token, nil, nil)
	e.expect(204, "PUT", p, e.plain.token, nil, nil)
	if c := e.favorites(e.plain, me, "").Items[0].CreatedAt; c.Before(before) || c.After(time.Now()) {
		t.Fatalf("a star without at at %v", c)
	}
	e.expect(400, "PUT", p+"?at=yesterday", e.plain.token, nil, nil)
	e.expect(404, "PUT", favoritesOf(me)+"/"+itoa(uid.N(999)), e.plain.token, nil, nil)
	// An unstar of what is gone still answers 204, so a queued one never fails.
	e.expect(204, "DELETE", favoritesOf(me)+"/"+itoa(uid.N(999)), e.plain.token, nil, nil)
}

// Movies, shows, seasons, episodes, artists, albums, songs, videos and
// channels are favorites. The list is newest first, by kind on request.
func TestTheNineKindsAreFavorites(t *testing.T) {
	e := newEnv(t)
	tb := e.youtubeLibrary()
	music := e.library("music")
	items := e.svc.Items.Repo()
	artist := &item.Item{LibraryID: music, Kind: item.Artist, ParsedTitle: "Band"}
	must(t, items.Create(artist))
	album := &item.Item{LibraryID: music, ParentID: &artist.ID, Kind: item.Album, ParsedTitle: "Album"}
	must(t, items.Create(album))
	song := &item.Item{LibraryID: music, ParentID: &album.ID, Kind: item.Song, ParsedTitle: "Song", ArtistID: &artist.ID}
	must(t, items.Create(song))
	show, ep := e.show(e.library("tv"), "Show", "TV-PG")
	m := e.movie(e.library("movies"), "Kite")
	season := itemOf(t, e, ep).ParentId

	me := e.plain.account.ID
	base := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)
	order := []uid.ID{m, show, *season, ep, artist.ID, album.ID, song.ID, tb.newer, tb.channel}
	for i, id := range order {
		e.expect(204, "PUT", favoritesOf(me)+"/"+itoa(id)+at(base.Add(time.Duration(i)*time.Second)), e.plain.token, nil, nil)
	}

	page := e.favorites(e.plain, me, "")
	want := slices.Clone(order)
	slices.Reverse(want)
	if got := favoriteIDs(page); !slices.Equal(got, want) {
		t.Fatalf("newest first %v, want %v", got, want)
	}
	kinds := []api.FavoriteKind{}
	for _, f := range page.Items {
		kinds = append(kinds, f.Kind)
	}
	if !slices.Equal(kinds, []api.FavoriteKind{"channel", "video", "song", "album", "artist", "episode", "season", "show", "movie"}) {
		t.Fatalf("kinds %v", kinds)
	}
	if got := favoriteIDs(e.favorites(e.plain, me, "?kind=song")); !slices.Equal(got, []uid.ID{song.ID}) {
		t.Fatalf("songs %v", got)
	}
	if got := favoriteIDs(e.favorites(e.plain, me, "?kind=channel")); !slices.Equal(got, []uid.ID{tb.channel}) {
		t.Fatalf("channels %v", got)
	}
	e.expect(400, "GET", favoritesOf(me)+"?kind=podcast", e.plain.token, nil, nil)
	paged := e.favorites(e.plain, me, "?limit=3&offset=3")
	if got := favoriteIDs(paged); !slices.Equal(got, want[3:6]) || paged.NextOffset == nil || *paged.NextOffset != 6 {
		t.Fatalf("a page %v next %v", got, paged.NextOffset)
	}
}

// A profile stars only what it may see, lists only what it browses, and
// keeps a favorite that is hidden for a while. Favorites are each profile's
// own, and no adult reaches another's.
func TestFavoritesFollowWhatTheProfileMaySee(t *testing.T) {
	e := newEnv(t)
	c := e.catalog()
	kid := e.kid(e.plain, "Mia").Id
	e.expect(404, "PUT", favoritesOf(kid)+"/"+itoa(c.r), e.plain.token, nil, nil)
	e.expect(204, "PUT", favoritesOf(kid)+"/"+itoa(c.g), e.plain.token, nil, nil)
	e.expect(204, "PUT", favoritesOf(kid)+"/"+itoa(c.kidEp), e.plain.token, nil, nil)
	if got := favoriteIDs(e.favorites(e.plain, kid, "")); len(got) != 2 {
		t.Fatalf("the kid's favorites %v", got)
	}
	if got := e.favorites(e.plain, e.plain.account.ID, ""); len(got.Items) != 0 {
		t.Fatalf("the adult has the kid's favorites %+v", got)
	}

	e.rate(c.g, "R")
	if got := favoriteIDs(e.favorites(e.plain, kid, "")); !slices.Equal(got, []uid.ID{c.kidEp}) {
		t.Fatalf("a favorite rated above the kid's ceiling is listed: %v", got)
	}
	e.expect(404, "GET", favoritesOf(kid)+"/"+itoa(c.g), e.plain.token, nil, nil)
	e.rate(c.g, "G")
	e.expect(200, "GET", favoritesOf(kid)+"/"+itoa(c.g), e.plain.token, nil, nil)
	if got := favoriteIDs(e.favorites(e.plain, kid, "?kind=movie")); !slices.Equal(got, []uid.ID{c.g}) {
		t.Fatalf("a favorite seen again is not listed: %v", got)
	}

	me := e.plain.account.ID
	e.expect(204, "PUT", favoritesOf(me)+"/"+itoa(c.g), e.plain.token, nil, nil)
	e.expect(204, "PUT", favoritesOf(me)+"/"+itoa(c.r), e.plain.token, nil, nil)
	e.hideKids(e.plain, true)
	if got := favoriteIDs(e.favorites(e.plain, me, "")); !slices.Equal(got, []uid.ID{c.r}) {
		t.Fatalf("hiding kids' content lists %v", got)
	}
	e.expect(204, "DELETE", favoritesOf(me)+"/"+itoa(c.g), e.plain.token, nil, nil)
	e.hideKids(e.plain, false)
	if got := favoriteIDs(e.favorites(e.plain, me, "")); !slices.Equal(got, []uid.ID{c.r}) {
		t.Fatalf("a hidden favorite was not removed: %v", got)
	}

	admin := e.admin.account.ID
	e.expect(404, "GET", favoritesOf(admin), e.plain.token, nil, nil)
	e.expect(204, "PUT", favoritesOf(admin)+"/"+itoa(c.g), e.admin.token, nil, nil)
	e.expect(404, "GET", favoritesOf(admin)+"/"+itoa(c.g), e.plain.token, nil, nil)
	e.expect(404, "PUT", favoritesOf(admin)+"/"+itoa(c.g), e.plain.token, nil, nil)
	e.expect(404, "DELETE", favoritesOf(admin)+"/"+itoa(c.r), e.plain.token, nil, nil)
}

// Queued stars and unstars replay, and mark the row they touched.
func TestFavoritesReplay(t *testing.T) {
	e := newEnv(t)
	c := e.catalog()
	me, kid := e.plain.account.ID, e.kid(e.plain, "Mia").Id
	when := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)
	put := action("putFavorite", "PUT", favoritesOf(me)+"/"+itoa(c.pg)+at(when), me, nil)
	put["touched"] = []any{touched("favorite", me, c.pg)}
	e.accepted(e.plain, put)
	page := e.favorites(e.plain, me, "")
	if len(page.Items) != 1 || !page.Items[0].CreatedAt.Equal(when) {
		t.Fatalf("after a replayed star %+v", page)
	}
	if e.count(`SELECT sync_version FROM favorite WHERE account_id = ? AND item_id = ?`, me, c.pg) == 0 {
		t.Fatal("the starred row is not stamped")
	}
	del := action("deleteFavorite", "DELETE", favoritesOf(me)+"/"+itoa(c.pg)+at(when.Add(time.Minute)), me, nil)
	del["touched"] = []any{touched("favorite", me, c.pg)}
	hidden := action("putFavorite", "PUT", favoritesOf(kid)+"/"+itoa(c.r), me, nil)
	hidden["touched"] = []any{touched("favorite", kid, c.r)}
	res := e.replay(e.plain, del, hidden)
	if res[0].Result != api.Accepted {
		t.Fatalf("a replayed unstar %+v", res[0])
	}
	rejected(t, res[1], "not_found")
	if e.count(`SELECT COUNT(*) FROM favorite`) != 0 ||
		e.count(`SELECT COUNT(*) FROM sync_tombstone WHERE tbl = 'favorite' AND k1 = ? AND k2 = ?`, me, c.pg) != 1 {
		t.Fatal("the unstarred row is not marked deleted")
	}
}

// A kid favorites a channel only once it is for them, and lists it only
// while it is.
func TestAKidFavoritesOnlyAChannelForThem(t *testing.T) {
	e := newEnv(t)
	tb := e.youtubeLibrary()
	kid := e.kid(e.plain, "Mia").Id
	e.expect(404, "PUT", favoritesOf(kid)+"/"+itoa(tb.channel), e.plain.token, nil, nil)
	e.expect(204, "PUT", "/items/"+itoa(tb.channel)+"/audience", e.plain.token, map[string]any{"audience": "kids"}, nil)
	e.expect(204, "PUT", favoritesOf(kid)+"/"+itoa(tb.channel), e.plain.token, nil, nil)
	if got := favoriteIDs(e.favorites(e.plain, kid, "?kind=channel")); !slices.Equal(got, []uid.ID{tb.channel}) {
		t.Fatalf("the kid's channels %v", got)
	}
	e.expect(204, "PUT", "/items/"+itoa(tb.channel)+"/audience", e.plain.token, map[string]any{"audience": "adults"}, nil)
	if got := favoriteIDs(e.favorites(e.plain, kid, "")); len(got) != 0 {
		t.Fatalf("a channel for adults is listed: %v", got)
	}
}

// A playlist the profile reaches and a collection it may see are favorites
// too, listed with the items by when they were starred, and gone with the
// playlist or collection.
func TestPlaylistsAndCollectionsAreFavorites(t *testing.T) {
	e := newEnv(t)
	s := e.sharedSetup()
	films := s.lib
	pg := e.film(films, "Paper Kite", "2001-01-01", "PG")
	saga := e.tmdbCollection(41, "Kite Saga", pg, e.film(films, "Iron Kite", "1999-01-01", "R"))
	me, tok := e.plain.account.ID, e.plain.token
	base := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)

	e.expect(204, "PUT", favoritesOf(me)+"/"+itoa(s.pl.Id)+at(base), tok, nil, nil)
	e.expect(204, "PUT", favoritesOf(me)+"/"+itoa(saga)+at(base.Add(time.Second)), tok, nil, nil)
	e.expect(204, "PUT", favoritesOf(me)+"/"+itoa(s.g)+at(base.Add(2*time.Second)), tok, nil, nil)
	e.expect(204, "PUT", favoritesOf(me)+"/"+itoa(s.pl.Id)+at(base.Add(time.Minute)), tok, nil, nil)
	page := e.favorites(e.plain, me, "")
	kinds := []api.FavoriteKind{}
	for _, f := range page.Items {
		kinds = append(kinds, f.Kind)
	}
	if got := favoriteIDs(page); !slices.Equal(got, []uid.ID{s.g, saga, s.pl.Id}) ||
		!slices.Equal(kinds, []api.FavoriteKind{api.FavoriteKindMovie, api.FavoriteKindCollection, api.FavoriteKindPlaylist}) ||
		!page.Items[2].CreatedAt.Equal(base) {
		t.Fatalf("listed %v %v, the first star of the playlist stays at %v", favoriteIDs(page), kinds, page.Items[2].CreatedAt)
	}
	if got := favoriteIDs(e.favorites(e.plain, me, "?kind=playlist")); !slices.Equal(got, []uid.ID{s.pl.Id}) {
		t.Fatalf("playlists %v", got)
	}
	if got := favoriteIDs(e.favorites(e.plain, me, "?kind=collection")); !slices.Equal(got, []uid.ID{saga}) {
		t.Fatalf("collections %v", got)
	}
	var one api.Favorite
	e.expect(200, "GET", favoritesOf(me)+"/"+itoa(saga), tok, nil, &one)
	if one != page.Items[1] {
		t.Fatalf("read one %+v, listed %+v", one, page.Items[1])
	}

	// Not another adult's playlist, not a station's own, not a collection
	// nobody sees.
	var theirs api.Playlist
	e.expect(201, "POST", "/profiles/"+itoa(e.admin.account.ID)+"/playlists", e.admin.token, map[string]any{"name": "Theirs", "kind": "movies"}, &theirs)
	e.expect(404, "PUT", favoritesOf(me)+"/"+itoa(theirs.Id), tok, nil, nil)
	var st api.Station
	e.expect(201, "POST", "/stations", tok, map[string]any{"name": "On", "kind": "movies"}, &st)
	e.expect(404, "PUT", favoritesOf(me)+"/"+itoa(st.PlaylistId), tok, nil, nil)

	// Deleting is idempotent, and the playlist going takes its stars.
	e.expect(204, "DELETE", favoritesOf(me)+"/"+itoa(saga), tok, nil, nil)
	e.expect(204, "DELETE", favoritesOf(me)+"/"+itoa(saga), tok, nil, nil)
	e.expect(404, "GET", favoritesOf(me)+"/"+itoa(saga), tok, nil, nil)
	e.expect(204, "DELETE", s.owner, tok, nil, nil)
	if got := favoriteIDs(e.favorites(e.plain, me, "")); !slices.Equal(got, []uid.ID{s.g}) {
		t.Fatalf("after the playlist went %v", got)
	}
}

// A kid stars a playlist shared with them while it plays something they may
// see, and a collection holding a movie they may see; the star stays while
// they may not see it, and a kid never lists what is hidden.
func TestAKidsFavoritePlaylistsAndCollectionsFollowWhatTheyMaySee(t *testing.T) {
	e := newEnv(t)
	s := e.sharedSetup() // Gentle (G) and Rough (R)
	films := s.lib
	pg := e.film(films, "Paper Kite", "2001-01-01", "PG")
	r := e.film(films, "Iron Kite", "1999-01-01", "R")
	r2, r3 := e.film(films, "Wire Kite", "2005-01-01", "R"), e.film(films, "Steel Kite", "2003-01-01", "R")
	saga := e.tmdbCollection(41, "Kite Saga", pg, r)
	hidden := e.tmdbCollection(42, "Iron Saga", r2, r3)
	k := e.kid(e.plain, "Kid") // PG
	kt := e.kidDevice(e.plain, k.Id)
	mine := favoritesOf(k.Id)

	e.expect(404, "PUT", mine+"/"+itoa(s.pl.Id), kt, nil, nil)
	e.expect(404, "PUT", mine+"/"+itoa(hidden), kt, nil, nil)
	e.expect(204, "PUT", mine+"/"+itoa(saga), kt, nil, nil)
	e.share(s, k.Id, "read")
	e.expect(204, "PUT", mine+"/"+itoa(s.pl.Id), kt, nil, nil)
	if got := favoriteIDs(e.favorites(user{token: kt}, k.Id, "")); !slices.Equal(got, []uid.ID{s.pl.Id, saga}) && !slices.Equal(got, []uid.ID{saga, s.pl.Id}) {
		t.Fatalf("the kid's favorites %v", got)
	}

	e.expect(204, "DELETE", s.sharesPath+"/"+itoa(k.Id), e.plain.token, nil, nil)
	if got := favoriteIDs(e.favorites(user{token: kt}, k.Id, "")); !slices.Equal(got, []uid.ID{saga}) {
		t.Fatalf("a playlist no longer shared is not listed %v", got)
	}
	e.share(s, k.Id, "read")
	if got := favoriteIDs(e.favorites(user{token: kt}, k.Id, "?kind=playlist")); !slices.Equal(got, []uid.ID{s.pl.Id}) {
		t.Fatalf("shared again, the star is back %v", got)
	}
}
