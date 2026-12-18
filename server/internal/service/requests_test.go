package service_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/db/seed"
	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/library"
	"github.com/rabbitears-media/server/server/internal/live"
	"github.com/rabbitears-media/server/server/internal/mediarequest"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/tmdb"
	"github.com/rabbitears-media/server/server/internal/uid"
)

type fakeSettings struct{ on, auto bool }

func (f *fakeSettings) RequestsOn() bool  { return f.on }
func (f *fakeSettings) AutoApprove() bool { return f.auto }

// fakeTitles stands in for TMDB: titles by id, and a switch that breaks it.
type fakeTitles struct {
	mu     sync.Mutex
	movies map[int64]*tmdb.TitleDetails
	shows  map[int64]*tmdb.TitleDetails
	down   bool
	// gate, when set, holds every movie lookup until all its callers are in.
	gate func()
}

func (f *fakeTitles) get(m map[int64]*tmdb.TitleDetails, id int64) (*tmdb.TitleDetails, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.down {
		return nil, tmdb.ErrUnavailable
	}
	if t, ok := m[id]; ok {
		c := *t
		return &c, nil
	}
	return nil, tmdb.ErrNotFound
}

func (f *fakeTitles) MovieTitle(_ context.Context, id int64) (*tmdb.TitleDetails, error) {
	if f.gate != nil {
		f.gate()
	}
	return f.get(f.movies, id)
}

func (f *fakeTitles) ShowTitle(_ context.Context, id int64) (*tmdb.TitleDetails, error) {
	return f.get(f.shows, id)
}

const (
	dune int64 = 100 // a movie
	lost int64 = 200 // a show of seasons 1 to 3, TVDB id 81189
	bare int64 = 300 // a show TMDB has no TVDB id for
)

type reqEnv struct {
	t       *testing.T
	d       *sql.DB
	s       *service.RequestService
	set     *fakeSettings
	titles  *fakeTitles
	hub     *live.Hub
	admin   service.Caller
	ann, bo service.Caller // two adults, neither an admin
	kid     service.Caller
	lib     *library.Library
}

func newReqEnv(t *testing.T) *reqEnv {
	t.Helper()
	d := dbtest.Open(t)
	e := &reqEnv{t: t, d: d, set: &fakeSettings{on: true}, hub: live.NewHub(64)}
	e.titles = &fakeTitles{
		movies: map[int64]*tmdb.TitleDetails{dune: {Title: tmdb.Title{Kind: "movie", ID: dune, Name: "Dune", ReleaseDate: "2021-10-22", PosterPath: "/dune.jpg"}}},
		shows: map[int64]*tmdb.TitleDetails{
			lost: {Title: tmdb.Title{Kind: "show", ID: lost, Name: "Lost"}, TVDBID: 81189,
				Seasons: []tmdb.SeasonRef{{Number: 1}, {Number: 2}, {Number: 3}}},
			bare: {Title: tmdb.Title{Kind: "show", ID: bare, Name: "Bare"}, Seasons: []tmdb.SeasonRef{{Number: 1}}},
		},
	}
	e.s = service.NewRequestService(d, e.set)
	e.s.Titles, e.s.Events = e.titles, e.hub
	e.admin = service.Caller{Profile: seed.Adult(t, d, "root@example.test"), Admin: true}
	e.ann = service.Caller{Profile: seed.Adult(t, d, "ann@example.test")}
	e.bo = service.Caller{Profile: seed.Adult(t, d, "bo@example.test")}
	e.kid = service.Caller{Profile: &account.Account{ID: uid.New(), Kind: account.Kid, Name: "Kit"}}
	e.lib = seed.Library(t, d, library.Movies)
	return e
}

func (e *reqEnv) create(who service.Caller, kind string, id int64, seasons ...int) *mediarequest.Request {
	e.t.Helper()
	q, _, err := e.s.Create(e.t.Context(), who, kind, id, seasons)
	if err != nil {
		e.t.Fatal(err)
	}
	return q
}

// matched adds a library movie matched to a TMDB id.
func (e *reqEnv) matched(it *item.Item, tmdbID int64) {
	e.t.Helper()
	seed.Must(e.t, item.New(e.d).Create(it))
	seed.Must(e.t, item.New(e.d).SetMetadata(&item.Metadata{ItemID: it.ID, Provider: "tmdb", ProviderID: &tmdbID, Status: item.Matched, Title: it.ParsedTitle}))
}

func (e *reqEnv) libraryMovie(tmdbID int64) *item.Item {
	e.t.Helper()
	it := &item.Item{LibraryID: e.lib.ID, Kind: item.Movie, ParsedTitle: "Dune"}
	e.matched(it, tmdbID)
	return it
}

// libraryShow adds a matched show with an episode in each of seasons.
func (e *reqEnv) libraryShow(tmdbID int64, seasons ...int) {
	e.t.Helper()
	show := &item.Item{LibraryID: e.lib.ID, Kind: item.Show, ParsedTitle: "Lost"}
	e.matched(show, tmdbID)
	for _, n := range seasons {
		se := &item.Item{LibraryID: e.lib.ID, ParentID: &show.ID, Kind: item.Season, ParsedTitle: "Lost", SeasonNumber: &n}
		seed.Must(e.t, item.New(e.d).Create(se))
		ep := &item.Item{LibraryID: e.lib.ID, ParentID: &se.ID, Kind: item.Episode, ParsedTitle: "Lost", SeasonNumber: &n, EpisodeNumber: new(1)}
		seed.Must(e.t, item.New(e.d).Create(ep))
	}
}

func (e *reqEnv) events(since string) []live.Event {
	evs, _, _, _ := e.hub.Since(since)
	return evs
}

func requesterIDs(q *mediarequest.Request) []uid.ID {
	var ids []uid.ID
	for _, r := range q.Requesters {
		ids = append(ids, r.AccountID)
	}
	return ids
}

func seasonNumbers(q *mediarequest.Request) []int {
	var ns []int
	for _, v := range q.Seasons {
		ns = append(ns, v.Number)
	}
	return ns
}

func TestCreateByAdminIsApproved(t *testing.T) {
	e := newReqEnv(t)
	q, created, err := e.s.Create(t.Context(), e.admin, "movie", dune, nil)
	if err != nil || !created || q.Status != mediarequest.Approved {
		t.Fatalf("%+v %v %v", q, created, err)
	}
	if q.Title != "Dune" || q.ReleaseDate != "2021-10-22" || q.PosterPath != "/dune.jpg" || q.TVDBID != nil {
		t.Errorf("TMDB's fields not kept: %+v", q)
	}
}

func TestCreateByAdultIsPending(t *testing.T) {
	e := newReqEnv(t)
	q, created, err := e.s.Create(t.Context(), e.ann, "movie", dune, nil)
	if err != nil || !created || q.Status != mediarequest.Pending {
		t.Fatalf("%+v %v %v", q, created, err)
	}
}

func TestCreateAutoApproved(t *testing.T) {
	e := newReqEnv(t)
	e.set.auto = true
	at := e.hub.Cursor()
	q := e.create(e.ann, "movie", dune)
	if q.Status != mediarequest.Approved {
		t.Fatalf("status %q", q.Status)
	}
	if evs := e.events(at); len(evs) != 1 || evs[0].Kind != live.Request || evs[0].Change != mediarequest.Approved {
		t.Errorf("events %+v", evs)
	}
	e.set.auto = false
	show := e.create(e.bo, "show", lost, 1)
	if show.Status != mediarequest.Pending {
		t.Fatalf("auto-approve off: %q", show.Status)
	}
	if _, err := e.s.Update(t.Context(), e.admin, show.ID, service.RequestUpdate{Status: new(mediarequest.Processing)}); err != nil {
		t.Fatal(err)
	}
	e.set.auto = true
	got := e.create(e.ann, "show", lost, 2)
	if got.ID != show.ID || got.Status != mediarequest.Approved {
		t.Errorf("a non-admin adding seasons under auto-approve: %q", got.Status)
	}
}

func TestAutoApproveLeavesPending(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "movie", dune)
	e.set.auto = true
	got, err := e.s.Get(e.admin, q.ID)
	if err != nil || got.Status != mediarequest.Pending {
		t.Fatalf("%+v %v", got, err)
	}
	if _, err := e.s.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got, _ := e.s.Get(e.admin, q.ID); got.Status != mediarequest.Pending {
		t.Errorf("status %q after reconcile", got.Status)
	}
}

func TestCreateShowNeedsValidSeasons(t *testing.T) {
	e := newReqEnv(t)
	for name, seasons := range map[string][]int{"none": nil, "specials": {0}, "unlisted": {4}, "one unlisted": {1, 9}} {
		var bad *service.InvalidError
		if _, _, err := e.s.Create(t.Context(), e.ann, "show", lost, seasons); !errors.As(err, &bad) || bad.Field != "seasons" {
			t.Errorf("%s: %v", name, err)
		}
	}
	var bad *service.InvalidError
	if _, _, err := e.s.Create(t.Context(), e.ann, "movie", dune, []int{1}); !errors.As(err, &bad) {
		t.Errorf("a movie with seasons: %v", err)
	}
	if _, _, err := e.s.Create(t.Context(), e.ann, "show", lost, []int{3, 1, 3}); err != nil {
		t.Errorf("repeats are one season: %v", err)
	}
}

func TestCreateMovieAvailable(t *testing.T) {
	e := newReqEnv(t)
	e.libraryMovie(dune)
	if _, _, err := e.s.Create(t.Context(), e.ann, "movie", dune, nil); !errors.Is(err, service.ErrAvailable) {
		t.Fatal(err)
	}
}

func TestCreateShowDropsLibrarySeasons(t *testing.T) {
	e := newReqEnv(t)
	e.libraryShow(lost, 1)
	q := e.create(e.ann, "show", lost, 1, 2)
	if got := seasonNumbers(q); len(got) != 1 || got[0] != 2 {
		t.Errorf("seasons %v", got)
	}
	e2 := newReqEnv(t)
	e2.libraryShow(lost, 1)
	if _, _, err := e2.s.Create(t.Context(), e2.ann, "show", lost, []int{1}); !errors.Is(err, service.ErrAvailable) {
		t.Errorf("%v", err)
	}
}

func TestCreateJoinsExisting(t *testing.T) {
	e := newReqEnv(t)
	first := e.create(e.ann, "movie", dune)
	q, created, err := e.s.Create(t.Context(), e.bo, "movie", dune, nil)
	if err != nil || created || q.ID != first.ID || q.Status != mediarequest.Pending || len(q.Requesters) != 2 {
		t.Fatalf("%+v %v %v", q, created, err)
	}
	again, created, err := e.s.Create(t.Context(), e.bo, "movie", dune, nil)
	if err != nil || created || len(again.Requesters) != 2 {
		t.Errorf("asking twice: %+v %v %v", again, created, err)
	}
}

func TestCreateConcurrentSameTitle(t *testing.T) {
	e := newReqEnv(t)
	const n = 16
	var wg, all sync.WaitGroup
	all.Add(n)
	e.titles.gate = func() { all.Done(); all.Wait() }
	errs := make([]error, n)
	createdN := make([]bool, n)
	for i := range n {
		who := service.Caller{Profile: seed.Adult(t, e.d, fmt.Sprintf("u%d@example.test", i))}
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, createdN[i], errs[i] = e.s.Create(context.Background(), who, "movie", dune, nil)
		}()
	}
	wg.Wait()
	made := 0
	for i := range n {
		if errs[i] != nil {
			t.Fatalf("caller %d: %v", i, errs[i])
		}
		if createdN[i] {
			made++
		}
	}
	qs, err := e.s.List(e.admin, "", false)
	if err != nil || made != 1 || len(qs) != 1 || len(qs[0].Requesters) != n {
		t.Fatalf("%d created, %+v %v", made, qs, err)
	}
}

func TestCreateOnDeclined(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "movie", dune)
	if _, err := e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Status: new(mediarequest.Declined)}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.s.Create(t.Context(), e.bo, "movie", dune, nil); !errors.Is(err, service.ErrRequestDeclined) {
		t.Fatal(err)
	}
}

func TestCreateReopensAvailableMovie(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "movie", dune)
	m := e.libraryMovie(dune)
	if _, err := e.s.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got, _ := e.s.Get(e.admin, q.ID); got.Status != mediarequest.Available {
		t.Fatalf("status %q", got.Status)
	}
	if err := item.New(e.d).Delete(m.ID); err != nil {
		t.Fatal(err)
	}
	got, created, err := e.s.Create(t.Context(), e.bo, "movie", dune, nil)
	if err != nil || created || got.Status != mediarequest.Pending || got.Reason != "" || got.ImportedAt != nil {
		t.Fatalf("%+v %v %v", got, created, err)
	}
}

func TestCreateAddingSeasonsResetsStatus(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "show", lost, 1)
	set := func(status string) {
		t.Helper()
		if _, err := e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Status: &status, ImportedAt: new(time.Now())}); err != nil {
			t.Fatal(err)
		}
	}
	set(mediarequest.Processing)
	got := e.create(e.bo, "show", lost, 2)
	if got.Status != mediarequest.Pending || got.ImportedAt != nil || len(got.Seasons) != 2 {
		t.Errorf("non-admin: %+v", got)
	}
	set(mediarequest.Processing)
	if got := e.create(e.admin, "show", lost, 3); got.Status != mediarequest.Approved || got.ImportedAt != nil {
		t.Errorf("admin: %+v", got)
	}
	set(mediarequest.Processing)
	if got := e.create(e.bo, "show", lost, 3); got.Status != mediarequest.Processing {
		t.Errorf("no new season keeps the status: %q", got.Status)
	}
}

func TestCreateShowWithoutTVDB(t *testing.T) {
	e := newReqEnv(t)
	if q := e.create(e.ann, "show", bare, 1); q.TVDBID != nil {
		t.Errorf("tvdb %v", *q.TVDBID)
	}
	if q := e.create(e.ann, "show", lost, 1); q.TVDBID == nil || *q.TVDBID != 81189 {
		t.Errorf("tvdb %v", q.TVDBID)
	}
}

func TestCreateWhenOff(t *testing.T) {
	e := newReqEnv(t)
	e.set.on = false
	if _, _, err := e.s.Create(t.Context(), e.ann, "movie", dune, nil); !errors.Is(err, service.ErrRequestsOff) {
		t.Fatal(err)
	}
	if _, err := e.s.List(e.admin, "", false); !errors.Is(err, service.ErrRequestsOff) {
		t.Errorf("list: %v", err)
	}
}

func TestUpdateRefusesServerStatuses(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "movie", dune)
	for _, st := range []string{mediarequest.Pending, mediarequest.Available, "bogus"} {
		var bad *service.InvalidError
		if _, err := e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Status: &st}); !errors.As(err, &bad) {
			t.Errorf("%s: %v", st, err)
		}
	}
	if _, err := e.s.Update(t.Context(), e.ann, q.ID, service.RequestUpdate{Status: new(mediarequest.Approved)}); !errors.Is(err, service.ErrNotAllowed) {
		t.Errorf("a non-admin: %v", err)
	}
}

func TestUpdateKeepsReasonOnlyForDeclinedAndFailed(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "movie", dune)
	got, err := e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Status: new(mediarequest.Failed), Reason: new("no source"), ImportedAt: new(time.Now())})
	if err != nil || got.Reason != "no source" || got.ImportedAt == nil {
		t.Fatalf("%+v %v", got, err)
	}
	got, err = e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Status: new(mediarequest.Approved)})
	if err != nil || got.Reason != "" || got.ImportedAt != nil {
		t.Fatalf("%+v %v", got, err)
	}
	var bad *service.InvalidError
	long := string(make([]rune, 501))
	if _, err := e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Reason: &long}); !errors.As(err, &bad) {
		t.Errorf("a long reason: %v", err)
	}
}

func TestUpdateApprovedLooksUpMissingTVDB(t *testing.T) {
	e := newReqEnv(t)
	want := e.titles.shows[bare].TVDBID
	q := e.create(e.ann, "show", bare, 1)
	e.titles.shows[bare].TVDBID = 555
	got, err := e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Status: new(mediarequest.Approved)})
	if err != nil || got.TVDBID == nil || *got.TVDBID != 555 {
		t.Fatalf("%+v %v", got, err)
	}
	_ = want

	e2 := newReqEnv(t)
	q = e2.create(e2.ann, "show", bare, 1)
	e2.titles.shows[bare].TVDBID = 555
	e2.titles.down = true
	got, err = e2.s.Update(t.Context(), e2.admin, q.ID, service.RequestUpdate{Status: new(mediarequest.Approved)})
	if err != nil || got.Status != mediarequest.Approved || got.TVDBID != nil {
		t.Fatalf("a failed lookup: %+v %v", got, err)
	}
}

func TestDeleteByRequesterWithdraws(t *testing.T) {
	e := newReqEnv(t)
	gone := func(id uid.ID) bool { _, err := e.s.Get(e.admin, id); return errors.Is(err, db.ErrNotFound) }

	pending := e.create(e.ann, "movie", dune)
	if err := e.s.Delete(e.ann, pending.ID); err != nil || !gone(pending.ID) {
		t.Errorf("last requester of a pending request: %v", err)
	}

	approved := e.create(e.admin, "movie", dune)
	if err := e.s.Delete(e.admin, approved.ID); err != nil || !gone(approved.ID) {
		t.Errorf("admin: %v", err)
	}
	approved = e.create(e.admin, "movie", dune)
	if _, _, err := e.s.Create(t.Context(), e.ann, "movie", dune, nil); err != nil {
		t.Fatal(err)
	}
	if err := e.s.Delete(e.ann, approved.ID); err != nil {
		t.Fatal(err)
	}
	if err := e.s.Delete(e.admin, approved.ID); err != nil {
		t.Fatal(err)
	}

	show := e.create(e.ann, "show", lost, 1)
	e.create(e.bo, "show", lost, 1)
	if err := e.s.Delete(e.ann, show.ID); err != nil {
		t.Fatal(err)
	}
	got, err := e.s.Get(e.admin, show.ID)
	if err != nil || len(got.Requesters) != 1 || got.Requesters[0].AccountID != e.bo.Profile.ID {
		t.Errorf("one of two: %+v %v", got, err)
	}

	appr := e.create(e.admin, "show", bare, 1) // approved, admin the only requester
	if _, err := e.s.Update(t.Context(), e.admin, appr.ID, service.RequestUpdate{Status: new(mediarequest.Approved)}); err != nil {
		t.Fatal(err)
	}
	other := e.create(e.ann, "movie", dune)
	if _, err := e.s.Update(t.Context(), e.admin, other.ID, service.RequestUpdate{Status: new(mediarequest.Approved)}); err != nil {
		t.Fatal(err)
	}
	if err := e.s.Delete(e.ann, other.ID); err != nil {
		t.Fatal(err)
	}
	got, err = e.s.Get(e.admin, other.ID)
	if err != nil || len(got.Requesters) != 0 || got.Status != mediarequest.Approved {
		t.Errorf("last requester of an approved request: %+v %v", got, err)
	}
}

func TestDeleteByStranger(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "movie", dune)
	if err := e.s.Delete(e.bo, q.ID); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("%v", err)
	}
	if _, err := e.s.Get(e.bo, q.ID); !errors.Is(err, db.ErrNotFound) {
		t.Errorf("get: %v", err)
	}
	if _, err := e.s.Get(e.admin, q.ID); err != nil {
		t.Errorf("the request must remain: %v", err)
	}
}

func TestListScopesToCaller(t *testing.T) {
	e := newReqEnv(t)
	e.create(e.ann, "movie", dune)
	e.create(e.bo, "show", lost, 1)
	e.create(e.admin, "show", bare, 1)
	count := func(who service.Caller, status string, mine bool) int {
		t.Helper()
		qs, err := e.s.List(who, status, mine)
		if err != nil {
			t.Fatal(err)
		}
		return len(qs)
	}
	if n := count(e.ann, "", false); n != 1 {
		t.Errorf("non-admin sees %d", n)
	}
	if n := count(e.ann, "", true); n != 1 {
		t.Errorf("non-admin with mine sees %d", n)
	}
	if n := count(e.admin, "", false); n != 3 {
		t.Errorf("admin sees %d", n)
	}
	if n := count(e.admin, "", true); n != 1 {
		t.Errorf("admin with mine sees %d", n)
	}
	if n := count(e.admin, mediarequest.Approved, false); n != 1 {
		t.Errorf("admin filtered by status sees %d", n)
	}
	if n := count(e.ann, mediarequest.Approved, false); n != 0 {
		t.Errorf("non-admin filtered by status sees %d", n)
	}
}

func TestReconcileMovie(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "movie", dune)
	at := e.hub.Cursor()
	if msg, err := e.s.Reconcile(t.Context()); err != nil || msg != "0 requests now available" {
		t.Fatalf("%q %v", msg, err)
	}
	e.libraryMovie(dune)
	msg, err := e.s.Reconcile(t.Context())
	if err != nil || msg != "1 requests now available" {
		t.Fatalf("%q %v", msg, err)
	}
	if got, _ := e.s.Get(e.admin, q.ID); got.Status != mediarequest.Available {
		t.Errorf("status %q", got.Status)
	}
	if evs := e.events(at); len(evs) != 1 || evs[0].Change != mediarequest.Available {
		t.Errorf("events %+v", evs)
	}
}

func TestReconcileShowSeasons(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "show", lost, 1, 2)
	e.libraryShow(lost, 1)
	if _, err := e.s.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	got, _ := e.s.Get(e.admin, q.ID)
	if got.Status != mediarequest.Pending || !got.Seasons[0].Available || got.Seasons[1].Available {
		t.Fatalf("season 1 only: %+v", got)
	}
	// Season 2 arrives under the same show.
	var showID uid.ID
	seed.Must(t, e.d.QueryRow(`SELECT id FROM item WHERE kind = 'show'`).Scan(&showID))
	se := &item.Item{LibraryID: e.lib.ID, ParentID: &showID, Kind: item.Season, ParsedTitle: "Lost", SeasonNumber: new(2)}
	seed.Must(t, item.New(e.d).Create(se))
	seed.Must(t, item.New(e.d).Create(&item.Item{LibraryID: e.lib.ID, ParentID: &se.ID, Kind: item.Episode, ParsedTitle: "Lost", SeasonNumber: new(2), EpisodeNumber: new(1)}))
	if _, err := e.s.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got, _ := e.s.Get(e.admin, q.ID); got.Status != mediarequest.Available {
		t.Errorf("both seasons: %q", got.Status)
	}
}

func TestReconcileSkipsDeclined(t *testing.T) {
	e := newReqEnv(t)
	q := e.create(e.ann, "movie", dune)
	if _, err := e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Status: new(mediarequest.Declined)}); err != nil {
		t.Fatal(err)
	}
	e.libraryMovie(dune)
	if msg, err := e.s.Reconcile(t.Context()); err != nil || msg != "0 requests now available" {
		t.Fatalf("%q %v", msg, err)
	}
	if got, _ := e.s.Get(e.admin, q.ID); got.Status != mediarequest.Declined {
		t.Errorf("status %q", got.Status)
	}
}

func TestStatusPublishesEvent(t *testing.T) {
	e := newReqEnv(t)
	at := e.hub.Cursor()
	q := e.create(e.ann, "movie", dune)
	for _, st := range []string{mediarequest.Declined, mediarequest.Approved, mediarequest.Approved, mediarequest.Processing, mediarequest.Failed} {
		if _, err := e.s.Update(t.Context(), e.admin, q.ID, service.RequestUpdate{Status: &st}); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{"pending", "declined", "approved", "processing", "failed"} // approved twice is one change
	evs := e.events(at)
	if len(evs) != len(want) {
		t.Fatalf("%d events, want %d: %+v", len(evs), len(want), evs)
	}
	for i, ev := range evs {
		if ev.Kind != "request" || ev.Change != want[i] || ev.RequestID == nil || *ev.RequestID != q.ID || len(ev.AccountIDs) != 0 || ev.HouseholdID != nil {
			t.Errorf("event %d: %+v", i, ev)
		}
	}
}

func TestCreateUsesActiveProfile(t *testing.T) {
	e := newReqEnv(t)
	// An admin's device switched to Ann's profile acts as Ann: not an admin.
	q := e.create(e.ann, "movie", dune)
	if ids := requesterIDs(q); len(ids) != 1 || ids[0] != e.ann.Profile.ID || q.Status != mediarequest.Pending {
		t.Errorf("%+v", q)
	}
	// Switched to another adult who is an admin.
	other := service.Caller{Profile: e.bo.Profile, Admin: true}
	q = e.create(other, "show", bare, 1)
	if ids := requesterIDs(q); len(ids) != 1 || ids[0] != e.bo.Profile.ID || q.Status != mediarequest.Approved {
		t.Errorf("%+v", q)
	}
	if _, _, err := e.s.Create(t.Context(), e.kid, "movie", dune, nil); !errors.Is(err, service.ErrNotAllowed) {
		t.Errorf("a kid: %v", err)
	}
}

func TestStatuses(t *testing.T) {
	e := newReqEnv(t)
	e.libraryMovie(dune)
	e.create(e.ann, "show", lost, 1)
	e.create(e.bo, "show", bare, 1)
	got, err := e.s.Statuses(e.ann.Profile.ID, []service.TitleRef{{"movie", dune}, {"show", lost}, {"show", bare}, {"movie", 999}})
	if err != nil {
		t.Fatal(err)
	}
	if st := got[service.TitleRef{"movie", dune}]; st.ItemID == nil || st.Request != nil || st.Mine {
		t.Errorf("in library: %+v", st)
	}
	if st := got[service.TitleRef{"show", lost}]; st.ItemID != nil || st.Request == nil || !st.Mine {
		t.Errorf("mine: %+v", st)
	}
	if st := got[service.TitleRef{"show", bare}]; st.Request == nil || st.Mine {
		t.Errorf("someone else's: %+v", st)
	}
	if st, ok := got[service.TitleRef{"movie", 999}]; !ok || st.ItemID != nil || st.Request != nil {
		t.Errorf("neither: %+v %v", st, ok)
	}
}

func TestServicesWireRequests(t *testing.T) {
	s := service.New(dbtest.Open(t))
	if s.Requests == nil || s.Items.DiscoverOn == nil {
		t.Fatal(fmt.Sprint("not wired: ", s.Requests, s.Items.DiscoverOn != nil))
	}
	if s.Items.DiscoverOn() {
		t.Error("discovery art is on with requests off")
	}
}
