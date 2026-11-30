package collection_test

import (
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

type fixture struct {
	d     db.DBTX
	r     *collection.Repo
	items *item.Repo
	lib   uid.ID
	kidPG item.Audience
}

func setup(t *testing.T) fixture {
	t.Helper()
	d := dbtest.OpenPreferLocal(t)
	f := fixture{d: d, r: collection.New(d), items: item.New(d)}
	l := &library.Library{Name: "Movies", Kind: library.Movies}
	must(t, library.New(d).Create(l, nil))
	f.lib = l.ID
	kid := uid.N(999)
	f.kidPG = item.Audience{Kid: true, AccountID: &kid, Movie: []string{"G", "PG"}}
	return f
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func (f fixture) movie(t *testing.T, title, date, rating string) uid.ID {
	t.Helper()
	it := &item.Item{LibraryID: f.lib, Kind: item.Movie, ParsedTitle: title}
	must(t, f.items.Create(it))
	must(t, f.items.SetMetadata(&item.Metadata{ItemID: it.ID, Status: item.Matched, Title: title, ReleaseDate: date, ContentRating: rating}))
	return it.ID
}

// saga is a TMDB collection of movies.
func (f fixture) saga(t *testing.T, tmdbID int64, movies ...uid.ID) *collection.Collection {
	t.Helper()
	c := &collection.Collection{TMDBID: tmdbID, Name: "Saga " + strconv.FormatInt(tmdbID, 10)}
	must(t, f.r.PutTMDB(c))
	for _, m := range movies {
		must(t, f.r.SetTMDBMovie(m, &c.ID))
	}
	return c
}

func ids(vs []*collection.View) (out []uid.ID) {
	for _, v := range vs {
		out = append(out, v.ID)
	}
	return out
}

func TestTMDBCollectionAppearsAtTwoMoviesAndGoesWithTheLast(t *testing.T) {
	f := setup(t)
	one, two := f.movie(t, "Gale Runner", "2004-06-01", "PG"), f.movie(t, "Gale Runner Returns", "2001-02-03", "R")
	c := &collection.Collection{TMDBID: 77, Name: "Gale Runner Saga", Overview: "Wind.", PosterPath: "/p.jpg"}
	must(t, f.r.PutTMDB(c))
	must(t, f.r.SetTMDBMovie(one, &c.ID))
	if got, _ := f.r.List(item.Audience{}, 10, 0); len(got) != 0 {
		t.Fatalf("one movie is not a collection yet: %v", ids(got))
	}
	must(t, f.r.SetTMDBMovie(two, &c.ID))
	got, err := f.r.List(item.Audience{}, 10, 0)
	if err != nil || !slices.Equal(ids(got), []uid.ID{c.ID}) || got[0].MovieCount != 2 {
		t.Fatalf("server-wide at two: %+v %v", got, err)
	}
	if order, _ := f.r.Movies(c.ID, item.Audience{}, 10, 0); !slices.Equal(order, []uid.ID{two, one}) {
		t.Fatalf("by release date: %v", order)
	}
	if v, err := f.r.Seen(c.ID, f.kidPG); err != nil || v.MovieCount != 1 {
		t.Fatalf("a kid counts only what they may see: %+v %v", v, err)
	}

	// Again with the same TMDB id updates in place and keeps an overview the
	// fetch could not give.
	again := &collection.Collection{TMDBID: 77, Name: "Gale Runner Cycle"}
	must(t, f.r.PutTMDB(again))
	if g, _ := f.r.Get(c.ID); again.ID != c.ID || g.Name != "Gale Runner Cycle" || g.Overview != "Wind." || g.PosterPath != "" {
		t.Fatalf("%+v", g)
	}

	// A movie is in one collection: moving it leaves the old one.
	other := &collection.Collection{TMDBID: 78, Name: "Other Saga"}
	must(t, f.r.PutTMDB(other))
	must(t, f.r.SetTMDBMovie(two, &other.ID))
	if order, _ := f.r.Movies(c.ID, item.Audience{}, 10, 0); !slices.Equal(order, []uid.ID{one}) {
		t.Fatalf("%v", order)
	}
	must(t, f.r.SetTMDBMovie(one, nil))
	if _, err := f.r.Get(c.ID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("an empty collection goes: %v", err)
	}
	must(t, f.items.Delete(two))
	if _, err := f.r.Get(other.ID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("deleting its last movie takes it too: %v", err)
	}
}

func TestMoviesAreInReleaseOrderAsTheReaderSeesThem(t *testing.T) {
	f := setup(t)
	g, r := f.movie(t, "Paper Kite", "1999-01-01", "G"), f.movie(t, "Iron Kite", "", "R")
	undated := f.movie(t, "Bare Kite", "", "G")
	c := f.saga(t, 1, r, undated, g)
	adultOnly := f.saga(t, 2, f.movie(t, "Steel Kite", "2001-01-01", "R"), f.movie(t, "Lead Kite", "2002-01-01", "R"))
	if got, _ := f.r.List(f.kidPG, 10, 0); !slices.Equal(ids(got), []uid.ID{c.ID}) || got[0].MovieCount != 2 {
		t.Fatalf("a kid sees none without a movie they may see: %+v", got)
	}
	if n, err := f.r.Count(f.kidPG); err != nil || n != 1 {
		t.Fatalf("%d %v", n, err)
	}
	if _, err := f.r.Seen(adultOnly.ID, f.kidPG); !errors.Is(err, db.ErrNotFound) {
		t.Fatal(err)
	}
	if order, _ := f.r.Movies(c.ID, item.Audience{}, 10, 0); !slices.Equal(order, []uid.ID{g, undated, r}) {
		t.Fatalf("dated first, then by title: %v", order)
	}
	if order, _ := f.r.Movies(c.ID, f.kidPG, 10, 0); !slices.Equal(order, []uid.ID{g, undated}) {
		t.Fatalf("%v", order)
	}
	if order, _ := f.r.Movies(c.ID, item.Audience{}, 1, 1); !slices.Equal(order, []uid.ID{undated}) {
		t.Fatalf("paged: %v", order)
	}
	if of, _ := f.r.ForMovie(g, item.Audience{}); !slices.Equal(ids(of), []uid.ID{c.ID}) {
		t.Fatalf("%v", ids(of))
	}
}

func TestAroundIsTheTenNearestOtherMoviesInOrder(t *testing.T) {
	f := setup(t)
	var m []uid.ID
	for i := range 13 {
		rating := "PG"
		if i == 1 || i == 2 {
			rating = "R"
		}
		m = append(m, f.movie(t, "Part "+string(rune('A'+i)), strconv.Itoa(2000+i)+"-01-01", rating))
	}
	c := f.saga(t, 1, m...)
	join := slices.Concat[[]uid.ID]
	for _, tc := range []struct {
		name  string
		movie uid.ID
		a     item.Audience
		want  []uid.ID
	}{
		{"first: all ten after it", m[0], item.Audience{}, m[1:11]},
		{"middle: five each side", m[6], item.Audience{}, join(m[1:6], m[7:12])},
		{"last: all ten before it", m[12], item.Audience{}, m[2:12]},
		{"a kid's ten visible others are all of them", m[12], f.kidPG, join(m[:1], m[3:12])},
		{"a film the audience may not see still places the window", m[1], f.kidPG, join(m[:1], m[3:12])},
	} {
		if got, err := f.r.Around(c.ID, tc.movie, tc.a, 10); err != nil || !slices.Equal(got, tc.want) {
			t.Errorf("%s: %v, want %v: %v", tc.name, got, tc.want, err)
		}
	}
	if got, _ := f.r.Around(c.ID, m[6], item.Audience{}, 20); len(got) != 12 || slices.Contains(got, m[6]) {
		t.Fatalf("fewer than n gives every other movie: %v", got)
	}
}

func TestUpNextAndNeighborsFollowReleaseOrder(t *testing.T) {
	f := setup(t)
	a, b, c := f.movie(t, "Gale A", "2001-01-01", "PG"), f.movie(t, "Gale B", "2002-01-01", "PG"), f.movie(t, "Gale C", "2003-01-01", "PG")
	f.saga(t, 5, c, a, b)
	if next, err := f.r.NextMovie(a, item.Audience{}); err != nil || next == nil || *next != b {
		t.Fatalf("up next: %v %v", next, err)
	}
	if prev, next, err := f.r.MovieNeighbors(b, item.Audience{}); err != nil || prev == nil || *prev != a || next == nil || *next != c {
		t.Fatalf("neighbors: %v %v %v", prev, next, err)
	}
}

// A collection's order reads each movie's shown date and title by its key;
// building every title's shown metadata first costs a whole-library pass.
func TestMovieOrderLooksUpEachMovie(t *testing.T) {
	f := setup(t)
	c := f.saga(t, 1, f.movie(t, "A", "2001-01-01", "G"))
	p := &dbtest.Planner{DBTX: f.d}
	if _, err := collection.New(p).Movies(c.ID, item.Audience{}, -1, 0); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(p.Plans[0], "MATERIALIZE item_shown") {
		t.Error(p.Plans[0])
	}
}

// A collection shows its own TMDB image, else that of its first movie the
// reader may see, in Order.
func TestCollectionArtIsItsOwnElseItsFirstSeenMovies(t *testing.T) {
	f := setup(t)
	kids, grown := f.movie(t, "Paper Kite", "2004-01-01", "G"), f.movie(t, "Iron Kite", "1999-01-01", "R")
	must(t, f.items.SetMetadata(&item.Metadata{ItemID: kids, Status: item.Matched, ContentRating: "G", PosterPath: "/kite.jpg"}))
	must(t, f.items.SetMetadata(&item.Metadata{ItemID: grown, Status: item.Matched, ContentRating: "R", PosterPath: "/iron.jpg",
		BackdropPath: "/iron-wide.jpg"}))
	c := &collection.Collection{TMDBID: 90, Name: "Kites"}
	must(t, f.r.PutTMDB(c))
	must(t, f.r.SetTMDBMovie(kids, &c.ID))
	must(t, f.r.SetTMDBMovie(grown, &c.ID))
	art := func(a item.Audience) item.Art {
		t.Helper()
		v, err := f.r.Seen(c.ID, a)
		must(t, err)
		if got, err := f.r.Art(c.ID, a); err != nil || got != v.Art {
			t.Fatalf("Art %+v %v, the view %+v", got, err, v.Art)
		}
		return v.Art
	}
	if got := art(item.Audience{}); got.Poster != item.ArtURL+"w500/iron.jpg" || got.Backdrop != item.ArtURL+"w1280/iron-wide.jpg" {
		t.Errorf("an adult sees the first movie's: %+v", got)
	}
	if got := art(f.kidPG); got.Poster != item.ArtURL+"w500/kite.jpg" || got.Backdrop != "" {
		t.Errorf("a kid sees the first movie they may: %+v", got)
	}
	c.PosterPath = "/own.jpg"
	must(t, f.r.PutTMDB(c))
	if got := art(f.kidPG); got.Poster != item.ArtURL+"w500/own.jpg" {
		t.Errorf("its own: %+v", got)
	}
}
