package replica_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// homeRows is the home_row table's part of what a pass read, sorted.
func homeRows(got []string) []string {
	var out []string
	for _, g := range got {
		if strings.HasPrefix(g, "home_row:") {
			out = append(out, g)
		}
	}
	slices.Sort(out)
	return out
}

// A profile's Home rows reach its own household's replica alone, and so does
// their deletion; the replica's profile_home_row merges them over Home's
// defaults as the server's does.
func TestHomeRowsReachTheirHouseholdAlone(t *testing.T) {
	d := twoHouseholds(t)
	s := syncOf(t, d)
	v, _ := clock(t, d)
	mustExec(t, d, `INSERT INTO home_row (account_id, kind, position, enabled) VALUES (uid(103), 'new_videos', 0, 0), (uid(112), 'on_now', 0, 1)`)
	got, at := pass(t, s, uid.N(201), v, 1000, nil)
	if h := homeRows(got); !slices.Equal(h, []string{"home_row:[" + u(103) + " new_videos]=[" + u(103) + " new_videos 0 0]"}) {
		t.Errorf("household 201 home rows %v", h)
	}
	theirs, _ := pass(t, s, uid.N(202), v, 1000, nil)
	if h := homeRows(theirs); !slices.Equal(h, []string{"home_row:[" + u(112) + " on_now]=[" + u(112) + " on_now 0 1]"}) {
		t.Errorf("household 202 home rows %v", h)
	}
	r, _ := snapshotOf(t, s, uid.N(201))
	if got := inOrder(t, r, `SELECT kind || ':' || enabled FROM profile_home_row WHERE account_id = uid(103) ORDER BY position`); !slices.Equal(got,
		[]string{"new_videos:0", "next_up:1", "on_now:1", "occasion:1", "recently_added:1"}) {
		t.Errorf("snapshot profile_home_row %v", got)
	}

	mustExec(t, d, `DELETE FROM home_row WHERE account_id = uid(103)`)
	gone, _ := pass(t, s, uid.N(201), at, 1000, nil)
	if h := homeRows(gone); !slices.Equal(h, []string{"home_row:[" + u(103) + " new_videos]=deleted"}) {
		t.Errorf("household 201 tombstones %v", h)
	}
}
