package httpapi_test

import (
	"slices"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func (e *env) film(lib uid.ID, title, date, rating string) uid.ID {
	e.t.Helper()
	id := e.movie(lib, title)
	must(e.t, e.svc.Items.Repo().SetMetadata(&item.Metadata{ItemID: id, Status: item.Matched, Title: title, ReleaseDate: date, ContentRating: rating}))
	return id
}

// kidDevice signs u in on a second device and switches it to kid.
func (e *env) kidDevice(u user, kid uid.ID) string {
	e.t.Helper()
	token, _, err := e.svc.Devices.Register(u.account.ID, u.household.ID, "Tablet", "web")
	must(e.t, err)
	e.expect(204, "POST", "/profiles/"+itoa(kid)+"/unlock", token, map[string]any{}, nil)
	return token
}

// tmdbCollection records a TMDB collection holding movies, as a scan does.
func (e *env) tmdbCollection(tmdbID int64, name string, movies ...uid.ID) uid.ID {
	e.t.Helper()
	c := &collection.Collection{TMDBID: tmdbID, Name: name, Overview: "From TMDB.", PosterPath: "/saga.jpg"}
	must(e.t, e.svc.Collections.Repo().PutTMDB(c))
	for _, m := range movies {
		must(e.t, e.svc.Collections.Repo().SetTMDBMovie(m, &c.ID))
	}
	return c.ID
}

func collectionIDs(page api.CollectionPage) (out []uid.ID) {
	for _, c := range page.Items {
		out = append(out, c.Id)
	}
	return out
}

func itemIDs(page api.ItemPage) (out []uid.ID) {
	for _, it := range page.Items {
		out = append(out, it.Id)
	}
	return out
}

// collectionRoutes is every route a collection id reaches.
func collectionRoutes(id uid.ID) []string {
	c := "/collections/" + itoa(id)
	return []string{c, c + "/movies"}
}

// A kid sees only the movies they may see of a collection; one holding
// nothing they may see does not exist for them on any route.
func TestCollectionsForKids(t *testing.T) {
	e := newEnv(t)
	images := &fakeImages{}
	e.svc.Items.Images, e.svc.Items.ImageDir = images, t.TempDir()
	films := e.library("movies")
	pg, r := e.film(films, "Paper Kite", "2001-01-01", "PG"), e.film(films, "Iron Kite", "1999-01-01", "R")
	r2 := e.film(films, "Steel Kite", "2003-01-01", "R")
	must(t, e.svc.Items.Repo().SetMetadata(&item.Metadata{ItemID: r, Status: item.Matched, ContentRating: "R", ReleaseDate: "1999-01-01", PosterPath: "/iron.jpg"}))
	must(t, e.svc.Items.Repo().SetMetadata(&item.Metadata{ItemID: pg, Status: item.Matched, ContentRating: "PG", ReleaseDate: "2001-01-01", PosterPath: "/paper.jpg"}))
	tok := e.plain.token
	saga := e.tmdbCollection(41, "Kite Saga", pg, r)
	must(t, e.svc.Collections.Repo().PutTMDB(&collection.Collection{TMDBID: 41, Name: "Kite Saga"}))
	hidden := e.tmdbCollection(42, "Iron Saga", r2, e.film(films, "Wire Kite", "2005-01-01", "R"))

	k := e.kid(e.plain, "Kid") // PG
	kt := e.kidDevice(e.plain, k.Id)

	var page api.CollectionPage
	e.expect(200, "GET", "/collections", kt, nil, &page)
	if !slices.Equal(collectionIDs(page), []uid.ID{saga}) || page.Items[0].MovieCount != 1 {
		t.Fatalf("a kid sees only collections holding a movie they may see, counting those: %+v", page)
	}
	var got api.Collection
	e.expect(200, "GET", "/collections/"+itoa(saga), kt, nil, &got)
	if got.MovieCount != 1 {
		t.Fatalf("%+v", got)
	}
	var movies api.ItemPage
	e.expect(200, "GET", "/collections/"+itoa(saga)+"/movies", kt, nil, &movies)
	if !slices.Equal(itemIDs(movies), []uid.ID{pg}) {
		t.Fatalf("a kid sees only movies they may see: %+v", movies)
	}
	if status, raw := e.art(kt, got.PosterUrl); status != 200 || raw != "w500/paper.jpg" {
		t.Fatalf("without its own poster, the first movie the kid may see: %d %s", status, raw)
	}
	var theirs api.Collection
	e.expect(200, "GET", "/collections/"+itoa(saga), tok, nil, &theirs)
	if status, raw := e.art(tok, theirs.PosterUrl); status != 200 || raw != "w500/iron.jpg" {
		t.Fatalf("the adult's first movie: %d %s", status, raw)
	}
	var it api.Item
	e.expect(200, "GET", "/items/"+itoa(pg), kt, nil, &it)
	if it.Collections == nil || len(*it.Collections) != 1 {
		t.Fatalf("details name the collections a kid may see: %+v", it.Collections)
	}

	// A collection holding nothing the kid may see does not exist for them.
	for _, path := range collectionRoutes(hidden) {
		e.expect(404, "GET", path, kt, nil, nil)
	}

	// The adult still sees everything.
	e.expect(200, "GET", "/collections", tok, nil, &page)
	if len(page.Items) != 2 {
		t.Fatalf("%+v", page)
	}
	e.expect(200, "GET", "/collections/"+itoa(hidden), tok, nil, nil)
}

func TestTMDBCollectionsNeedTwoMovies(t *testing.T) {
	e := newEnv(t)
	images := &fakeImages{}
	e.svc.Items.Images, e.svc.Items.ImageDir = images, t.TempDir()
	films := e.library("movies")
	a, b := e.film(films, "Gale Runner", "2004-01-01", "PG"), e.film(films, "Gale Runner Returns", "2006-01-01", "PG")
	saga := e.tmdbCollection(51, "Gale Runner Saga", a)
	one := "/collections/" + itoa(saga)
	e.expect(404, "GET", one, e.plain.token, nil, nil)
	var page api.CollectionPage
	e.expect(200, "GET", "/collections", e.plain.token, nil, &page)
	if len(page.Items) != 0 {
		t.Fatalf("one movie is not a collection: %+v", page)
	}

	must(t, e.svc.Collections.Repo().SetTMDBMovie(b, &saga))
	for _, u := range []user{e.plain, e.admin} {
		var c api.Collection
		e.expect(200, "GET", one, u.token, nil, &c)
		if c.TmdbId != 51 || c.Overview == nil || c.MovieCount != 2 {
			t.Fatalf("server-wide: %+v", c)
		}
	}
	var c api.Collection
	e.expect(200, "GET", one, e.plain.token, nil, &c)
	if status, raw := e.art(e.plain.token, c.PosterUrl); status != 200 || raw != "w500/saga.jpg" {
		t.Fatalf("its own poster: %d %s", status, raw)
	}
	if c.BackdropUrl != nil {
		t.Fatalf("no backdrop, yet %s", *c.BackdropUrl)
	}

	must(t, e.svc.Items.Repo().Delete(b))
	e.expect(404, "GET", one, e.plain.token, nil, nil)
}

func TestMoviesPlaylistHoldsACollection(t *testing.T) {
	e := newEnv(t)
	films := e.library("movies")
	late, early := e.film(films, "Kite Two", "2010-05-01", "PG"), e.film(films, "Kite One", "2008-01-01", "PG")
	solo := e.film(films, "Solo", "2000-01-01", "PG")
	e.file(late, 1000)
	e.file(early, 2000)
	tok := e.plain.token
	c := api.Collection{Id: e.tmdbCollection(61, "Kites", late, early)}
	unseen := api.Collection{Id: e.tmdbCollection(62, "Lone", e.film(films, "Lone", "2001-01-01", "PG"))}
	base := "/profiles/" + itoa(e.plain.account.ID) + "/playlists"
	var pl, tv api.Playlist
	e.expect(201, "POST", base, tok, map[string]any{"name": "Night", "kind": "movies"}, &pl)
	e.expect(201, "POST", base, tok, map[string]any{"name": "Shows", "kind": "tv"}, &tv)
	one := base + "/" + itoa(pl.Id)

	e.expect(400, "POST", base+"/"+itoa(tv.Id)+"/entries", tok, map[string]any{"collectionId": c.Id}, nil)
	e.expect(400, "POST", one+"/entries", tok, map[string]any{}, nil)
	e.expect(400, "POST", one+"/entries", tok, map[string]any{"itemId": solo, "collectionId": c.Id}, nil)
	e.expect(404, "POST", one+"/entries", tok, map[string]any{"collectionId": unseen.Id}, nil)
	e.expect(404, "POST", one+"/entries", tok, map[string]any{"collectionId": uid.N(999999)}, nil)

	var en, single api.PlaylistEntry
	e.expect(201, "POST", one+"/entries", tok, map[string]any{"collectionId": c.Id}, &en)
	if en.Kind != api.PlaylistEntryKindCollection || en.ItemId != nil || en.CollectionId == nil || *en.CollectionId != c.Id ||
		en.Collection == nil || en.Collection.Name != "Kites" || en.Item != nil || en.ItemCount != 2 || en.DurationMs != 3000 {
		t.Fatalf("a collection entry: %+v", en)
	}
	e.expect(201, "POST", one+"/entries", tok, map[string]any{"itemId": solo}, &single)
	var order api.PlaylistPlayOrderPage
	e.expect(200, "GET", one+"/play-order", tok, nil, &order)
	if items, entries := playIDs(order); !slices.Equal(items, []uid.ID{early, late, solo}) || !slices.Equal(entries, []uid.ID{en.Id, en.Id, single.Id}) ||
		order.Items[0].Kind != api.PlaylistEntryKindMovie || order.Items[0].Item == nil {
		t.Fatalf("a collection expands in its order: %+v", order)
	}
	e.expect(200, "GET", one, tok, nil, &pl)
	if pl.ItemCount != 3 || pl.DurationMs != 3000 || pl.ArtItemId == nil || *pl.ArtItemId != early {
		t.Fatalf("counts follow; art is the collection's first movie: %+v", pl)
	}

	// An entry only moves; the body names its own collection.
	e.expect(400, "PUT", one+"/entries/"+itoa(en.Id), tok, map[string]any{"itemId": solo}, nil)
	e.expect(400, "PUT", one+"/entries/"+itoa(en.Id), tok, map[string]any{"collectionId": unseen.Id}, nil)
	e.expect(200, "PUT", one+"/entries/"+itoa(en.Id), tok, map[string]any{"collectionId": c.Id}, &en)
	if en.Position != 1 {
		t.Fatalf("%+v", en)
	}

	// A new movie in the collection plays with no edit; the collection
	// going with its last movie removes the entry.
	solo2 := e.film(films, "Kite Three", "2012-01-01", "PG")
	must(t, e.svc.Collections.Repo().SetTMDBMovie(solo2, &c.Id))
	e.expect(200, "GET", one+"/entries/"+itoa(en.Id), tok, nil, &en)
	if en.ItemCount != 3 {
		t.Fatalf("%+v", en)
	}
	for _, m := range []uid.ID{late, early, solo2} {
		must(t, e.svc.Collections.Repo().SetTMDBMovie(m, nil))
	}
	e.expect(404, "GET", one+"/entries/"+itoa(en.Id), tok, nil, nil)
	var page api.PlaylistEntryPage
	e.expect(200, "GET", one+"/entries", tok, nil, &page)
	if len(page.Items) != 1 || *page.Items[0].ItemId != solo {
		t.Fatalf("%+v", page)
	}
}

// A collection says how many of its movies the profile has not watched and
// whether one has a resume position, as that profile sees them, in every
// response that holds the collection.
func TestCollectionsCountWhatTheProfileHasNotWatched(t *testing.T) {
	e := newEnv(t)
	films := e.library("movies")
	a, b := e.film(films, "Kite One", "2008-01-01", "PG"), e.film(films, "Kite Two", "2010-01-01", "PG")
	c, r := e.film(films, "Kite Three", "2012-01-01", "PG"), e.film(films, "Kite Four", "2014-01-01", "R")
	saga := e.tmdbCollection(71, "Kites", a, b, c, r)
	tok, me := e.plain.token, itoa(e.plain.account.ID)
	k := e.kid(e.plain, "Kid") // PG
	kt := e.kidDevice(e.plain, k.Id)
	mark := func(token, profile string, id uid.ID, body map[string]any) {
		e.expect(200, "PUT", "/profiles/"+profile+"/watch-state/"+itoa(id), token, body, nil)
	}
	// every route that returns the collection, read with token
	read := func(token string) map[string]api.Collection {
		out := map[string]api.Collection{}
		var page api.CollectionPage
		e.expect(200, "GET", "/collections", token, nil, &page)
		out["list"] = page.Items[0]
		var one api.Collection
		e.expect(200, "GET", "/collections/"+itoa(saga), token, nil, &one)
		out["get"] = one
		var it api.Item
		e.expect(200, "GET", "/items/"+itoa(a), token, nil, &it)
		out["item"] = (*it.Collections)[0]
		var rel api.ItemRelated
		e.expect(200, "GET", "/items/"+itoa(a)+"/related", token, nil, &rel)
		out["related"] = rel.Collections[0].Collection
		return out
	}
	check := func(token string, unwatched int, going bool) {
		t.Helper()
		for route, got := range read(token) {
			if got.UnwatchedCount != unwatched || got.InProgress != going {
				t.Errorf("%s: unwatched %d, in progress %v; want %d, %v", route, got.UnwatchedCount, got.InProgress, unwatched, going)
			}
		}
	}

	check(tok, 4, false)
	mark(tok, me, a, map[string]any{"watched": true})
	check(tok, 3, false)
	mark(tok, me, b, map[string]any{"watched": false, "positionMs": 5000})
	check(tok, 3, true)
	mark(tok, me, b, map[string]any{"watched": true})
	mark(tok, me, c, map[string]any{"watched": true})
	mark(tok, me, r, map[string]any{"watched": true})
	check(tok, 0, false)

	// The kid has watched none of the movies they may see, and does not
	// count the one they may not.
	check(kt, 3, false)
	mark(kt, itoa(k.Id), c, map[string]any{"watched": true})
	check(kt, 2, false)
	check(tok, 0, false)
}
