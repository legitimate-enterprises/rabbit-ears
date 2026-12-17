package httpapi_test

import (
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/uid"
	"github.com/rabbitears-media/server/server/internal/watchstate"
)

// pair is two adults of one household on their own devices, Helga first
// (the household owner) and Joan, with a movie to watch together.
type pair struct {
	e           *env
	helga, joan string
	lib, movie  uid.ID
	move        func(time.Duration)
}

func newPair(t *testing.T) pair {
	e := newEnv(t)
	now := time.Now().UTC().Truncate(time.Second)
	e.svc.Together.Now = func() time.Time { return now }
	joan := e.householdAdult(e.plain, "Joan", "joan@example.test")
	lib := e.library("movies")
	return pair{e, e.plain.token, joan.Token, lib, e.movie(lib, "Heat"), func(d time.Duration) { now = now.Add(d) }}
}

func (p pair) open(token string, item uid.ID) api.WatchTogether {
	p.e.t.Helper()
	var w api.WatchTogether
	p.e.expect(201, "POST", "/watch-together", token, map[string]any{"itemId": item}, &w)
	return w
}

func (p pair) poll(token string, w api.WatchTogether) api.WatchTogether {
	p.e.t.Helper()
	var got api.WatchTogether
	p.e.expect(200, "GET", togetherPath(w), token, nil, &got)
	return got
}

func (p pair) state(want int, token string, w api.WatchTogether, playing bool, pos int64) api.WatchTogether {
	p.e.t.Helper()
	var got api.WatchTogether
	p.e.expect(want, "PUT", togetherPath(w)+"/state", token, map[string]any{"playing": playing, "positionMs": pos}, &got)
	return got
}

func (p pair) list(token string, item ...uid.ID) []api.WatchTogether {
	p.e.t.Helper()
	var page api.WatchTogetherPage
	path := "/watch-together"
	if len(item) > 0 {
		path += "?itemId=" + itoa(item[0])
	}
	p.e.expect(200, "GET", path, token, nil, &page)
	return page.Items
}

func togetherPath(w api.WatchTogether) string { return "/watch-together/" + itoa(w.Id) }

// leave takes the caller's device out (self) or ends it for all (everyone);
// an empty scope sends none.
func (p pair) leave(want int, token string, w api.WatchTogether, scope string) {
	p.e.t.Helper()
	path := togetherPath(w)
	if scope != "" {
		path += "?scope=" + scope
	}
	p.e.expect(want, "DELETE", path, token, nil, nil)
}

// names is each member's name, earliest first.
func names(w api.WatchTogether) []string {
	var out []string
	for _, m := range w.Members {
		out = append(out, m.Name)
	}
	return out
}

func TestWatchTogetherTwoClients(t *testing.T) {
	p := newPair(t)
	e := p.e
	w := p.open(p.helga, p.movie)
	// role, joinBy and joinMsLeft are deprecated, kept for older clients.
	if w.Status != api.WatchTogetherStatusWaiting || w.ItemId != p.movie || w.Kind != api.VideoTitleKindMovie || w.Title != "Heat" ||
		w.Started || len(w.Members) != 1 || w.Members[0].Role != api.Host ||
		w.Members[0].AccountId != e.plain.account.ID || w.Members[0].DeviceName != "Laptop" || w.Members[0].Platform != api.PlatformWeb ||
		!w.Members[0].Present || w.JoinMsLeft != 300_000 || w.Playing || w.PositionMs != 0 || w.Version != 1 ||
		!w.JoinBy.Equal(w.OpenedAt.Add(5*time.Minute)) || w.EndedAt != nil || w.EndedById != nil {
		t.Fatalf("opened %+v", w)
	}
	if w.CreatedBy == nil || *w.CreatedBy != e.plain.account.ID || w.ModifiedBy == nil || *w.ModifiedBy != e.plain.account.ID {
		t.Fatalf("opened by Helga: created by %v, modified by %v", w.CreatedBy, w.ModifiedBy)
	}
	e.expect(409, "POST", togetherPath(w)+"/join", p.helga, nil, nil)

	p.move(48 * time.Second)
	got := p.list(p.joan, p.movie)
	if len(got) != 1 || got[0].Id != w.Id || got[0].Title != "Heat" || got[0].Members[0].Name != e.plain.account.Name {
		t.Fatalf("Join Helga: %+v", got)
	}
	if other := p.list(p.joan, e.movie(p.lib, "Ran")); len(other) != 0 {
		t.Fatalf("another title lists none: %+v", other)
	}
	if g := p.poll(p.joan, w); len(g.Members) != 1 || g.Version != 1 {
		t.Fatalf("a household adult reads it before joining: %+v", g)
	}

	var joined api.WatchTogether
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, &joined)
	if joined.Status != api.WatchTogetherStatusJoined || len(joined.Members) != 2 || joined.Members[1].Role != api.Guest || joined.Members[1].Name != "Joan" ||
		joined.Version != 2 || joined.JoinMsLeft != 0 || joined.Started {
		t.Fatalf("joined %+v", joined)
	}
	e.expect(409, "POST", togetherPath(w)+"/join", p.joan, nil, nil)

	s := p.state(200, p.joan, w, true, 0)
	if !s.Playing || !s.Started || s.Version != 3 || s.PausedById != nil ||
		s.EffectiveAtMs != s.ServerTimeMs+1000 || s.EffectivePositionMs != 0 {
		t.Fatalf("play %+v", s)
	}
	if joan := s.Members[1].AccountId; s.ModifiedBy == nil || *s.ModifiedBy != joan || *s.CreatedBy != e.plain.account.ID {
		t.Fatalf("Joan played: created by %v, modified by %v", s.CreatedBy, s.ModifiedBy)
	}
	p.move(11 * time.Second)
	if s := p.poll(p.helga, w); !s.Playing || s.PositionMs != 10_000 || !s.ServerTime.After(w.ServerTime) {
		t.Fatalf("the shared position advances while playing: %+v", s)
	}
	s = p.state(200, p.helga, w, false, 10_700)
	if s.Playing || s.PositionMs != 10_700 || s.Version != 4 || s.PausedById == nil || *s.PausedById != e.plain.account.ID ||
		s.PausedByName == nil || *s.PausedByName != e.plain.account.Name {
		t.Fatalf("Helga paused: %+v", s)
	}
	if s.ModifiedBy == nil || *s.ModifiedBy != e.plain.account.ID {
		t.Fatalf("Helga paused: modified by %v", s.ModifiedBy)
	}
	p.move(5 * time.Second)
	if s := p.poll(p.joan, w); s.PositionMs != 10_700 || s.Playing {
		t.Fatalf("paused holds still: %+v", s)
	}
	if s := p.state(200, p.joan, w, false, 60_000); s.PositionMs != 60_000 || s.Version != 5 || *s.PausedById != e.plain.account.ID {
		t.Fatalf("a seek while paused keeps who paused: %+v", s)
	}
	if s := p.state(200, p.joan, w, true, 60_000); !s.Playing || s.Version != 6 || s.PausedById != nil || s.PausedByName != nil {
		t.Fatalf("Play resumes for all: %+v", s)
	}

	p.move(31 * time.Second)
	s = p.poll(p.helga, w)
	if s.PositionMs != 90_000 || !s.Members[0].Present || s.Members[1].Present {
		t.Fatalf("Joan unseen for 31 s is not present: %+v", s)
	}

	e.expect(204, "DELETE", togetherPath(w), p.helga, nil, nil)
	s = p.poll(p.joan, w)
	if s.Status != api.WatchTogetherStatusEnded || s.EndedAt == nil || s.Version != 7 || s.PositionMs != 90_000 ||
		s.EndedById == nil || *s.EndedById != e.plain.account.ID || s.EndedByName == nil || *s.EndedByName != e.plain.account.Name {
		t.Fatalf("Leave without a scope ends it for all, naming who: %+v", s)
	}
	p.state(409, p.joan, w, false, 90_000)
	e.expect(409, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	e.expect(204, "DELETE", togetherPath(w), p.joan, nil, nil)
	if l := p.list(p.joan, p.movie); len(l) != 0 {
		t.Fatalf("ended ones are not listed: %+v", l)
	}
}

// Each member holds a poll open with the version it has; a play from
// either side answers both at once, with one instant to start at.
func TestWatchTogetherPushesEachChange(t *testing.T) {
	p := newPair(t)
	e := p.e
	w := p.open(p.helga, p.movie)
	e.svc.Together.Hold = 5 * time.Second
	wait := func(token string, after int) chan api.WatchTogether {
		out := make(chan api.WatchTogether, 1)
		go func() {
			var got api.WatchTogether
			e.do("GET", togetherPath(w)+"?afterVersion="+itoa(int64(after)), token, nil, &got)
			out <- got
		}()
		return out
	}
	host := wait(p.helga, w.Version)
	time.Sleep(50 * time.Millisecond)
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	if s := <-host; s.Status != api.WatchTogetherStatusJoined || s.Version != 2 {
		t.Fatalf("the host hears the join: %+v", s)
	}

	host, guest := wait(p.helga, 2), wait(p.joan, 2)
	time.Sleep(50 * time.Millisecond)
	began := time.Now()
	played := p.state(200, p.helga, w, true, 0)
	for _, ch := range []chan api.WatchTogether{host, guest} {
		s := <-ch
		if s.Version != 3 || !s.Playing || s.EffectiveAtMs != played.EffectiveAtMs || s.EffectivePositionMs != 0 ||
			s.EffectiveAtMs != s.ServerTimeMs+1000 {
			t.Fatalf("both hear one play at one instant: %+v", s)
		}
	}
	if d := time.Since(began); d > time.Second {
		t.Fatalf("pushed, not polled: %v", d)
	}

	e.svc.Together.Hold = 50 * time.Millisecond
	if s := <-wait(p.joan, 3); s.Version != 3 || !s.Members[1].Present {
		t.Fatalf("an unchanged state answers when the hold runs out: %+v", s)
	}
}

// A lobby stays open however long a member polls, its lone member may play,
// and no poll for 60 s ends it.
func TestWatchTogetherLobbyAndQuiet(t *testing.T) {
	p := newPair(t)
	e := p.e

	w := p.open(p.helga, p.movie)
	for range 10 {
		p.move(50 * time.Second)
		if s := p.poll(p.helga, w); s.Status != api.WatchTogetherStatusWaiting || s.EndedAt != nil {
			t.Fatalf("no window ends a lobby whose member polls: %+v", s)
		}
	}
	if s := p.state(200, p.helga, w, true, 0); !s.Playing || !s.Started || s.Status != api.WatchTogetherStatusWaiting {
		t.Fatalf("a lone member plays: %+v", s)
	}
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	for range 10 {
		p.move(30 * time.Second)
		if s := p.poll(p.helga, w); s.Status != api.WatchTogetherStatusJoined {
			t.Fatalf("one side polling keeps it: %+v", s)
		}
	}
	p.move(time.Minute)
	if s := p.poll(p.joan, w); s.Status != api.WatchTogetherStatusEnded || s.EndedById != nil || s.EndedByName != nil {
		t.Fatalf("no poll for 60 s ends it, by nobody: %+v", s)
	}

	w = p.open(p.helga, p.movie)
	p.move(30 * time.Second)
	next := p.open(p.helga, p.movie)
	if s := p.poll(p.helga, w); s.Status != api.WatchTogetherStatusEnded {
		t.Fatalf("opening another leaves the previous, which ends with nobody in it: %+v", s)
	}
	mine := p.open(p.joan, e.movie(p.lib, "Ran"))
	e.expect(200, "POST", togetherPath(next)+"/join", p.joan, nil, nil)
	if s := p.poll(p.joan, mine); s.Status != api.WatchTogetherStatusEnded {
		t.Fatalf("joining leaves the one Joan was alone in: %+v", s)
	}
}

// A member leaves on their device and the rest play on in sync; the last
// to leave ends it, naming nobody; ending it for all names who did.
func TestWatchTogetherLeaving(t *testing.T) {
	p := newPair(t)
	e := p.e
	bea := e.householdAdult(e.plain, "Bea", "bea@example.test").Token
	w := p.open(p.helga, p.movie)
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	p.state(200, p.joan, w, true, 0)
	var s api.WatchTogether
	e.expect(200, "POST", togetherPath(w)+"/join", bea, nil, &s)
	if got := names(s); !slices.Equal(got, []string{e.plain.account.Name, "Joan", "Bea"}) || !s.Playing || s.Version != 4 {
		t.Fatalf("a third joins one that plays: %+v", s)
	}
	if l := p.list(p.helga); len(l) != 1 || len(l[0].Members) != 3 {
		t.Fatalf("all three are listed: %+v", l)
	}
	e.expect(409, "POST", togetherPath(w)+"/join", bea, nil, nil)
	p.leave(400, bea, w, "all")

	p.move(2 * time.Second)
	p.leave(204, p.joan, w, "self")
	s = p.poll(p.helga, w)
	if got := names(s); !slices.Equal(got, []string{e.plain.account.Name, "Bea"}) || s.Status != api.WatchTogetherStatusJoined ||
		!s.Playing || s.PositionMs != 1_000 || s.Version != 5 || s.EndedAt != nil {
		t.Fatalf("Joan left; the rest play on in sync: %+v", s)
	}
	p.state(403, p.joan, w, false, 0)
	p.leave(403, p.joan, w, "self")
	if l := p.list(p.joan); len(l) != 1 || l[0].Id != w.Id {
		t.Fatalf("who left still finds it: %+v", l)
	}
	p.leave(204, bea, w, "self")
	p.leave(204, p.helga, w, "self")
	s = p.poll(p.joan, w)
	if s.Status != api.WatchTogetherStatusEnded || s.EndedById != nil || s.EndedByName != nil || s.Version != 7 {
		t.Fatalf("the last to leave ends it, by nobody: %+v", s)
	}

	w = p.open(p.helga, p.movie)
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	p.leave(204, p.joan, w, "everyone")
	if s = p.poll(p.helga, w); s.Status != api.WatchTogetherStatusEnded || s.EndedByName == nil || *s.EndedByName != "Joan" {
		t.Fatalf("Joan ended it for all: %+v", s)
	}
}

func TestWatchTogetherWhoMayTakePart(t *testing.T) {
	p := newPair(t)
	e := p.e
	bea := e.householdAdult(e.plain, "Bea", "bea@example.test").Token
	tb := e.youtubeLibrary()
	show, ep := e.show(e.library("tv"), "Sitcom", "TV-PG")

	e.expect(400, "POST", "/watch-together", p.helga, map[string]any{"itemId": show}, nil)
	e.expect(400, "POST", "/watch-together", p.helga, map[string]any{"itemId": tb.channel}, nil)
	e.expect(404, "POST", "/watch-together", p.helga, map[string]any{"itemId": uid.N(999_999)}, nil)
	if w := p.open(p.helga, ep); w.Kind != api.VideoTitleKindEpisode || w.Title == "" {
		t.Fatalf("an episode: %+v", w)
	}
	video := p.open(p.helga, tb.newer)
	if video.Kind != api.VideoTitleKindVideo || video.Title == "" {
		t.Fatalf("a video: %+v", video)
	}

	w := p.open(p.helga, p.movie)
	if l := p.list(bea, p.movie); len(l) != 1 {
		t.Fatalf("a third adult sees it waiting: %+v", l)
	}
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	p.state(200, p.joan, w, true, 0)
	if l := p.list(bea, p.movie); len(l) != 1 || !l[0].Started || len(l[0].Members) != 2 {
		t.Fatalf("a third adult sees one that plays: %+v", l)
	}
	if l := p.list(p.joan); len(l) != 1 || l[0].Id != w.Id {
		t.Fatalf("a member sees theirs: %+v", l)
	}
	p.state(403, bea, w, true, 0)
	e.expect(403, "DELETE", togetherPath(w), bea, nil, nil)
	if s := p.poll(bea, w); s.Version != 3 || len(s.Members) != 2 {
		t.Fatalf("an outsider's poll changes nothing: %+v", s)
	}
	if s := p.poll(p.helga, video); s.Status != api.WatchTogetherStatusEnded {
		t.Fatalf("one open per adult: %+v", s)
	}

	// Another household reads nothing and changes nothing.
	other := e.admin.token
	e.expect(404, "GET", togetherPath(w), other, nil, nil)
	e.expect(404, "POST", togetherPath(w)+"/join", other, nil, nil)
	p.state(404, other, w, false, 0)
	e.expect(404, "DELETE", togetherPath(w), other, nil, nil)
	if l := p.list(other); len(l) != 0 {
		t.Fatalf("another household lists %+v", l)
	}

	e.expect(404, "GET", "/watch-together/"+uid.N(999_999).String(), p.helga, nil, nil)
}

// A Watch together reaches beyond the household those who see its members:
// a friend, on a TV too, and a shared kid on a device of their other household.
func TestWatchTogetherReachesWhoSeesItsMembers(t *testing.T) {
	p := newPair(t)
	e := p.e
	admin := e.admin.token
	tv, _ := e.secondDevice(e.admin, "TV", "roku")
	e.makeFriends(e.plain.account.ID, e.admin.account.ID)
	c := e.cursor(admin)
	w := p.open(p.helga, p.movie)
	if evs := e.heard(admin, &c); !slices.ContainsFunc(evs, func(ev api.Event) bool { return is(ev, api.EventKindWatchTogether, "opened") }) {
		t.Fatalf("a friend does not hear of it: %+v", evs)
	}
	if l := p.list(admin); len(l) != 1 || l[0].Id != w.Id {
		t.Fatalf("a friend lists %+v", l)
	}
	if l := p.list(tv); len(l) != 1 || l[0].Id != w.Id {
		t.Fatalf("a friend lists on a TV %+v", l)
	}
	third := e.adult("third@example.test", false)
	e.expect(404, "GET", togetherPath(w), third.token, nil, nil)

	e.expect(200, "POST", togetherPath(w)+"/join", admin, nil, nil)
	if got := p.state(200, admin, w, true, 0); !got.Playing {
		t.Fatalf("the friend plays it: %+v", got)
	}
	e.expect(204, "DELETE", "/friends/"+itoa(e.plain.account.ID), admin, nil, nil)
	if got := p.poll(admin, w); got.Status != api.WatchTogetherStatusJoined {
		t.Fatalf("a member keeps it: %+v", got)
	}

	// Helga opening another leaves the friend alone in the first, now its
	// earliest member.
	k := e.kid(e.plain, "Mia")
	e.putIn(k.Id, e.admin.household)
	e.rate(p.movie, "G")
	first := w
	w = p.open(p.helga, p.movie)
	if got := p.poll(admin, first); got.Status != api.WatchTogetherStatusWaiting || !slices.Equal(names(got), []string{e.admin.account.Name}) {
		t.Fatalf("the friend plays on alone: %+v", got)
	}
	l := p.list(e.kidDevice(e.admin, k.Id))
	for _, want := range []api.WatchTogether{w, first} {
		if !slices.ContainsFunc(l, func(x api.WatchTogether) bool { return x.Id == want.Id }) || len(l) != 2 {
			t.Fatalf("a shared kid lists %+v", l)
		}
	}
}

// Profiles of a household watch together, kids among them, on a title
// every member may see. One on a title a kid may not see is, to that
// kid, not there.
func TestWatchTogetherWithKids(t *testing.T) {
	e := newEnv(t)
	c := e.catalog()
	p := pair{e: e, helga: e.plain.token, joan: e.householdAdult(e.plain, "Joan", "joan@example.test").Token}
	tb := e.youtubeLibrary()
	rated := e.kid(e.plain, "Rae")
	var listed api.Account
	e.expect(201, "POST", "/profiles", p.helga, map[string]any{"name": "Lee", "birthday": "2018-05-01", "filterMode": "allow_list"}, &listed)
	for _, id := range []uid.ID{c.r, c.pg} {
		e.expect(204, "PUT", "/profiles/"+itoa(listed.Id)+"/allowed-items/"+itoa(id), p.helga, nil, nil)
	}
	rae, lee := e.kidDevice(e.plain, rated.Id), e.kidDevice(e.plain, listed.Id)
	join := func(want int, token string, w api.WatchTogether) api.WatchTogether {
		t.Helper()
		var got api.WatchTogether
		e.expect(want, "POST", togetherPath(w)+"/join", token, nil, &got)
		return got
	}
	refused := func(token string, item uid.ID) {
		t.Helper()
		e.expect(404, "POST", "/watch-together", token, map[string]any{"itemId": item}, nil)
	}
	// hidden is a Watch together the profile cannot tell from none.
	hidden := func(token string, w api.WatchTogether) {
		t.Helper()
		for _, l := range append(p.list(token, w.ItemId), p.list(token)...) {
			if l.Id == w.Id || l.ItemId == w.ItemId {
				t.Fatalf("listed %+v", l)
			}
		}
		e.expect(404, "GET", togetherPath(w), token, nil, nil)
		e.expect(404, "GET", togetherPath(w)+"?afterVersion=0", token, nil, nil)
		join(404, token, w)
		p.state(404, token, w, true, 0)
		e.expect(404, "DELETE", togetherPath(w), token, nil, nil)
		if s := p.poll(p.joan, w); s.Status != api.WatchTogetherStatusWaiting || s.Version != w.Version || len(s.Members) != 1 {
			t.Fatalf("it stands as it was: %+v", s)
		}
	}

	// A kid opens one on a title under their ceilings and an adult joins.
	w := p.open(rae, c.pg)
	if w.Members[0].AccountId != rated.Id || w.Members[0].Name != "Rae" || w.Members[0].DeviceName != "Tablet" {
		t.Fatalf("the kid hosts: %+v", w)
	}
	if l := p.list(p.helga, c.pg); len(l) != 1 || l[0].Id != w.Id {
		t.Fatalf("an adult sees a kid's waiting: %+v", l)
	}
	join(200, p.helga, w)
	p.state(200, rae, w, true, 0)
	if s := p.state(200, rae, w, false, 5_000); s.PausedById == nil || *s.PausedById != rated.Id || *s.PausedByName != "Rae" {
		t.Fatalf("the kid paused: %+v", s)
	}
	e.expect(204, "DELETE", togetherPath(w), rae, nil, nil)
	for _, id := range []uid.ID{c.r, c.unrated, c.adultEp, tb.newer} {
		refused(rae, id)
	}
	p.open(rae, c.kidEp)

	// A kid joins one an adult opened on a title the kid may see.
	w = p.open(p.helga, c.g)
	if l := p.list(rae); len(l) != 2 || l[0].Id != w.Id || l[0].Members[0].Name != e.plain.account.Name {
		t.Fatalf("a kid sees it waiting, above their own: %+v", l)
	}
	if s := p.poll(rae, w); s.Status != api.WatchTogetherStatusWaiting {
		t.Fatalf("a kid reads it before joining: %+v", s)
	}
	if s := join(200, rae, w); s.Status != api.WatchTogetherStatusJoined || s.Members[1].AccountId != rated.Id {
		t.Fatalf("the kid joined: %+v", s)
	}
	p.state(200, rae, w, true, 0)

	// An adult's title above a kid's ceilings is not there for that kid,
	// and is for the kid whose allow list holds it.
	w = p.open(p.joan, c.r)
	hidden(rae, w)
	if l := p.list(lee, c.r); len(l) != 1 || l[0].Id != w.Id {
		t.Fatalf("on the allow list: %+v", l)
	}
	join(200, lee, w)
	p.state(403, rae, p.open(p.joan, c.pg), true, 0)

	// An allow list is only what is on it, whatever the rating.
	refused(lee, c.g)
	hidden(lee, p.open(p.joan, c.g))
	hidden(lee, p.open(p.joan, c.kidEp))
	w = p.open(lee, c.pg)
	if s := join(200, rae, w); s.Members[0].Name != "Lee" || s.Members[1].Name != "Rae" {
		t.Fatalf("two kids: %+v", s)
	}

	// A video follows its channel: on the allow list, or marked for kids.
	e.expect(204, "PUT", "/profiles/"+itoa(listed.Id)+"/allowed-items/"+itoa(tb.channel), p.helga, nil, nil)
	w = p.open(p.joan, tb.newer)
	hidden(rae, w)
	join(200, lee, w)
	e.expect(200, "PUT", "/youtube/channels/"+itoa(tb.channel)+"/for-kids", p.helga, map[string]any{"forKids": true}, nil)
	e.expect(204, "DELETE", "/profiles/"+itoa(listed.Id)+"/allowed-items/"+itoa(tb.channel), p.helga, nil, nil)
	w = p.open(rae, tb.older)
	hidden(lee, w)
	refused(lee, tb.older)
	join(200, p.joan, w)

	// A member who may no longer see the title has left; the rest go on.
	w = p.open(rae, c.pg)
	join(200, p.helga, w)
	join(200, p.joan, w)
	e.rate(c.pg, "R")
	e.expect(404, "GET", togetherPath(w), rae, nil, nil)
	if s := p.poll(p.helga, w); s.Status != api.WatchTogetherStatusJoined || !slices.Equal(names(s), []string{e.plain.account.Name, "Joan"}) {
		t.Fatalf("the adults go on without the kid: %+v", s)
	}

	// A deleted kid has left.
	w = p.open(lee, c.pg)
	join(200, p.helga, w)
	e.expect(204, "DELETE", "/profiles/"+itoa(listed.Id), p.helga, nil, nil)
	if s := p.poll(p.helga, w); s.Status != api.WatchTogetherStatusWaiting || !slices.Equal(names(s), []string{e.plain.account.Name}) {
		t.Fatalf("a deleted kid leaves it: %+v", s)
	}
}

// race runs each call at once and returns their statuses in order.
func race(calls ...func() int) []int {
	out := make([]int, len(calls))
	var wg sync.WaitGroup
	for i, c := range calls {
		wg.Go(func() { out[i] = c() })
	}
	wg.Wait()
	return out
}

func TestWatchTogetherRaces(t *testing.T) {
	p := newPair(t)
	e := p.e
	bea := e.householdAdult(e.plain, "Bea", "bea@example.test").Token
	stateBody := func(playing bool, pos int64) map[string]any {
		return map[string]any{"playing": playing, "positionMs": pos}
	}

	// Two adults press Join at once: both get in.
	w := p.open(p.helga, p.movie)
	joins := race(
		func() int { c, _ := e.do("POST", togetherPath(w)+"/join", p.joan, nil, nil); return c },
		func() int { c, _ := e.do("POST", togetherPath(w)+"/join", bea, nil, nil); return c })
	if s := p.poll(p.helga, w); joins[0] != 200 || joins[1] != 200 || len(s.Members) != 3 || s.Version != 3 {
		t.Fatalf("joins %v %+v", joins, s)
	}

	// Two leave at once: each takes only their own device out.
	leaves := race(
		func() int { c, _ := e.do("DELETE", togetherPath(w)+"?scope=self", p.joan, nil, nil); return c },
		func() int { c, _ := e.do("DELETE", togetherPath(w)+"?scope=self", bea, nil, nil); return c })
	if s := p.poll(p.helga, w); leaves[0] != 204 || leaves[1] != 204 || s.Status != api.WatchTogetherStatusWaiting || len(s.Members) != 1 ||
		s.Version != 5 {
		t.Fatalf("leaves %v %+v", leaves, s)
	}
	guest := p.joan
	e.expect(200, "POST", togetherPath(w)+"/join", guest, nil, nil)
	p.state(200, guest, w, true, 0)
	p.move(20 * time.Second)

	// Both press pause a moment apart: one pause, one version step.
	before := p.poll(p.helga, w).Version
	pauses := race(
		func() int {
			c, _ := e.do("PUT", togetherPath(w)+"/state", p.helga, stateBody(false, 20_100), nil)
			return c
		},
		func() int {
			c, _ := e.do("PUT", togetherPath(w)+"/state", guest, stateBody(false, 19_900), nil)
			return c
		})
	s := p.poll(p.helga, w)
	if pauses[0] != 200 || pauses[1] != 200 || s.Playing || s.Version != before+1 || s.PausedById == nil ||
		(s.PositionMs != 20_100 && s.PositionMs != 19_900) {
		t.Fatalf("both paused: %v %+v", pauses, s)
	}

	// One ends it for all while the other seeks: it ends, and the seek
	// either landed first or found it ended.
	outcome := race(
		func() int {
			c, _ := e.do("PUT", togetherPath(w)+"/state", guest, stateBody(false, 600_000), nil)
			return c
		},
		func() int { c, _ := e.do("DELETE", togetherPath(w), p.helga, nil, nil); return c })
	s = p.poll(guest, w)
	if outcome[1] != 204 || s.Status != api.WatchTogetherStatusEnded {
		t.Fatalf("leave mid-seek: %v %+v", outcome, s)
	}
	switch outcome[0] {
	case 200:
		if s.PositionMs != 600_000 || s.Version != before+3 {
			t.Fatalf("seek then leave: %+v", s)
		}
	case 409:
		if s.PositionMs == 600_000 || s.Version != before+2 {
			t.Fatalf("leave then seek: %+v", s)
		}
	default:
		t.Fatalf("seek answered %d", outcome[0])
	}
	p.state(409, guest, w, true, 0)
}

// A member's device that starts another title has left, as has one signed
// out or whose account is revoked or deleted; the rest go on, and with
// nobody left it ends. The same title is the Watch together's own playback
// session on that device.
func TestWatchTogetherBesidePlayback(t *testing.T) {
	p := newPair(t)
	e := p.e
	file := func(m uid.ID) {
		e.expect(201, "POST", "/media-files", e.admin.token, map[string]any{"itemId": m, "path": e.onDisk("/films/" + itoa(m) + ".mp4"), "sizeBytes": 1,
			"fileModifiedAt": "2026-01-01T00:00:00Z"}, nil)
	}
	m, other := p.movie, e.movie(p.lib, "Ran")
	bea := e.householdAdult(e.plain, "Bea", "bea@example.test")
	dan := e.householdAdult(e.plain, "Dan", "dan@example.test")
	file(m)
	file(other)
	// leftAlone asserts Joan plays on alone in w.
	leftAlone := func(w api.WatchTogether, why string) {
		t.Helper()
		if s := p.poll(p.joan, w); s.Status != api.WatchTogetherStatusWaiting || !slices.Equal(names(s), []string{"Joan"}) {
			t.Fatalf("%s: %+v", why, s)
		}
	}
	w := p.open(p.joan, m)
	e.expect(200, "POST", togetherPath(w)+"/join", p.helga, nil, nil)
	p.state(200, p.helga, w, true, 0)
	e.start(m, snapshot())
	if s := p.poll(p.joan, w); s.Status != api.WatchTogetherStatusJoined {
		t.Fatalf("playing the title keeps it: %+v", s)
	}
	e.start(other, snapshot())
	leftAlone(w, "playing another title leaves it")

	alone := p.open(p.helga, m)
	e.start(other, snapshot())
	if s := p.poll(p.helga, alone); s.Status != api.WatchTogetherStatusEnded || s.EndedById != nil {
		t.Fatalf("its last member playing another title ends it: %+v", s)
	}

	w = p.open(p.joan, m)
	e.expect(200, "POST", togetherPath(w)+"/join", p.helga, nil, nil)
	e.expect(204, "POST", "/auth/sign-out", p.helga, nil, nil)
	leftAlone(w, "signing out leaves it")

	// Revoking an adult's account revokes their devices, which leave.
	w = p.open(p.joan, m)
	e.expect(200, "POST", togetherPath(w)+"/join", bea.Token, nil, nil)
	e.expect(200, "PUT", "/accounts/"+itoa(bea.Me.Account.Id), e.admin.token, map[string]any{"kind": "adult", "name": "Bea",
		"email": "bea@example.test", "revoked": true}, nil)
	leftAlone(w, "a revoked account leaves it")
	w = p.open(p.joan, m)
	e.expect(200, "POST", togetherPath(w)+"/join", dan.Token, nil, nil)
	e.expect(204, "DELETE", "/accounts/"+itoa(dan.Me.Account.Id), e.admin.token, nil, nil)
	leftAlone(w, "a deleted account leaves it")
}

// An adult listening to music can open a Watch together and wait: the next
// song starting on the device, from a queue or a music station, is not
// another title.
func TestWatchTogetherOutlastsASong(t *testing.T) {
	p := newPair(t)
	e := p.e
	e.stationClock()
	song := e.song(e.library("music"), "Opening")
	e.file(song, 180000)
	profile := "/profiles/" + itoa(e.plain.account.ID)
	var songs api.Playlist
	e.expect(201, "POST", profile+"/playlists", p.helga, map[string]any{"name": "Songs", "kind": "music"}, &songs)
	e.expect(201, "POST", profile+"/playlists/"+itoa(songs.Id)+"/entries", p.helga, map[string]any{"itemId": song}, nil)
	var st api.Station
	e.expect(201, "POST", "/stations", p.helga, map[string]any{"name": "Radio", "playlistId": songs.Id}, &st)
	w := p.open(p.helga, p.movie)
	e.start(song, snapshot())
	if s := p.poll(p.helga, w); s.Status == api.WatchTogetherStatusEnded {
		t.Fatalf("a song starting leaves no Watch together: %+v", s)
	}
	e.expect(201, "POST", "/stations/"+itoa(st.Id)+"/playback", p.helga, map[string]any{"snapshot": snapshot()}, nil)
	if s := p.poll(p.helga, w); s.Status == api.WatchTogetherStatusEnded {
		t.Fatalf("a music station's song leaves no Watch together: %+v", s)
	}
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
}

// A watched title with a resume position opens where its host would resume it.
func TestWatchTogetherOpensAtAWatchedTitlesPosition(t *testing.T) {
	p := newPair(t)
	must(t, p.e.svc.WatchStates.Repo().Save(&watchstate.State{AccountID: p.e.plain.account.ID, ItemID: p.movie, PositionMs: 42_000,
		Watched: true, ChangedAt: time.Now().UTC()}))
	if w := p.open(p.helga, p.movie); w.PositionMs != 42_000 {
		t.Fatalf("opened at %d", w.PositionMs)
	}
}

// Members tell the server what they need on their polls and actions; the
// instant an action takes effect follows the slowest, an older client that
// says nothing still gets the second, and a report out of range is refused.
func TestWatchTogetherLeadFollowsReportedNeeds(t *testing.T) {
	p := newPair(t)
	w := p.open(p.helga, p.movie)
	p.e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	lead := func(s api.WatchTogether) int64 { return s.EffectiveAtMs - s.ServerTimeMs }
	put := func(playing bool) (s api.WatchTogether) {
		p.e.expect(200, "PUT", togetherPath(w)+"/state?rttMs=20", p.helga, map[string]any{"playing": playing, "positionMs": 0}, &s)
		return s
	}
	var got api.WatchTogether

	p.e.expect(200, "GET", togetherPath(w)+"?rttMs=30", p.joan, nil, &got)
	if s := put(true); lead(s) != 300 {
		t.Fatalf("close members need the least: %d", lead(s))
	}
	p.e.expect(200, "GET", togetherPath(w)+"?rttMs=400&floorMs=900", p.joan, nil, &got)
	if s := put(false); lead(s) != 900 {
		t.Fatalf("a platform floor holds: %d", lead(s))
	}
	p.e.expect(200, "GET", togetherPath(w), p.joan, nil, &got)
	if s := put(true); lead(s) != 1000 {
		t.Fatalf("a poll that reports nothing needs the second: %d", lead(s))
	}
	p.e.expect(400, "GET", togetherPath(w)+"?rttMs=-1", p.joan, nil, nil)
}

// rows is each hold row as "name[·device] status[ here]", earliest first.
func rows(w api.WatchTogether) []string {
	var out []string
	for _, d := range w.Hold.Devices {
		r := d.Name
		if d.DeviceName != nil {
			r += "·" + *d.DeviceName
		}
		r += " " + string(d.Status)
		if d.ThisDevice {
			r += " here"
		}
		out = append(out, r)
	}
	return out
}

// Over the wire: a device that waits holds a play until it reports ready,
// a device that does not wait is listed ready, a profile on two devices is
// told apart by device, and a stale or malformed report changes nothing.
func TestWatchTogetherWaitsForEveryone(t *testing.T) {
	p := newPair(t)
	e := p.e
	w := p.open(p.helga, p.movie)
	tablet, _ := e.secondDevice(e.plain, "Tablet", "ios")
	e.expect(200, "POST", togetherPath(w)+"/join?waits=true", tablet, nil, nil)
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	var held api.WatchTogether
	e.expect(200, "PUT", togetherPath(w)+"/state?waits=true", p.helga, map[string]any{"playing": true, "positionMs": 7_000}, &held)
	if held.Hold == nil || held.Playing || held.PositionMs != 7_000 || held.Hold.PositionMs != 7_000 || held.Started {
		t.Fatalf("held: %+v %+v", held, held.Hold)
	}
	me := held.Members[0].Name
	if got, want := rows(held), []string{me + "·Laptop opening here", me + "·Tablet opening", "Joan ready"}; !slices.Equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
	if got := rows(p.poll(p.joan, w)); got[0] != me+"·Laptop opening" || got[2] != "Joan ready here" {
		t.Fatalf("as Joan sees it: %v", got)
	}
	if l := p.list(p.joan); len(l) != 1 || l[0].Hold == nil || l[0].Hold.Id != held.Hold.Id {
		t.Fatalf("the list states the hold too: %+v", l)
	}

	report := func(token string, hold uid.ID, status string) (got api.WatchTogether) {
		e.expect(200, "PUT", togetherPath(w)+"/readiness", token, map[string]any{"holdId": hold, "status": status}, &got)
		return got
	}
	e.expect(400, "PUT", togetherPath(w)+"/readiness", tablet, map[string]any{"holdId": held.Hold.Id, "status": "not_responding"}, nil)
	if got := report(tablet, uid.New(), "ready"); got.Hold == nil || rows(got)[1] != me+"·Tablet opening here" {
		t.Fatalf("a report on another hold: %v", rows(got))
	}
	report(p.helga, held.Hold.Id, "ready")
	if got := report(tablet, held.Hold.Id, "buffering"); rows(got)[1] != me+"·Tablet buffering here" || got.Version <= held.Version {
		t.Fatalf("buffering: %v %d", rows(got), got.Version)
	}
	got := report(tablet, held.Hold.Id, "ready")
	if got.Hold != nil || !got.Playing || got.EffectivePositionMs != 7_000 || !got.Started {
		t.Fatalf("all ready, all play: %+v", got)
	}

	outsider := e.householdAdult(e.plain, "Wren", "wren@example.test")
	e.expect(403, "PUT", togetherPath(w)+"/readiness", outsider.Token, map[string]any{"holdId": held.Hold.Id, "status": "ready"}, nil)
	p.leave(204, p.helga, w, "everyone")
	e.expect(409, "PUT", togetherPath(w)+"/readiness", tablet, map[string]any{"holdId": held.Hold.Id, "status": "ready"}, nil)
}

// A profile finds a Watch together only as a member or by seeing every
// member: through a household, theirs or a shared profile's, or a
// friendship. Neither the device's household nor seeing its earliest member
// is enough. Not finding it, a profile cannot list, read or join it, nor
// hears of it.
func TestWatchTogetherIsFoundBySeeingEveryMember(t *testing.T) {
	e := newEnv(t)
	now := time.Now().UTC().Truncate(time.Second)
	e.svc.Together.Now = func() time.Time { return now }
	e.quiet()
	lib := e.library("movies")
	movie := e.movie(lib, "Heat")
	alice, bob, charlie, dave := e.adult("alice@example.test", false), e.adult("bob@example.test", false),
		e.adult("charlie@example.test", false), e.adult("dave@example.test", false)
	eve := e.householdAdult(alice, "Eve", "eve@example.test").Token
	e.makeFriends(alice.account.ID, bob.account.ID)
	e.makeFriends(bob.account.ID, charlie.account.ID)
	e.makeFriends(alice.account.ID, dave.account.ID)
	p := pair{e: e}
	finds := func(token string, w api.WatchTogether, want bool) {
		t.Helper()
		listed := slices.ContainsFunc(p.list(token), func(x api.WatchTogether) bool { return x.Id == w.Id })
		status, _ := e.do("GET", togetherPath(w), token, nil, nil)
		read := status == 200
		if listed != want || read != want {
			t.Fatalf("finds %v, want %v (listed %v, read %v)", listed && read, want, listed, read)
		}
	}
	join := func(want int, token string, w api.WatchTogether) {
		t.Helper()
		e.expect(want, "POST", togetherPath(w)+"/join", token, nil, nil)
	}
	heardOf := func(token string, cursor *string, w api.WatchTogether) bool {
		return slices.ContainsFunc(e.heard(token, cursor), func(ev api.Event) bool {
			return ev.Kind == api.EventKindWatchTogether && ev.WatchTogetherId != nil && *ev.WatchTogetherId == w.Id
		})
	}

	// Charlie sees Bob but not Alice: never finds it, before or after Bob joins.
	cc, bc := e.cursor(charlie.token), e.cursor(bob.token)
	w := p.open(alice.token, movie)
	finds(charlie.token, w, false)
	join(404, charlie.token, w)
	finds(bob.token, w, true)
	if !heardOf(bob.token, &bc, w) {
		t.Fatal("Bob, who sees Alice, hears of it")
	}
	join(200, bob.token, w)
	finds(charlie.token, w, false)
	join(404, charlie.token, w)
	if heardOf(charlie.token, &cc, w) {
		t.Fatal("Charlie hears of it")
	}

	// Eve shares Alice's household but does not see Bob, a member: not even
	// on a device of Alice's household.
	finds(eve, w, false)
	join(404, eve, w)

	// Members always find their own.
	finds(alice.token, w, true)
	finds(bob.token, w, true)

	// Dave, Alice's friend and a stranger to Bob, does not find it with Bob
	// in it. In one Dave joins, Bob no longer finds it.
	finds(dave.token, w, false)
	solo := p.open(alice.token, e.movie(lib, "Ran"))
	finds(dave.token, solo, true)
	finds(bob.token, solo, true)
	bc = e.cursor(bob.token)
	join(200, dave.token, solo)
	finds(bob.token, solo, false)
	join(404, bob.token, solo)
	if heardOf(bob.token, &bc, solo) {
		t.Fatal("Bob hears of the one he no longer finds")
	}
	finds(dave.token, solo, true)
	finds(alice.token, solo, true)
}

// A client that predates afterVersion polls with after and hears the same
// version; it cannot send both.
func TestWatchTogetherAnswersTheDeprecatedAfter(t *testing.T) {
	p := newPair(t)
	e := p.e
	w := p.open(p.helga, p.movie)
	e.expect(200, "POST", togetherPath(w)+"/join", p.joan, nil, nil)
	var now, then api.WatchTogether
	e.expect(200, "GET", togetherPath(w)+"?afterVersion=1", p.helga, nil, &now)
	e.expect(200, "GET", togetherPath(w)+"?after=1", p.helga, nil, &then)
	if now.Version != 2 || then.Version != now.Version || then.Status != now.Status || len(then.Members) != len(now.Members) {
		t.Fatalf("by afterVersion %+v, by after %+v", now, then)
	}
	e.expect(400, "GET", togetherPath(w)+"?afterVersion=1&after=1", p.helga, nil, nil)
}

// Who paused is named only to a profile that sees them: Bob, Alice's friend,
// pauses and leaves; Charlie, Alice's friend and a stranger to Bob, then
// finds and joins it, and is not told Bob paused.
func TestWatchTogetherNamesThePauserOnlyToWhoSeesThem(t *testing.T) {
	e := newEnv(t)
	now := time.Now().UTC().Truncate(time.Second)
	e.svc.Together.Now = func() time.Time { return now }
	movie := e.movie(e.library("movies"), "Heat")
	alice, bob, charlie := e.adult("alice@example.test", false), e.adult("bob@example.test", false), e.adult("charlie@example.test", false)
	e.makeFriends(alice.account.ID, bob.account.ID)
	e.makeFriends(alice.account.ID, charlie.account.ID)
	p := pair{e: e}
	w := p.open(alice.token, movie)
	e.expect(200, "POST", togetherPath(w)+"/join", bob.token, nil, nil)
	p.state(200, bob.token, w, true, 0)
	if got := p.state(200, bob.token, w, false, 60_000); got.PausedByName == nil || *got.PausedByName != "bob@example.test" {
		t.Fatalf("Bob paused: %+v", got.PausedByName)
	}
	p.leave(204, bob.token, w, "self")
	if got := p.poll(alice.token, w); got.PausedById == nil || *got.PausedById != bob.account.ID {
		t.Fatalf("Alice, who sees Bob, is told he paused: %v", got.PausedById)
	}
	e.expect(200, "POST", togetherPath(w)+"/join", charlie.token, nil, nil)
	if got := p.poll(charlie.token, w); got.Playing || got.PausedById != nil || got.PausedByName != nil {
		t.Fatalf("Charlie is told who paused: %v %v", got.PausedById, got.PausedByName)
	}
	for _, l := range p.list(charlie.token) {
		if l.PausedById != nil || l.PausedByName != nil {
			t.Fatalf("Charlie's list names who paused: %v %v", l.PausedById, l.PausedByName)
		}
	}
}
