package item_test

import (
	"fmt"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
)

// A page asked for 0 rows holds db.DefaultLimit; one asked for
// db.NoLimit holds every row.
func TestListLimits(t *testing.T) {
	r, _, mv := setup(t)
	for i := range db.DefaultLimit + 1 {
		mustCreate(t, r, &item.Item{LibraryID: mv, Kind: item.Movie, Path: fmt.Sprintf("/m/%d", i), ParsedTitle: fmt.Sprintf("M%03d", i)})
	}
	for _, c := range []struct{ limit, offset, want int }{
		{0, 0, db.DefaultLimit},
		{db.NoLimit, 0, db.DefaultLimit + 1},
		{db.NoLimit, 100, 1},
		{5, 99, 2},
	} {
		got, err := r.List(item.Filter{LibraryID: &mv, Kind: item.Movie, Limit: c.limit, Offset: c.offset})
		if err != nil || len(got) != c.want {
			t.Fatalf("limit %d offset %d: %d rows, %v; want %d", c.limit, c.offset, len(got), err, c.want)
		}
	}
}
