package httpapi_test

import (
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// audienceEnv is a catalog and a YouTube library with a kid on ratings and
// the adult hiding kids' content.
type audienceEnv struct {
	*env
	c   catalog
	tb  tube
	kid string
}

func newAudienceEnv(t *testing.T) *audienceEnv {
	e := newEnv(t)
	a := &audienceEnv{env: e, c: e.catalog(), tb: e.youtubeLibrary()}
	a.kid = e.kidDevice(e.plain, e.kid(e.plain, "Kid").Id) // PG
	e.hideKids(e.plain, true)
	return a
}

func (a *audienceEnv) mark(id uid.ID, audience string) {
	a.t.Helper()
	a.expect(204, "PUT", "/items/"+itoa(id)+"/audience", a.plain.token, map[string]any{"audience": audience}, nil)
}

// sees is whether the kid, then the adult hiding kids' content, lists the
// movie, show or channel.
func (a *audienceEnv) sees(id uid.ID) (kid, hiding bool) {
	a.t.Helper()
	lists := func(token string) bool {
		var page api.ItemPage
		a.expect(200, "GET", "/items?limit=200", token, nil, &page)
		var channels api.YouTubeChannelPage
		a.expect(200, "GET", "/youtube/channels", token, nil, &channels)
		for _, ch := range channels.Items {
			if ch.Id == id {
				return true
			}
		}
		return ids(page.Items)[id]
	}
	return lists(a.kid), lists(a.plain.token)
}

func (a *audienceEnv) want(what string, id uid.ID, kid, hiding bool) {
	a.t.Helper()
	if k, h := a.sees(id); k != kid || h != hiding {
		a.t.Errorf("%s: the kid sees it %v, the adult hiding kids' content %v; want %v, %v", what, k, h, kid, hiding)
	}
}

func (a *audienceEnv) channel() api.YouTubeChannel {
	a.t.Helper()
	var ch api.YouTubeChannel
	a.expect(200, "GET", "/youtube/channels/"+itoa(a.tb.channel), a.admin.token, nil, &ch)
	return ch
}

func audienceOf(p *api.Audience) string {
	if p == nil {
		return ""
	}
	return string(*p)
}

// A kid on ratings sees what is for everyone or for kids whatever its
// rating and nothing for adults; an adult hiding kids' content does not
// browse what is for kids. Unmarked, a movie or show follows its rating and
// a channel is for adults.
func TestAudienceDecidesWhoSeesAMovieShowOrChannel(t *testing.T) {
	a := newAudienceEnv(t)
	c, tb := a.c, a.tb
	a.want("an unmarked G movie", c.g, true, false)
	a.want("an unmarked R movie", c.r, false, true)
	a.want("an unmarked unrated movie", c.unrated, false, true)
	a.want("an unmarked channel", tb.channel, false, true)

	a.mark(c.r, "everyone")
	a.want("an R movie for everyone", c.r, true, true)
	a.mark(c.unrated, "kids")
	a.want("an unrated movie for kids", c.unrated, true, false)
	a.mark(c.g, "adults")
	a.want("a G movie for adults", c.g, false, true)
	a.expect(404, "GET", "/items/"+itoa(c.g), a.kid, nil, nil)

	a.mark(c.adultShow, "everyone")
	a.want("a TV-MA show for everyone", c.adultShow, true, true)
	a.expect(200, "GET", "/items/"+itoa(c.adultEp), a.kid, nil, nil)
	a.mark(c.kidShow, "adults")
	a.want("a TV-Y7 show for adults", c.kidShow, false, true)
	a.expect(404, "GET", "/items/"+itoa(c.kidEp), a.kid, nil, nil)

	a.mark(tb.channel, "everyone")
	a.want("a channel for everyone", tb.channel, true, true)
	a.mark(tb.channel, "kids")
	a.want("a channel for kids", tb.channel, true, false)
	a.expect(200, "GET", "/youtube/videos/"+itoa(tb.newer), a.kid, nil, nil)
	a.mark(tb.channel, "adults")
	a.want("a channel for adults", tb.channel, false, true)

	for _, id := range []uid.ID{c.g, c.r, tb.channel} {
		a.expect(204, "DELETE", "/items/"+itoa(id)+"/audience", a.plain.token, nil, nil)
		a.expect(204, "DELETE", "/items/"+itoa(id)+"/audience", a.plain.token, nil, nil)
	}
	a.want("a G movie cleared", c.g, true, false)
	a.want("an R movie cleared", c.r, false, true)
	a.want("a channel cleared", tb.channel, false, true)
}

// An item carries its mark, and the fields that came before it as that mark
// reads to a client that knows only them.
func TestAudienceReadsAsTheFieldsBeforeIt(t *testing.T) {
	a := newAudienceEnv(t)
	c := a.c
	for _, tc := range []struct {
		id       uid.ID
		mark     string
		kids     bool
		override *bool
	}{
		{c.g, "", true, nil}, {c.pg, "", false, nil},
		{c.g, "everyone", false, new(bool)}, {c.g, "adults", false, new(bool)}, {c.pg, "kids", true, ptr(true)},
	} {
		if tc.mark != "" {
			a.mark(tc.id, tc.mark)
		}
		var it api.Item
		a.expect(200, "GET", "/items/"+itoa(tc.id), a.admin.token, nil, &it)
		over := it.KidsContentOverride //nolint:staticcheck // the field under test
		if audienceOf(it.Audience) != tc.mark || it.KidsContent == nil || *it.KidsContent != tc.kids ||
			(over == nil) != (tc.override == nil) || over != nil && *over != *tc.override {
			t.Errorf("marked %q: audience %q kidsContent %v override %v", tc.mark, audienceOf(it.Audience), it.KidsContent, over)
		}
	}
	for mark, forKids := range map[string]bool{"": false, "adults": false, "everyone": true, "kids": true} {
		if mark != "" {
			a.mark(a.tb.channel, mark)
		}
		ch := a.channel()
		if got := ch.ForKids; audienceOf(ch.Audience) != mark || got == nil || *got != forKids { //nolint:staticcheck // the field under test
			t.Errorf("channel marked %q: audience %q forKids %v", mark, audienceOf(ch.Audience), got)
		}
		a.expect(204, "DELETE", "/items/"+itoa(a.tb.channel)+"/audience", a.plain.token, nil, nil)
	}
}

// The toggles from before audience still mark: a channel for everyone,
// never taking one from kids; a movie or show for kids; and off, a title
// for everyone only where its rating alone would make it kids' content.
func TestTheTogglesBeforeAudienceStillMark(t *testing.T) {
	a := newAudienceEnv(t)
	c, tb := a.c, a.tb
	forKids := func(on bool) string {
		t.Helper()
		var ch api.YouTubeChannel
		a.expect(200, "PUT", "/youtube/channels/"+itoa(tb.channel)+"/for-kids", a.plain.token, map[string]any{"forKids": on}, &ch)
		return audienceOf(ch.Audience)
	}
	if got := forKids(true); got != "everyone" {
		t.Errorf("for kids on: %q", got)
	}
	a.want("a channel an old client marked for kids", tb.channel, true, true)
	a.mark(tb.channel, "kids")
	if got := forKids(true); got != "kids" {
		t.Errorf("for kids on, on a channel for kids: %q", got)
	}
	if got := forKids(false); got != "" {
		t.Errorf("for kids off: %q", got)
	}

	kidsContent := func(id uid.ID, on bool) string {
		t.Helper()
		var it api.Item
		a.expect(200, "PUT", "/items/"+itoa(id)+"/kids-content", a.plain.token, map[string]any{"kidsContent": on}, &it)
		return audienceOf(it.Audience)
	}
	for _, tc := range []struct {
		what string
		id   uid.ID
		on   bool
		want string
	}{
		{"on, an R movie", c.r, true, "kids"}, {"off, an R movie", c.r, false, ""}, {"off, a G movie", c.g, false, "everyone"},
		{"off, a TV-Y7 show", c.kidShow, false, "everyone"}, {"off, an unrated movie", c.unrated, false, ""},
	} {
		if got := kidsContent(tc.id, tc.on); got != tc.want {
			t.Errorf("kids' content %s: %q, want %q", tc.what, got, tc.want)
		}
	}
	a.want("a G movie an old client marked not kids' content", c.g, true, true)
	a.expect(204, "DELETE", "/items/"+itoa(c.g)+"/kids-content", a.plain.token, nil, nil)
	a.want("a G movie an old client handed back to its rating", c.g, true, false)

	a.mark(tb.channel, "kids")
	a.expect(204, "PUT", "/items/kids-content/batch", a.plain.token, map[string]any{"itemIds": []uid.ID{c.pg, tb.channel}, "kidsContent": true}, nil)
	var it api.Item
	a.expect(200, "GET", "/items/"+itoa(c.pg), a.admin.token, nil, &it)
	if audienceOf(it.Audience) != "kids" || audienceOf(a.channel().Audience) != "kids" {
		t.Errorf("a selection marked kids' content: movie %q channel %q", audienceOf(it.Audience), audienceOf(a.channel().Audience))
	}
}

// Marking takes an adult and a movie, show or channel; a selection is
// marked whole or not at all.
func TestAudienceIsAnAdultsToSetOnMoviesShowsAndChannels(t *testing.T) {
	a := newAudienceEnv(t)
	c, tb := a.c, a.tb
	body := map[string]any{"audience": "kids"}
	for _, id := range []uid.ID{c.kidEp, tb.newer, uid.N(999)} {
		a.expect(404, "PUT", "/items/"+itoa(id)+"/audience", a.plain.token, body, nil)
		a.expect(404, "DELETE", "/items/"+itoa(id)+"/audience", a.plain.token, nil, nil)
	}
	a.expect(400, "PUT", "/items/"+itoa(c.g)+"/audience", a.plain.token, map[string]any{"audience": "teens"}, nil)
	a.expect(400, "PUT", "/items/"+itoa(c.g)+"/audience", a.plain.token, map[string]any{}, nil)
	a.expect(403, "PUT", "/items/"+itoa(c.g)+"/audience", a.kid, body, nil)
	a.expect(403, "DELETE", "/items/"+itoa(c.g)+"/audience", a.kid, nil, nil)

	batch := func(status int, token string, audience string, ids ...uid.ID) {
		t.Helper()
		a.expect(status, "PUT", "/items/audience/batch", token, map[string]any{"itemIds": ids, "audience": audience}, nil)
	}
	batch(204, a.plain.token, "everyone", c.r, c.adultShow, tb.channel)
	a.want("an R movie of a selection for everyone", c.r, true, true)
	a.want("a show of a selection for everyone", c.adultShow, true, true)
	a.want("a channel of a selection for everyone", tb.channel, true, true)
	batch(404, a.plain.token, "kids", c.pg, c.adultEp)
	a.want("a PG movie of a selection refused", c.pg, true, true)
	batch(400, a.plain.token, "teens", c.pg)
	batch(403, a.kid, "adults", c.r)
	a.want("an R movie a kid tried to mark", c.r, true, true)
}

// Every movie, show and channel carries the audience it is shown for: its
// mark, else its rating's bracket, else adults. kidsContent is true exactly
// when that is kids, and what a kid or an adult hiding kids' content sees is
// as before: a PG-13 movie shown for everyone stays hidden from a PG kid.
func TestShownAudienceOnMoviesShowsAndChannels(t *testing.T) {
	a := newAudienceEnv(t)
	c, tb := a.c, a.tb
	var g api.Item
	a.expect(200, "GET", "/items/"+itoa(c.g), a.admin.token, nil, &g)
	pg13 := a.movie(g.LibraryId, "PG-13 film")
	a.rate(pg13, "PG-13")

	shown := func(id uid.ID) (string, *bool) {
		t.Helper()
		var it api.Item
		a.expect(200, "GET", "/items/"+itoa(id), a.admin.token, nil, &it)
		if it.ShownAudience == nil {
			t.Fatalf("item %v: no shownAudience", id)
		}
		return string(*it.ShownAudience), it.KidsContent
	}
	for _, tc := range []struct {
		what        string
		id          uid.ID
		mark, shown string
		kid, hiding bool
	}{
		{"G movie", c.g, "", "kids", true, false},
		{"PG movie", c.pg, "", "everyone", true, true},
		{"PG-13 movie", pg13, "", "everyone", false, true},
		{"R movie", c.r, "", "adults", false, true},
		{"unrated movie", c.unrated, "", "adults", false, true},
		{"TV-Y7 show", c.kidShow, "", "kids", true, false},
		{"TV-MA show", c.adultShow, "", "adults", false, true},
		{"R movie marked kids", c.r, "kids", "kids", true, false},
		{"G movie marked adults", c.g, "adults", "adults", false, true},
		{"PG movie marked everyone", c.pg, "everyone", "everyone", true, true},
	} {
		if tc.mark != "" {
			a.mark(tc.id, tc.mark)
		}
		got, kids := shown(tc.id)
		if got != tc.shown || kids == nil || *kids != (tc.shown == "kids") {
			t.Errorf("%s: shownAudience %q kidsContent %v, want %q", tc.what, got, kids, tc.shown)
		}
		a.want(tc.what, tc.id, tc.kid, tc.hiding)
	}

	for mark, want := range map[string]string{"": "adults", "adults": "adults", "everyone": "everyone", "kids": "kids"} {
		if mark != "" {
			a.mark(tb.channel, mark)
		}
		if got := a.channel().ShownAudience; string(got) != want {
			t.Errorf("channel marked %q: shownAudience %q, want %q", mark, got, want)
		}
		a.expect(204, "DELETE", "/items/"+itoa(tb.channel)+"/audience", a.plain.token, nil, nil)
	}
}
