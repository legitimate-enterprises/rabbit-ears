package progress_test

import (
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/progress"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func at(n int) time.Time { return time.Date(2026, 12, 1, 0, 0, n, 0, time.UTC) }

// rows is a play order of (entry, item) pairs, entries 1x, items 10x.
func rows(pairs ...[2]int) []progress.Row {
	out := make([]progress.Row, len(pairs))
	for i, p := range pairs {
		out[i] = progress.Row{EntryID: new(uid.N(p[0])), ItemID: uid.N(p[1])}
	}
	return out
}

// Items 101 to 104 under entries 11 to 14, in that order; an anchor at
// entry e and item i with Seq s, started at 10 s and changed at 20 s.
var (
	abcd = rows([2]int{11, 101}, [2]int{12, 102}, [2]int{13, 103}, [2]int{14, 104})
	dup  = rows([2]int{11, 101}, [2]int{12, 102}, [2]int{13, 101}, [2]int{14, 103})
)

func anchor(entry, item *uid.ID, seq int) *progress.Progress {
	return &progress.Progress{EntryID: entry, ItemID: item, Seq: seq, StartedAt: at(10), ChangedAt: at(20)}
}

// Current, over each edge case of the container progress design.
func TestCurrent(t *testing.T) {
	cases := []struct {
		name     string
		p        *progress.Progress
		rows     []progress.Row
		finished map[int]int // item → seconds of its latest finish in the container
		gone     []int
		past     bool
		want     int
	}{
		{"just started: the anchor row", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, nil, nil, false, 1},
		{"anchor finished since it moved: the next row", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, map[int]int{102: 25}, nil, false, 2},
		{"a finish at the instant it moved counts", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, map[int]int{102: 20}, nil, false, 2},
		{"rewatch: a finish before it moved there is not this play's", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, map[int]int{102: 15}, nil, false, 1},
		{"a row finished earlier in the run is skipped", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, map[int]int{102: 25, 103: 12}, nil, false, 3},
		{"a row finished before the run is not", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, map[int]int{102: 25, 103: 5}, nil, false, 2},
		{"duplicate: the later row of an item finished in the run is skipped", anchor(new(uid.N(12)), new(uid.N(102)), 1), dup,
			map[int]int{101: 12, 102: 25}, nil, false, 3},
		{"duplicate: the anchor is its own entry's row", anchor(new(uid.N(13)), new(uid.N(101)), 2), dup, nil, nil, false, 2},
		{"entry gone, item kept: the item's first row", anchor(new(uid.N(19)), new(uid.N(103)), 0), abcd, nil, nil, false, 2},
		{"smart rerun reorders: the entry follows", anchor(new(uid.N(12)), new(uid.N(102)), 1),
			rows([2]int{14, 104}, [2]int{11, 101}, [2]int{13, 103}, [2]int{12, 102}), nil, nil, false, 3},
		{"anchor removed: continue from its index", anchor(nil, nil, 2), abcd, nil, nil, false, 2},
		{"anchor removed: the index is the first candidate, skipping run finishes", anchor(nil, nil, 1), abcd,
			map[int]int{102: 12}, nil, false, 2},
		{"anchor's item removed from the order: continue from its index", anchor(new(uid.N(12)), new(uid.N(109)), 1), abcd, nil, nil, false, 1},
		{"anchor hidden from the audience: the rows it sees from its index", anchor(new(uid.N(12)), new(uid.N(102)), 1),
			rows([2]int{11, 101}, [2]int{13, 103}, [2]int{14, 104}), nil, nil, false, 1},
		{"order shrank below the index: complete", anchor(nil, nil, 9), abcd, nil, nil, false, 4},
		{"anchor file missing: the next row with a file", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, nil, []int{102, 103}, false, 3},
		{"no row with a file left: complete", anchor(new(uid.N(13)), new(uid.N(103)), 2), abcd, map[int]int{103: 30}, []int{104}, false, 4},
		{"last row finished: complete", anchor(new(uid.N(14)), new(uid.N(104)), 3), abcd, map[int]int{104: 30}, nil, false, 4},
		{"skipped past the last row: complete", anchor(nil, nil, 4), abcd, nil, nil, false, 4},
		{"empty order: complete", anchor(new(uid.N(12)), new(uid.N(102)), 1), nil, nil, nil, false, 0},
		{"past the anchor, for up next, before its finish", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, nil, nil, true, 2},
		{"past the anchor skips run finishes too", anchor(new(uid.N(12)), new(uid.N(102)), 1), abcd, map[int]int{103: 12}, nil, true, 3},
	}
	for _, c := range cases {
		finished := map[uid.ID]time.Time{}
		for id, s := range c.finished {
			finished[uid.N(id)] = at(s)
		}
		missing := map[uid.ID]bool{}
		for _, id := range c.gone {
			missing[uid.N(id)] = true
		}
		unavailable := func(ids []uid.ID) (map[uid.ID]bool, error) {
			out := map[uid.ID]bool{}
			for _, id := range ids {
				out[id] = missing[id]
			}
			return out, nil
		}
		got, err := progress.Current(c.p, c.rows, finished, c.past, unavailable)
		if err != nil || got != c.want {
			t.Errorf("%s: %d, %v; want %d", c.name, got, err, c.want)
		}
	}
}
