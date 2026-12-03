package service_test

import (
	"slices"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/occasion"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func TestActiveOccasions(t *testing.T) {
	s := service.New(dbtest.OpenPreferLocal(t))
	l := &library.Library{Name: "Films", Kind: library.Movies}
	must(t, s.Libraries.Repo().Create(l, nil))
	movie := func(rating string, keywords ...int64) uid.ID {
		it := &item.Item{LibraryID: l.ID, Kind: item.Movie, ParsedTitle: rating}
		must(t, s.Items.Repo().Create(it))
		must(t, s.Items.Repo().SetMetadata(&item.Metadata{ItemID: it.ID, Status: item.Matched, ContentRating: rating}))
		must(t, s.Items.Repo().SetKeywords(it.ID, keywords))
		return it.ID
	}
	movie("R", 207317) // the seeded Christmas keyword
	g := movie("G")
	repo := s.Occasions.Repo()
	for _, o := range []*occasion.Occasion{
		{Name: "Turkey", Dates: thanksgivings, DaysBefore: 3, DaysAfter: 3, Active: true},
		{Name: "Feast", Dates: thanksgivings, DaysAfter: 1, Active: true},
		{Name: "Empty", Dates: thanksgivings, DaysAfter: 1, Active: true},
		{Name: "Hidden", Dates: thanksgivings, DaysAfter: 1},
	} {
		must(t, repo.Create(o, nil))
		if o.Name != "Empty" {
			must(t, repo.AddMember(o.ID, g))
		}
	}
	names := func(day time.Time, a item.Audience) []string {
		t.Helper()
		got, err := s.Occasions.Active(day, uid.N(7), a, nil)
		must(t, err)
		out := []string{}
		for _, v := range got {
			out = append(out, v.Name)
		}
		return out
	}
	thanksgiving := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	if got := names(thanksgiving.AddDate(0, 0, 1), item.Audience{}); len(got) != 3 || got[0] != "Feast" || got[1] != "Turkey" || got[2] != "Christmas" {
		t.Fatalf("nearest first, ties by name, none without a member: %v", got)
	}
	got, err := s.Occasions.Active(thanksgiving, uid.N(7), item.Audience{}, nil)
	must(t, err)
	if c := got[len(got)-1]; c.Name != "Christmas" || c.Distance != 29 || !c.Anchor.Equal(time.Date(2026, 12, 25, 0, 0, 0, 0, time.UTC)) ||
		!c.First.Equal(time.Date(2026, 11, 25, 0, 0, 0, 0, time.UTC)) || !c.Last.Equal(time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("%+v", c)
	}
	kid := item.Audience{Kid: true, Movie: []string{"G"}}
	if got := names(thanksgiving, kid); len(got) != 2 || got[0] != "Feast" || got[1] != "Turkey" {
		t.Fatalf("a kid sees an occasion only with a member they see: %v", got)
	}
	if got := names(thanksgiving.AddDate(0, 0, -6), item.Audience{}); len(got) != 0 {
		t.Fatalf("out of season: %v", got)
	}
	if got := names(time.Date(2027, 11, 24, 0, 0, 0, 0, time.UTC), item.Audience{}); !slices.Equal(got, []string{"Turkey"}) {
		t.Fatalf("a moving occasion's window in another year: %v", got)
	}
	christmas := got[len(got)-1].Occasion
	christmas.Active = false
	must(t, repo.Update(christmas, nil))
	if got := names(thanksgiving, item.Audience{}); slices.Contains(got, "Christmas") {
		t.Fatalf("an inactive occasion is never in season: %v", got)
	}
	christmas.Active = true
	must(t, repo.Update(christmas, nil))
	if got := names(thanksgiving, item.Audience{}); !slices.Contains(got, "Christmas") {
		t.Fatalf("turned back on, it is: %v", got)
	}
}

var thanksgivings = []time.Time{time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC), time.Date(2027, 11, 25, 0, 0, 0, 0, time.UTC)}

// An occasion's headline holds for a profile through each six-hour UTC
// window from midnight, on every call, and is picked again for the next;
// occasions and profiles pick their own.
func TestOccasionHeadlineHoldsForSixHours(t *testing.T) {
	phrases := []string{"A", "B", "C", "D", "E", "F", "G", "H"}
	o, p := uid.N(1), uid.N(2)
	start := time.Date(2026, 12, 3, 6, 0, 0, 0, time.UTC)
	h := service.Headline(o, p, phrases, start)
	for _, at := range []time.Time{start.Add(3 * time.Hour), start.Add(6*time.Hour - time.Millisecond), start.In(time.FixedZone("", -5*3600))} {
		if got := service.Headline(o, p, phrases, at); got != h {
			t.Fatalf("at %v %q, at the window's start %q", at, got, h)
		}
	}
	spread := func(pick func(i int) string) int {
		seen := map[string]bool{}
		for i := range 40 {
			seen[pick(i)] = true
		}
		return len(seen)
	}
	if n := spread(func(i int) string { return service.Headline(o, p, phrases, start.Add(time.Duration(i)*6*time.Hour)) }); n < 3 {
		t.Fatalf("%d headlines over 40 windows", n)
	}
	if n := spread(func(i int) string { return service.Headline(o, uid.N(100+i), phrases, start) }); n < 3 {
		t.Fatalf("%d headlines over 40 profiles", n)
	}
	if n := spread(func(i int) string { return service.Headline(uid.N(100+i), p, phrases, start) }); n < 3 {
		t.Fatalf("%d headlines over 40 occasions", n)
	}
}

func TestActiveOccasionHeadlineAndItem(t *testing.T) {
	s := service.New(dbtest.OpenPreferLocal(t))
	l := &library.Library{Name: "Films", Kind: library.Movies}
	must(t, s.Libraries.Repo().Create(l, nil))
	movie := func(rating string) uid.ID {
		it := &item.Item{LibraryID: l.ID, Kind: item.Movie, ParsedTitle: rating}
		must(t, s.Items.Repo().Create(it))
		must(t, s.Items.Repo().SetMetadata(&item.Metadata{ItemID: it.ID, Status: item.Matched, ContentRating: rating}))
		return it.ID
	}
	g, r, outside := movie("G"), movie("R"), movie("PG")
	repo := s.Occasions.Repo()
	feast := &occasion.Occasion{Name: "Feast", Dates: thanksgivings, DaysAfter: 1, Active: true, Phrases: []string{"Gobble", "Stuffed", "Pie"}}
	plain := &occasion.Occasion{Name: "Plain", Dates: thanksgivings, DaysAfter: 1, Active: true}
	for _, o := range []*occasion.Occasion{feast, plain} {
		must(t, repo.Create(o, nil))
		must(t, repo.AddMember(o.ID, g))
	}
	must(t, repo.AddMember(feast.ID, r))
	day := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	profile := uid.N(7)
	got, err := s.Occasions.Active(day, profile, item.Audience{}, nil)
	must(t, err)
	if len(got) != 2 || got[0].Headline != service.Headline(feast.ID, profile, feast.Phrases, time.Now()) || got[1].Headline != "" {
		t.Fatalf("one phrase picked per occasion with phrases, none without: %+v", got)
	}
	withItem := func(itemID uid.ID, a item.Audience) []string {
		t.Helper()
		got, err := s.Occasions.Active(day, profile, a, &itemID)
		must(t, err)
		out := []string{}
		for _, v := range got {
			out = append(out, v.Name)
		}
		return out
	}
	if got := withItem(r, item.Audience{}); !slices.Equal(got, []string{"Feast"}) {
		t.Fatalf("only occasions the item is a member of: %v", got)
	}
	if got := withItem(outside, item.Audience{}); len(got) != 0 {
		t.Fatalf("%v", got)
	}
	if got := withItem(r, item.Audience{Kid: true, Movie: []string{"G"}}); len(got) != 0 {
		t.Fatalf("only a member the profile can list: %v", got)
	}
}
