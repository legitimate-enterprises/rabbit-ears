package replica_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// progressRows is the progress tables' part of what a pass read, sorted.
func progressRows(got []string) []string {
	var out []string
	for _, g := range got {
		if strings.HasPrefix(g, "playlist_progress:") || strings.HasPrefix(g, "collection_progress:") {
			out = append(out, g)
		}
	}
	slices.Sort(out)
	return out
}

// A profile's container progress reaches its own household's replica
// alone, and so does its deletion.
func TestProgressReachesItsHouseholdAlone(t *testing.T) {
	d := twoHouseholds(t)
	s := syncOf(t, d)
	v, _ := clock(t, d)
	mustExec(t, d, `INSERT INTO playlist_progress (account_id, playlist_id, entry_id, item_id, seq, started_at, changed_at)
		VALUES (uid(103), uid(501), NULL, uid(1), 2, 5, 6), (uid(112), uid(511), uid(621), uid(1), 0, 7, 8)`)
	mustExec(t, d, `INSERT INTO collection_progress (account_id, collection_id, item_id, seq, started_at, changed_at)
		VALUES (uid(103), uid(401), uid(4), 0, 5, 6)`)
	got, at := pass(t, s, uid.N(201), v, 1000, nil)
	if p := progressRows(got); !slices.Equal(p, []string{
		"collection_progress:[" + u(103) + " " + u(401) + "]=[" + u(103) + " " + u(401) + " " + u(4) + " 0 5 6]",
		"playlist_progress:[" + u(103) + " " + u(501) + "]=[" + u(103) + " " + u(501) + " <nil> " + u(1) + " 2 5 6]",
	}) {
		t.Errorf("household 201 progress %v", p)
	}
	theirs, _ := pass(t, s, uid.N(202), v, 1000, nil)
	if p := progressRows(theirs); len(p) != 1 || !strings.HasPrefix(p[0], "playlist_progress:["+u(112)) {
		t.Errorf("household 202 progress %v", p)
	}

	mustExec(t, d, `DELETE FROM playlist_progress WHERE account_id = uid(103)`)
	gone, _ := pass(t, s, uid.N(201), at, 1000, nil)
	if p := progressRows(gone); !slices.Equal(p, []string{"playlist_progress:[" + u(103) + " " + u(501) + "]=deleted"}) {
		t.Errorf("household 201 tombstones %v", p)
	}
}
