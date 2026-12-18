package httpapi_test

import (
	"context"
	"strings"
	"testing"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/tmdb"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// titleSource stands in for TMDB's title details.
type titleSource struct {
	movies, shows map[int64]*tmdb.TitleDetails
}

func (f titleSource) MovieTitle(_ context.Context, id int64) (*tmdb.TitleDetails, error) {
	if t, ok := f.movies[id]; ok {
		return t, nil
	}
	return nil, tmdb.ErrNotFound
}

func (f titleSource) ShowTitle(_ context.Context, id int64) (*tmdb.TitleDetails, error) {
	if t, ok := f.shows[id]; ok {
		return t, nil
	}
	return nil, tmdb.ErrNotFound
}

const (
	duneID  int64 = 100
	heistID int64 = 101
	lostID  int64 = 200
)

// withRequests turns requests on, with a title source of Dune and Heist
// (movies) and Lost (a show of seasons 1 and 2).
func (e *env) withRequests() {
	e.t.Helper()
	e.svc.Sampler = &fakeSampler{}
	srv, _ := fakeTMDB(e.t, "good")
	e.svc.TMDB.Client = tmdb.New(tmdb.Config{BaseURL: srv.URL})
	must(e.t, e.svc.Server.Save("Den"))
	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den", "tmdbKey": "good", "requestsEnabled": true}, nil)
	movie := func(id int64, name string) *tmdb.TitleDetails {
		return &tmdb.TitleDetails{Title: tmdb.Title{Kind: "movie", ID: id, Name: name, ReleaseDate: "2021-10-22", PosterPath: "/" + strings.ToLower(name) + ".jpg"}}
	}
	e.svc.Requests.Titles = titleSource{
		movies: map[int64]*tmdb.TitleDetails{duneID: movie(duneID, "Dune"), heistID: movie(heistID, "Heist")},
		shows: map[int64]*tmdb.TitleDetails{lostID: {Title: tmdb.Title{Kind: "show", ID: lostID, Name: "Lost"}, TVDBID: 81189,
			Seasons: []tmdb.SeasonRef{{Number: 1}, {Number: 2}}}},
	}
}

func (e *env) ask(token string, id int64) api.MediaRequest {
	e.t.Helper()
	var q api.MediaRequest
	e.do("POST", "/requests", token, map[string]any{"kind": "movie", "tmdbId": id}, &q)
	if q.Id == (uid.ID{}) {
		e.t.Fatal("no request made")
	}
	return q
}

// inLibrary puts a movie matched to a TMDB id in the library.
func (e *env) inLibrary(tmdbID int64) {
	e.t.Helper()
	id := e.movie(e.library("movies"), "Dune")
	must(e.t, e.svc.Items.Repo().SetMetadata(&item.Metadata{ItemID: id, Provider: "tmdb", ProviderID: &tmdbID, Status: item.Matched, Title: "Dune"}))
}

func TestRequestsKidForbidden(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	q := e.ask(e.plain.token, duneID)
	kid := e.kidDevice(e.plain, e.kid(e.plain, "Kit").Id)
	path := "/requests/" + itoa(q.Id)
	e.expect(403, "GET", "/requests", kid, nil, nil)
	e.expect(403, "POST", "/requests", kid, map[string]any{"kind": "movie", "tmdbId": heistID}, nil)
	e.expect(403, "GET", path, kid, nil, nil)
	e.expect(403, "PATCH", path, kid, map[string]any{"status": "approved"}, nil)
	raw := e.expect(403, "DELETE", path, kid, nil, nil)
	if errorCode(t, raw) != "forbidden" {
		t.Fatalf("%s", raw)
	}
}

func TestRequestsOff(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	q := e.ask(e.plain.token, duneID)
	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den", "requestsEnabled": false}, nil)
	path := "/requests/" + itoa(q.Id)
	for _, c := range []struct {
		method, path string
		body         any
	}{
		{"GET", "/requests", nil},
		{"POST", "/requests", map[string]any{"kind": "movie", "tmdbId": heistID}},
		{"GET", path, nil},
		{"PATCH", path, map[string]any{"status": "approved"}},
		{"DELETE", path, nil},
	} {
		for _, token := range []string{e.plain.token, e.admin.token} {
			if c.method == "PATCH" && token == e.plain.token {
				continue // refused as a non-admin's before requests matter
			}
			raw := e.expect(403, c.method, c.path, token, c.body, nil)
			if errorCode(t, raw) != "requests_off" {
				t.Fatalf("%s %s: %s", c.method, c.path, raw)
			}
		}
	}
}

func TestCreateRequestCodes(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	var q, again api.MediaRequest
	e.expect(201, "POST", "/requests", e.plain.token, map[string]any{"kind": "movie", "tmdbId": duneID}, &q)
	if q.Status != api.MediaRequestStatusPending || !q.Mine || q.Title != "Dune" || q.Kind != api.TitleKindMovie {
		t.Fatalf("%+v", q)
	}
	e.expect(200, "POST", "/requests", e.admin.token, map[string]any{"kind": "movie", "tmdbId": duneID}, &again)
	if again.Id != q.Id {
		t.Fatalf("one request per title: %v and %v", q.Id, again.Id)
	}

	var show api.MediaRequest
	e.expect(201, "POST", "/requests", e.plain.token, map[string]any{"kind": "show", "tmdbId": lostID, "seasons": []int{1}}, &show)
	if show.TvdbId == nil || *show.TvdbId != 81189 || len(show.Seasons) != 1 || show.Seasons[0].Number != 1 || show.Seasons[0].Available {
		t.Fatalf("%+v", show)
	}
	e.expect(400, "POST", "/requests", e.plain.token, map[string]any{"kind": "show", "tmdbId": lostID}, nil)
	e.expect(400, "POST", "/requests", e.plain.token, map[string]any{"kind": "show", "tmdbId": lostID, "seasons": []int{3}}, nil)
	e.expect(400, "POST", "/requests", e.plain.token, map[string]any{"kind": "movie", "tmdbId": heistID, "seasons": []int{1}}, nil)
	e.expect(404, "POST", "/requests", e.plain.token, map[string]any{"kind": "movie", "tmdbId": 999}, nil)

	e.inLibrary(heistID)
	raw := e.expect(409, "POST", "/requests", e.plain.token, map[string]any{"kind": "movie", "tmdbId": heistID}, nil)
	if errorCode(t, raw) != "in_library" {
		t.Fatalf("%s", raw)
	}

	e.expect(200, "PATCH", "/requests/"+itoa(q.Id), e.admin.token, map[string]any{"status": "declined", "reason": "no"}, nil)
	raw = e.expect(409, "POST", "/requests", e.plain.token, map[string]any{"kind": "movie", "tmdbId": duneID}, nil)
	if errorCode(t, raw) != "request_declined" {
		t.Fatalf("%s", raw)
	}
}

func TestRequestersOnlyForAdmin(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	q := e.ask(e.plain.token, duneID)
	path := "/requests/" + itoa(q.Id)

	var seen api.MediaRequest
	e.expect(200, "GET", path, e.admin.token, nil, &seen)
	if seen.Requesters == nil || len(*seen.Requesters) != 1 || (*seen.Requesters)[0].AccountId != e.plain.account.ID ||
		(*seen.Requesters)[0].Name != e.plain.account.Name || seen.Mine {
		t.Fatalf("an admin reads the requesters, and is not one: %+v", seen)
	}
	e.expect(200, "GET", path, e.plain.token, nil, &seen)
	if seen.Requesters != nil || !seen.Mine {
		t.Fatalf("a requester reads no requesters, and is one: %+v", seen)
	}
	raw := e.expect(200, "GET", "/requests", e.plain.token, nil, nil)
	if strings.Contains(string(raw), "requesters") || strings.Contains(string(raw), e.plain.account.Name) {
		t.Fatalf("a list names no requester to a non-admin: %s", raw)
	}
	var list api.MediaRequestList
	e.expect(200, "GET", "/requests", e.admin.token, nil, &list)
	if len(list.Items) != 1 || list.Items[0].Requesters == nil {
		t.Fatalf("%+v", list)
	}

	// Another adult neither lists nor reads it.
	other := e.adult("other@example.test", false)
	e.expect(404, "GET", path, other.token, nil, nil)
	e.expect(200, "GET", "/requests", other.token, nil, &list)
	if len(list.Items) != 0 {
		t.Fatalf("%+v", list)
	}
}

func TestListRequestsFilters(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	mine := e.ask(e.admin.token, duneID)
	theirs := e.ask(e.plain.token, heistID)
	e.expect(200, "PATCH", "/requests/"+itoa(theirs.Id), e.admin.token, map[string]any{"status": "declined"}, nil)
	ids := func(token, query string) []uid.ID {
		var l api.MediaRequestList
		e.expect(200, "GET", "/requests"+query, token, nil, &l)
		var out []uid.ID
		for _, q := range l.Items {
			out = append(out, q.Id)
		}
		return out
	}
	if got := ids(e.admin.token, ""); len(got) != 2 || got[0] != theirs.Id {
		t.Fatalf("an admin lists every request, newest first: %v", got)
	}
	if got := ids(e.admin.token, "?mine=true"); len(got) != 1 || got[0] != mine.Id {
		t.Fatalf("mine narrows an admin's: %v", got)
	}
	if got := ids(e.admin.token, "?status=declined"); len(got) != 1 || got[0] != theirs.Id {
		t.Fatalf("%v", got)
	}
	e.expect(400, "GET", "/requests?status=bogus", e.admin.token, nil, nil)
}

func TestUpdateRequestNeedsAdmin(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	q := e.ask(e.plain.token, duneID)
	path := "/requests/" + itoa(q.Id)
	e.expect(403, "PATCH", path, e.plain.token, map[string]any{"status": "approved"}, nil)

	var got api.MediaRequest
	e.expect(200, "PATCH", path, e.admin.token, map[string]any{"status": "failed", "reason": "no source", "externalRef": "abc"}, &got)
	if got.Status != api.MediaRequestStatusFailed || got.Reason == nil || *got.Reason != "no source" || got.ExternalRef == nil || *got.ExternalRef != "abc" {
		t.Fatalf("%+v", got)
	}
	e.expect(400, "PATCH", path, e.admin.token, map[string]any{"status": "available"}, nil)
	e.expect(400, "PATCH", path, e.admin.token, map[string]any{"status": "pending"}, nil)
	e.expect(404, "PATCH", "/requests/"+itoa(uid.New()), e.admin.token, map[string]any{"status": "approved"}, nil)
}

func TestDeleteRequest(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	q := e.ask(e.plain.token, duneID)
	path := "/requests/" + itoa(q.Id)
	other := e.adult("other@example.test", false)
	e.expect(404, "DELETE", path, other.token, nil, nil)
	e.expect(204, "DELETE", path, e.plain.token, nil, nil)
	e.expect(404, "GET", path, e.admin.token, nil, nil)
	q = e.ask(e.plain.token, heistID)
	e.expect(204, "DELETE", "/requests/"+itoa(q.Id), e.admin.token, nil, nil)
}

func TestReadKeyCanListNotCreate(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	mine := e.ask(e.admin.token, duneID)
	e.ask(e.plain.token, heistID)
	key := e.key("read", nil).Secret
	var list api.MediaRequestList
	e.expect(200, "GET", "/requests", key, nil, &list)
	if len(list.Items) != 1 || list.Items[0].Id != mine.Id || list.Items[0].Requesters != nil || !list.Items[0].Mine {
		t.Fatalf("a read key lists its account's own, as a non-admin: %+v", list)
	}
	e.expect(403, "POST", "/requests", key, map[string]any{"kind": "movie", "tmdbId": lostID, "seasons": []int{1}}, nil)
}

func TestAdminKeyActsAsAdmin(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	e.ask(e.admin.token, duneID)
	theirs := e.ask(e.plain.token, heistID)
	key := e.key("admin", nil).Secret
	var list api.MediaRequestList
	e.expect(200, "GET", "/requests", key, nil, &list)
	if len(list.Items) != 2 || list.Items[0].Requesters == nil {
		t.Fatalf("an admin key lists every request, with requesters: %+v", list)
	}
	var got api.MediaRequest
	e.expect(200, "PATCH", "/requests/"+itoa(theirs.Id), key, map[string]any{"status": "processing", "externalRef": "ext-1"}, &got)
	if got.Status != api.MediaRequestStatusProcessing || got.ExternalRef == nil || *got.ExternalRef != "ext-1" {
		t.Fatalf("%+v", got)
	}
	// A write key is no admin's: it acts as the account, not with its powers.
	write := e.key("write", nil).Secret
	e.expect(403, "PATCH", "/requests/"+itoa(theirs.Id), write, map[string]any{"status": "approved"}, nil)
	e.expect(200, "GET", "/requests", write, nil, &list)
	if len(list.Items) != 1 || list.Items[0].Requesters != nil {
		t.Fatalf("a write key lists its account's own: %+v", list)
	}
}

func TestPosterUrlIsArtworkAddress(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	q := e.ask(e.plain.token, duneID)
	if q.PosterUrl == nil || *q.PosterUrl != item.ArtURL+"w500/dune.jpg" {
		t.Fatalf("%v", q.PosterUrl)
	}
	if q.ReleaseDate == nil || *q.ReleaseDate != "2021-10-22" {
		t.Fatalf("%v", q.ReleaseDate)
	}
}

func TestRequestEventsReachNoProfile(t *testing.T) {
	e := newEnv(t)
	e.quiet()
	e.withRequests()
	plain, admin := e.cursor(e.plain.token), e.cursor(e.admin.token)
	q := e.ask(e.plain.token, duneID)
	// The one requester withdraws from an approved request, which then
	// has none, and an admin moves it on.
	e.expect(200, "PATCH", "/requests/"+itoa(q.Id), e.admin.token, map[string]any{"status": "approved"}, nil)
	e.expect(204, "DELETE", "/requests/"+itoa(q.Id), e.plain.token, nil, nil)
	e.expect(200, "PATCH", "/requests/"+itoa(q.Id), e.admin.token, map[string]any{"status": "processing"}, nil)

	if got := e.heard(e.plain.token, &plain, "&kinds=request"); len(got) != 0 {
		t.Fatalf("a profile hears no request event: %+v", got)
	}
	if got := e.heard(e.admin.token, &admin); len(got) != 0 {
		t.Fatalf("an admin not naming the kind does not hear it: %+v", got)
	}
	admin = e.cursor(e.admin.token)
	e.expect(200, "PATCH", "/requests/"+itoa(q.Id), e.admin.token, map[string]any{"status": "failed"}, nil)
	got := e.heard(e.admin.token, &admin, "&kinds=request")
	if len(got) != 1 || !is(got[0], api.EventKindRequest, "failed") || got[0].RequestId == nil || *got[0].RequestId != q.Id {
		t.Fatalf("%+v", got)
	}
}

// An admin's device switched to another adult acts as that adult, as every
// admin operation's guard does: not an admin, so the request starts pending
// and no requester is named.
func TestSwitchedAdminDeviceRequestsAsAdmin(t *testing.T) {
	e := newEnv(t)
	e.withRequests()
	cy := e.member(e.admin, "Cy", "cy@example.test")
	tablet, _ := e.secondDevice(e.admin, "Tablet", "web")
	e.expect(204, "POST", "/profiles/"+itoa(cy.account.ID)+"/unlock", tablet, map[string]any{}, nil)
	var q api.MediaRequest
	e.expect(201, "POST", "/requests", tablet, map[string]any{"kind": "movie", "tmdbId": duneID}, &q)
	if q.Status != api.MediaRequestStatusApproved || !q.Mine || q.Requesters == nil || (*q.Requesters)[0].AccountId != cy.account.ID {
		t.Fatalf("%+v", q)
	}
	// updateRequest keeps the admin guard every admin operation has.
	e.expect(403, "PATCH", "/requests/"+itoa(q.Id), tablet, map[string]any{"status": "approved"}, nil)
	var got api.MediaRequest
	e.expect(200, "GET", "/requests/"+itoa(q.Id), e.admin.token, nil, &got)
	if got.Requesters == nil || (*got.Requesters)[0].AccountId != cy.account.ID {
		t.Fatalf("the admin's own device reads the requesters: %+v", got)
	}
}
