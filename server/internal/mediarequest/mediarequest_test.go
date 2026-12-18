package mediarequest_test

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/mediarequest"
	"github.com/rabbitears-media/server/server/internal/uid"
)

type fixture struct {
	r *mediarequest.Repo
	a *account.Repo
}

func open(t *testing.T) fixture {
	t.Helper()
	d := dbtest.Open(t)
	return fixture{mediarequest.New(d), account.New(d)}
}

func (f fixture) adult(t *testing.T, name string) uid.ID {
	t.Helper()
	a := &account.Account{Kind: account.Adult, Email: name + "@example.test", Name: name, PasswordHash: "x"}
	if err := f.a.Create(a, nil); err != nil {
		t.Fatal(err)
	}
	return a.ID
}

func (f fixture) movie(t *testing.T, tmdbID int64, by uid.ID) *mediarequest.Request {
	t.Helper()
	q := &mediarequest.Request{Kind: "movie", TMDBID: tmdbID, Title: fmt.Sprint("Movie ", tmdbID), Status: mediarequest.Pending}
	if err := f.r.Create(q, by); err != nil {
		t.Fatal(err)
	}
	return q
}

func TestCreateStoresSeasonsAndRequester(t *testing.T) {
	f := open(t)
	ann := f.adult(t, "ann")
	tvdb := int64(81189)
	q := &mediarequest.Request{Kind: "show", TMDBID: 1396, TVDBID: &tvdb, Title: "Show", ReleaseDate: "2008-01-20", PosterPath: "/p.jpg",
		Status: mediarequest.Approved, Seasons: []mediarequest.Season{{Number: 2}, {Number: 1}}}
	if err := f.r.Create(q, ann); err != nil {
		t.Fatal(err)
	}
	for name, get := range map[string]func() (*mediarequest.Request, error){
		"Get":     func() (*mediarequest.Request, error) { return f.r.Get(q.ID) },
		"ByTitle": func() (*mediarequest.Request, error) { return f.r.ByTitle("show", 1396) },
	} {
		g, err := get()
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if g.Kind != "show" || g.TMDBID != 1396 || g.TVDBID == nil || *g.TVDBID != tvdb || g.Title != "Show" || g.ReleaseDate != "2008-01-20" ||
			g.PosterPath != "/p.jpg" || g.Status != mediarequest.Approved || g.Reason != "" || g.ImportedAt != nil || g.CreatedAt.IsZero() {
			t.Fatalf("%s: %+v", name, g)
		}
		if len(g.Seasons) != 2 || g.Seasons[0] != (mediarequest.Season{Number: 1}) || g.Seasons[1] != (mediarequest.Season{Number: 2}) {
			t.Fatalf("%s: seasons ascend: %+v", name, g.Seasons)
		}
		if len(g.Requesters) != 1 || g.Requesters[0].AccountID != ann || g.Requesters[0].CreatedAt.IsZero() {
			t.Fatalf("%s: %+v", name, g.Requesters)
		}
	}
	if _, err := f.r.Get(uid.N(404)); !errors.Is(err, db.ErrNotFound) {
		t.Fatal(err)
	}
	if err := f.r.Create(&mediarequest.Request{Kind: "show", TMDBID: 1, Title: "x", Status: mediarequest.Pending,
		Seasons: []mediarequest.Season{{Number: 0}}}, ann); err == nil {
		t.Fatal("season 0 is refused")
	}
	if _, err := f.r.ByTitle("show", 1); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("a failed create leaves nothing: %v", err)
	}
}

func TestCreateDuplicateTitleConflicts(t *testing.T) {
	f := open(t)
	ann := f.adult(t, "ann")
	f.movie(t, 603, ann)
	err := f.r.Create(&mediarequest.Request{Kind: "movie", TMDBID: 603, Title: "Again", Status: mediarequest.Pending}, ann)
	if !errors.Is(err, db.ErrConflict) {
		t.Fatalf("%v", err)
	}
	if err := f.r.Create(&mediarequest.Request{Kind: "show", TMDBID: 603, Title: "Same id, other kind", Status: mediarequest.Pending,
		Seasons: []mediarequest.Season{{Number: 1}}}, ann); err != nil {
		t.Fatalf("a movie and a show may share a TMDB id: %v", err)
	}
	if err := f.r.Create(&mediarequest.Request{Kind: "movie", TMDBID: 9, Title: "x", Status: "bogus"}, ann); err == nil {
		t.Fatal("an unknown status is refused")
	}
}

func TestAddRequesterTwiceIsOne(t *testing.T) {
	f := open(t)
	ann, bob := f.adult(t, "ann"), f.adult(t, "bob")
	q := f.movie(t, 1, ann)
	at := time.Now().Add(time.Hour)
	for range 2 {
		if err := f.r.AddRequester(q.ID, bob, at); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.r.AddRequester(q.ID, ann, at); err != nil {
		t.Fatalf("the first requester again: %v", err)
	}
	g, _ := f.r.Get(q.ID)
	if len(g.Requesters) != 2 || g.Requesters[0].AccountID != ann || g.Requesters[1].AccountID != bob ||
		!g.Requesters[1].CreatedAt.Equal(db.Instant(at)) {
		t.Fatalf("%+v", g.Requesters)
	}
	if err := f.r.AddRequester(q.ID, uid.N(404), at); !errors.Is(err, db.ErrReference) {
		t.Fatalf("an unknown account: %v", err)
	}
}

func TestRemoveRequesterReportsLeft(t *testing.T) {
	f := open(t)
	ann, bob := f.adult(t, "ann"), f.adult(t, "bob")
	q := f.movie(t, 1, ann)
	must(t, f.r.AddRequester(q.ID, bob, time.Now()))
	for _, c := range []struct {
		who  uid.ID
		left int
	}{{ann, 1}, {ann, 1}, {bob, 0}} {
		if left, err := f.r.RemoveRequester(q.ID, c.who); err != nil || left != c.left {
			t.Fatalf("left %d, %v; want %d", left, err, c.left)
		}
	}
	if g, err := f.r.Get(q.ID); err != nil || len(g.Requesters) != 0 {
		t.Fatalf("the request outlives its requesters: %+v %v", g, err)
	}
}

func TestAddSeasonsSkipsExisting(t *testing.T) {
	f := open(t)
	ann := f.adult(t, "ann")
	q := &mediarequest.Request{Kind: "show", TMDBID: 5, Title: "S", Status: mediarequest.Pending,
		Seasons: []mediarequest.Season{{Number: 1}, {Number: 2}}}
	must(t, f.r.Create(q, ann))
	must(t, f.r.SetSeasonAvailable(q.ID, 2))
	if added, err := f.r.AddSeasons(q.ID, []int{2, 3}); err != nil || added != 1 {
		t.Fatalf("added %d, %v", added, err)
	}
	g, _ := f.r.Get(q.ID)
	want := []mediarequest.Season{{Number: 1}, {Number: 2, Available: true}, {Number: 3}}
	if fmt.Sprint(g.Seasons) != fmt.Sprint(want) {
		t.Fatalf("an existing season keeps its flag: %+v", g.Seasons)
	}
	if err := f.r.SetSeasonAvailable(q.ID, 9); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("%v", err)
	}
}

func TestListFiltersByRequesterAndStatus(t *testing.T) {
	f := open(t)
	ann, bob := f.adult(t, "ann"), f.adult(t, "bob")
	var qs [4]*mediarequest.Request
	for i, by := range []uid.ID{ann, bob, ann, bob} {
		qs[i] = f.movie(t, int64(i+1), by)
		time.Sleep(2 * time.Millisecond)
	}
	must(t, f.r.AddRequester(qs[1].ID, ann, time.Now()))
	qs[2].Status, qs[2].Reason = mediarequest.Declined, "no"
	must(t, f.r.Update(qs[2], &ann))
	qs[3].Status = mediarequest.Available
	must(t, f.r.Update(qs[3], nil))
	list := func(filter mediarequest.Filter) (out []uid.ID) {
		t.Helper()
		l, err := f.r.List(filter)
		must(t, err)
		for _, q := range l {
			out = append(out, q.ID)
		}
		return out
	}
	for name, c := range map[string]struct {
		filter mediarequest.Filter
		want   []uid.ID
	}{
		"all, newest first": {mediarequest.Filter{}, []uid.ID{qs[3].ID, qs[2].ID, qs[1].ID, qs[0].ID}},
		"ann's":             {mediarequest.Filter{Requester: &ann}, []uid.ID{qs[2].ID, qs[1].ID, qs[0].ID}},
		"bob's":             {mediarequest.Filter{Requester: &bob}, []uid.ID{qs[3].ID, qs[1].ID}},
		"declined":          {mediarequest.Filter{Status: mediarequest.Declined}, []uid.ID{qs[2].ID}},
		"ann's pending":     {mediarequest.Filter{Requester: &ann, Status: mediarequest.Pending}, []uid.ID{qs[1].ID, qs[0].ID}},
		"open":              {mediarequest.Filter{Open: true}, []uid.ID{qs[1].ID, qs[0].ID}},
		"bob's open":        {mediarequest.Filter{Open: true, Requester: &bob}, []uid.ID{qs[1].ID}},
		"none":              {mediarequest.Filter{Status: mediarequest.Failed}, nil},
	} {
		if got := list(c.filter); fmt.Sprint(got) != fmt.Sprint(c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
	l, _ := f.r.List(mediarequest.Filter{Requester: &bob, Status: mediarequest.Pending})
	if len(l) != 1 || len(l[0].Requesters) != 2 {
		t.Fatalf("a filtered request still lists every requester: %+v", l)
	}
	g, _ := f.r.Get(qs[2].ID)
	if g.Status != mediarequest.Declined || g.Reason != "no" || !g.ModifiedAt.After(g.CreatedAt) {
		t.Fatalf("%+v", g)
	}
	if err := f.r.Update(&mediarequest.Request{ID: uid.N(404), Status: mediarequest.Pending, Title: "x"}, nil); !errors.Is(err, db.ErrNotFound) {
		t.Fatal(err)
	}
}

func TestByTitlesReturnsOnlyThoseRequested(t *testing.T) {
	f := open(t)
	ann := f.adult(t, "ann")
	f.movie(t, 1, ann)
	f.movie(t, 2, ann)
	must(t, f.r.Create(&mediarequest.Request{Kind: "show", TMDBID: 3, Title: "S", Status: mediarequest.Pending,
		Seasons: []mediarequest.Season{{Number: 1}}}, ann))
	got, err := f.r.ByTitles("movie", []int64{2, 3, 4})
	if err != nil || len(got) != 1 || got[0].TMDBID != 2 || len(got[0].Requesters) != 1 {
		t.Fatalf("%+v %v", got, err)
	}
	if got, err := f.r.ByTitles("movie", nil); err != nil || got != nil {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestUpdateWritesScalarsAndClearsOptionals(t *testing.T) {
	f := open(t)
	ann := f.adult(t, "ann")
	q := f.movie(t, 1, ann)
	at := time.Now().UTC().Truncate(time.Millisecond)
	tvdb := int64(7)
	q.Status, q.Reason, q.ExternalRef, q.ImportedAt, q.TVDBID = mediarequest.Failed, "bad", "ref-1", &at, &tvdb
	must(t, f.r.Update(q, &ann))
	g, _ := f.r.Get(q.ID)
	if g.Reason != "bad" || g.ExternalRef != "ref-1" || g.ImportedAt == nil || !g.ImportedAt.Equal(at) || g.TVDBID == nil || *g.TVDBID != 7 {
		t.Fatalf("%+v", g)
	}
	g.Status, g.Reason, g.ExternalRef, g.ImportedAt = mediarequest.Approved, "", "", nil
	must(t, f.r.Update(g, nil))
	g, _ = f.r.Get(q.ID)
	if g.Reason != "" || g.ExternalRef != "" || g.ImportedAt != nil || g.Title != "Movie 1" || g.Kind != "movie" || g.TMDBID != 1 {
		t.Fatalf("%+v", g)
	}
}

func TestDeleteRemovesSeasonsAndRequesters(t *testing.T) {
	f := open(t)
	ann := f.adult(t, "ann")
	q := &mediarequest.Request{Kind: "show", TMDBID: 5, Title: "S", Status: mediarequest.Pending, Seasons: []mediarequest.Season{{Number: 1}}}
	must(t, f.r.Create(q, ann))
	must(t, f.r.Delete(q.ID))
	if err := f.r.Delete(q.ID); !errors.Is(err, db.ErrNotFound) {
		t.Fatal(err)
	}
	if added, err := f.r.AddSeasons(q.ID, []int{1}); added != 0 || !errors.Is(err, db.ErrReference) {
		t.Fatalf("%d %v", added, err)
	}
}

func TestDeletingAccountRemovesRequesterOnly(t *testing.T) {
	d := dbtest.Open(t)
	f := fixture{mediarequest.New(d), account.New(d)}
	ann, bob := f.adult(t, "ann"), f.adult(t, "bob")
	q := f.movie(t, 1, ann)
	must(t, f.r.AddRequester(q.ID, bob, time.Now()))
	must(t, f.a.Delete(ann))
	g, err := f.r.Get(q.ID)
	if err != nil {
		t.Fatalf("the request stays: %v", err)
	}
	if len(g.Requesters) != 1 || g.Requesters[0].AccountID != bob {
		t.Fatalf("the other requester stays: %+v", g.Requesters)
	}
	var by *uid.ID
	must(t, d.QueryRow(`SELECT created_by FROM media_request WHERE id = ?`, q.ID).Scan(&by))
	if by != nil {
		t.Fatalf("created_by is cleared, not the row: %v", by)
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
