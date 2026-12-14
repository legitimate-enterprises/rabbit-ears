package service_test

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/progress"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// More rows follow the first than SQLite binds variables in one statement.
func TestNextRowOnAPlayOrderLongerThanABindLimit(t *testing.T) {
	a := newAiring(t)
	l := &library.Library{Name: "Music", Kind: library.Music}
	a.must(a.s.Libraries.Repo().Create(l, nil))
	artist := &item.Item{LibraryID: l.ID, Kind: item.Artist, ParsedTitle: "Artist"}
	a.must(a.s.Items.Repo().Create(artist))
	album := &item.Item{LibraryID: l.ID, ParentID: &artist.ID, Kind: item.Album, ParsedTitle: "Album"}
	a.must(a.s.Items.Repo().Create(album))
	for i := range 33000 {
		n := i + 1
		a.must(a.s.Items.Repo().Create(&item.Item{LibraryID: l.ID, ParentID: &album.ID, Kind: item.Song,
			ParsedTitle: fmt.Sprintf("Song %05d", i), TrackNumber: &n}))
	}
	p := &playlist.Playlist{AccountID: a.owner.ID, Name: "Everything", Kind: playlist.Music}
	a.must(a.s.Playlists.Repo().Create(p, nil))
	a.must(a.s.Playlists.Repo().AddEntry(&playlist.Entry{PlaylistID: p.ID, ItemID: &artist.ID}, nil, nil))
	rows, err := a.s.Playlists.Repo().PlayOrder(p.ID, item.Audience{}, -1, 0)
	a.must(err)
	zero := 0
	row, at, ok, err := a.s.UpNext.NextRow(p.ID, rows[0].ItemID, &zero, item.Audience{})
	a.must(err)
	if !ok || at != 1 || row.ItemID != rows[1].ItemID {
		t.Fatalf("next = %s at %d ok %v, want %s at 1", row.ItemID, at, ok, rows[1].ItemID)
	}
}

// upNext is an airing with Harbor and Lantern, in that order, in a TMDB
// collection.
func upNext(t *testing.T) (a *airing, lantern, harbor, saga uid.ID) {
	a = newAiring(t)
	rows, err := a.s.Playlists.Repo().PlayOrder(a.playlist.ID, item.Audience{}, -1, 0)
	a.must(err)
	lantern, harbor = rows[0].ItemID, rows[1].ItemID
	c := &collection.Collection{TMDBID: 10, Name: "Saga"}
	a.must(a.s.Collections.Repo().PutTMDB(c))
	a.must(a.s.Collections.Repo().SetTMDBMovie(harbor, &c.ID))
	a.must(a.s.Collections.Repo().SetTMDBMovie(lantern, &c.ID))
	return a, lantern, harbor, c.ID
}

func wantNext(t *testing.T, got *service.NextPlay, err error, id uid.ID, index *int) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	if got == nil || got.Item.ID != id || (got.Index == nil) != (index == nil) || index != nil && *got.Index != *index {
		t.Fatalf("next %+v, want %s at %v", got, id, index)
	}
}

func wantNothing(t *testing.T, got *service.NextPlay, err error) {
	t.Helper()
	if err != nil || got != nil {
		t.Fatalf("next %+v, %v; want nothing", got, err)
	}
}

func TestAfterWithNoContainerIsTheNextOfTheItem(t *testing.T) {
	a, lantern, harbor, _ := upNext(t)
	h, err := a.s.Items.Repo().Get(harbor)
	a.must(err)
	got, err := a.s.UpNext.After(a.owner, h, nil, nil, nil)
	wantNext(t, got, err, lantern, nil)
	l, err := a.s.Items.Repo().Get(lantern)
	a.must(err)
	got, err = a.s.UpNext.After(a.owner, l, nil, nil, nil)
	wantNothing(t, got, err)
}

// In a playlist the next row plays, from its progress's anchor when the item
// is that anchor, and nothing past the last row, even with a next movie.
func TestAfterInAPlaylist(t *testing.T) {
	a, lantern, harbor, _ := upNext(t)
	a.add(a.playlist, lantern)
	a.add(a.playlist, harbor) // Lantern, Harbor, Lantern, Harbor
	l, err := a.s.Items.Repo().Get(lantern)
	a.must(err)
	h, err := a.s.Items.Repo().Get(harbor)
	a.must(err)
	one, three := 1, 3

	got, err := a.s.UpNext.After(a.owner, l, a.playlist, nil, nil)
	wantNext(t, got, err, harbor, &one)
	two := 2
	got, err = a.s.UpNext.After(a.owner, l, a.playlist, nil, &two)
	wantNext(t, got, err, harbor, &three)
	got, err = a.s.UpNext.After(a.owner, h, a.playlist, nil, &three)
	wantNothing(t, got, err)

	_, _, err = a.s.Progress.Move(progress.Playlist, a.owner.ID, a.playlist.ID, service.ProgressMove{Index: 2, ItemID: lantern}, a.now, item.Audience{})
	a.must(err)
	got, err = a.s.UpNext.After(a.owner, l, a.playlist, nil, nil)
	wantNext(t, got, err, harbor, &three)

	_, _, err = a.s.Progress.Move(progress.Playlist, a.owner.ID, a.playlist.ID, service.ProgressMove{Index: 3, ItemID: harbor}, a.now.Add(time.Second), item.Audience{})
	a.must(err)
	got, err = a.s.UpNext.After(a.owner, h, a.playlist, nil, nil)
	wantNothing(t, got, err)
}

func TestAfterAnItemNotInThePlaylistIsNothing(t *testing.T) {
	a, _, _, _ := upNext(t)
	other := a.film("Other", "PG", 90)
	o, err := a.s.Items.Repo().Get(other)
	a.must(err)
	got, err := a.s.UpNext.After(a.owner, o, a.playlist, nil, nil)
	wantNothing(t, got, err)
}

func TestAfterInACollection(t *testing.T) {
	a, lantern, harbor, saga := upNext(t)
	h, err := a.s.Items.Repo().Get(harbor)
	a.must(err)
	got, err := a.s.UpNext.After(a.owner, h, nil, &saga, nil)
	wantNext(t, got, err, lantern, nil)

	_, _, err = a.s.Progress.Move(progress.Collection, a.owner.ID, saga, service.ProgressMove{Index: 0, ItemID: harbor}, a.now, item.Audience{})
	a.must(err)
	got, err = a.s.UpNext.After(a.owner, h, nil, &saga, nil)
	wantNext(t, got, err, lantern, nil)

	other := a.film("Other", "PG", 90)
	o, err := a.s.Items.Repo().Get(other)
	a.must(err)
	if got, err := a.s.UpNext.After(a.owner, o, nil, &saga, nil); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("a movie out of the collection: %+v, %v; want not found", got, err)
	}
}

// A collection's progress anchored at its last movie ends there.
func TestAfterTheLastOfACollectionsProgressIsNothing(t *testing.T) {
	a, lantern, _, saga := upNext(t)
	_, _, err := a.s.Progress.Move(progress.Collection, a.owner.ID, saga, service.ProgressMove{Index: 1, ItemID: lantern}, a.now, item.Audience{})
	a.must(err)
	l, err := a.s.Items.Repo().Get(lantern)
	a.must(err)
	got, err := a.s.UpNext.After(a.owner, l, nil, &saga, nil)
	wantNothing(t, got, err)
}
