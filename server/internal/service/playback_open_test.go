package service_test

import (
	"errors"
	"reflect"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/progress"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
)

type opening struct {
	played
	t       *testing.T
	who     *account.Account
	it      *item.Item
	edition uid.ID
	cursor  string
}

func newOpening(t *testing.T) *opening {
	t.Helper()
	p := newPlayed(t, 1)
	base := p.sess()
	o := &opening{played: p, t: t}
	var err error
	o.who, err = p.s.Accounts.Repo().Get(base.AccountID)
	o.must(err)
	o.it, err = p.s.Items.Repo().Get(base.ItemID)
	o.must(err)
	ed, err := p.s.Editions.Repo().Default(base.ItemID)
	o.must(err)
	o.edition = ed.ID
	o.cursor = p.s.Events.Cursor()
	return o
}

func (o *opening) must(err error) {
	o.t.Helper()
	if err != nil {
		o.t.Fatal(err)
	}
}

// start is a PlaybackStart of the fixture's film, as from the session the
// fixture would open, changed by change.
func (o *opening) start(change func(*service.PlaybackStart)) service.PlaybackStart {
	base := o.sess()
	in := service.PlaybackStart{Profile: o.who, Item: o.it, EditionID: o.edition, FileID: base.MediaFileID, DeviceID: base.DeviceID,
		ClientIP: "192.0.2.1", Snapshot: o.snap}
	if change != nil {
		change(&in)
	}
	return in
}

// progressTold is the containers of the progress events since the last
// call, in order.
func (o *opening) progressTold() []uid.ID {
	o.t.Helper()
	es, next, _, ok := o.s.Events.Since(o.cursor)
	if !ok {
		o.t.Fatal("cursor lost")
	}
	o.cursor = next
	var ids []uid.ID
	for _, e := range es {
		if e.Kind != live.Progress {
			continue
		}
		if len(e.AccountIDs) != 1 || e.AccountIDs[0] != o.who.ID {
			o.t.Fatalf("progress event %+v, want one of %s", e, o.who.ID)
		}
		switch {
		case e.PlaylistID != nil:
			ids = append(ids, *e.PlaylistID)
		case e.CollectionID != nil:
			ids = append(ids, *e.CollectionID)
		}
	}
	return ids
}

func (o *opening) playlistOf(owner uid.ID) *playlist.Playlist {
	o.t.Helper()
	p := &playlist.Playlist{AccountID: owner, Name: "Nights", Kind: playlist.Movies}
	o.must(o.s.Playlists.Repo().Create(p, nil))
	o.must(o.s.Playlists.Repo().AddEntry(&playlist.Entry{PlaylistID: p.ID, ItemID: &o.it.ID}, nil, nil))
	return p
}

func TestOpenResumesTheEditionWhereTheProfileLeftIt(t *testing.T) {
	o := newOpening(t)
	_, err := o.s.WatchStates.Save(o.who.ID, o.it.ID, nil, watchstate.Play{}, func(w *watchstate.State) {
		w.PositionMs, w.EditionID = 120_000, &o.edition
	})
	o.must(err)
	at := func(ms int64) *int64 { return &ms }
	for _, c := range []struct {
		name    string
		pos     *int64
		edition uid.ID
		want    int64
	}{
		{"no position", nil, o.edition, 120_000},
		{"a negative position", at(-1), o.edition, 120_000},
		{"a position", at(5_000), o.edition, 5_000},
		{"another edition", nil, uid.New(), 0},
	} {
		s, err := o.s.Playback.Open(o.start(func(in *service.PlaybackStart) { in.PositionMs, in.EditionID = c.pos, c.edition }))
		o.must(err)
		if s.PositionMs != c.want {
			t.Fatalf("%s: starts at %d, want %d", c.name, s.PositionMs, c.want)
		}
		if got, err := o.s.Sessions.Repo().Get(s.ID); err != nil || got.PositionMs != c.want || got.ClientIP != "192.0.2.1" {
			t.Fatalf("%s: stored %+v, %v", c.name, got, err)
		}
	}
}

// A row of a playlist moves the profile's progress there and plays in it;
// the playlist is stamped played only for its owner.
func TestOpenFromAPlaylistRow(t *testing.T) {
	o := newOpening(t)
	p := o.playlistOf(o.who.ID)
	zero := 0
	s, err := o.s.Playback.Open(o.start(func(in *service.PlaybackStart) { in.From, in.Index = p, &zero }))
	o.must(err)
	if s.PlaylistID == nil || *s.PlaylistID != p.ID || s.CollectionID != nil {
		t.Fatalf("session %+v, want it in the playlist", s)
	}
	if got := o.progressTold(); !sameIDs(got, p.ID) {
		t.Fatalf("told %v, want the playlist's progress", got)
	}
	v, err := o.s.Progress.Read(progress.Playlist, o.who.ID, p.ID, item.Audience{})
	o.must(err)
	if v.Row == nil || v.Row.ItemID != o.it.ID {
		t.Fatalf("progress %+v, want at the film", v)
	}
	stamped, err := o.s.Playlists.Repo().Get(p.ID)
	o.must(err)
	if stamped.LastPlayedAt == nil || !stamped.LastPlayedAt.Equal(s.StartedAt) {
		t.Fatalf("last played %v, want %s", stamped.LastPlayedAt, s.StartedAt)
	}

	other, _ := adultWithHousehold(t, o.s, "b@example.test")
	theirs := o.playlistOf(other.ID)
	_, err = o.s.Playback.Open(o.start(func(in *service.PlaybackStart) { in.From, in.Index = theirs, &zero }))
	o.must(err)
	if got, _ := o.s.Playlists.Repo().Get(theirs.ID); got.LastPlayedAt != nil {
		t.Fatalf("another's playlist stamped %v", got.LastPlayedAt)
	}
}

// Played from a playlist with no row, the session is not in it and moves
// no progress, but the owner's playlist is still stamped.
func TestOpenFromAPlaylistWithNoRow(t *testing.T) {
	o := newOpening(t)
	p := o.playlistOf(o.who.ID)
	s, err := o.s.Playback.Open(o.start(func(in *service.PlaybackStart) { in.From = p }))
	o.must(err)
	if s.PlaylistID != nil {
		t.Fatalf("session in playlist %s", *s.PlaylistID)
	}
	if got := o.progressTold(); len(got) != 0 {
		t.Fatalf("told %v, want nothing", got)
	}
	if got, _ := o.s.Playlists.Repo().Get(p.ID); got.LastPlayedAt == nil {
		t.Fatal("the owner's playlist is not stamped")
	}
}

func TestOpenFromACollection(t *testing.T) {
	o := newOpening(t)
	c := &collection.Collection{TMDBID: 10, Name: "Saga"}
	o.must(o.s.Collections.Repo().PutTMDB(c))
	o.must(o.s.Collections.Repo().SetTMDBMovie(o.it.ID, &c.ID))
	s, err := o.s.Playback.Open(o.start(func(in *service.PlaybackStart) { in.CollectionID = &c.ID }))
	o.must(err)
	if s.CollectionID == nil || *s.CollectionID != c.ID || s.PlaylistID != nil {
		t.Fatalf("session %+v, want it in the collection", s)
	}
	if got := o.progressTold(); !sameIDs(got, c.ID) {
		t.Fatalf("told %v, want the collection's progress", got)
	}
}

// A row that is not the item opens nothing and stamps nothing.
func TestOpenOfARowNotInThePlayOrder(t *testing.T) {
	o := newOpening(t)
	p := &playlist.Playlist{AccountID: o.who.ID, Name: "Empty", Kind: playlist.Movies}
	o.must(o.s.Playlists.Repo().Create(p, nil))
	zero := 0
	s, err := o.s.Playback.Open(o.start(func(in *service.PlaybackStart) { in.From, in.Index = p, &zero }))
	if !errors.Is(err, service.ErrNotInOrder) {
		t.Fatalf("opened %+v, %v; want ErrNotInOrder", s, err)
	}
	if open, err := o.s.Playback.Playing(o.who.ID); err != nil || len(open) != 0 {
		t.Fatalf("open sessions %v, %v; want none", open, err)
	}
	if got, _ := o.s.Playlists.Repo().Get(p.ID); got.LastPlayedAt != nil {
		t.Fatalf("stamped %v", got.LastPlayedAt)
	}
}

// Open keeps the snapshot it is given as the session's own: a retune and
// every later update replan from it, so a Cast session's WebVTT-only
// subtitles and an AirPlay display stay as the handler narrowed them.
func TestOpenKeepsTheSnapshotItIsGiven(t *testing.T) {
	o := newOpening(t)
	snap := o.snap
	snap.Subtitles, snap.Display.AirPlay = []string{"webvtt"}, true
	s, err := o.s.Playback.Open(o.start(func(in *service.PlaybackStart) { in.Snapshot = snap }))
	o.must(err)
	if got, _, ok := o.s.Playback.Live(s.ID); !ok || !reflect.DeepEqual(got, snap) {
		t.Fatalf("live snapshot %+v, %v; want %+v", got, ok, snap)
	}
}
