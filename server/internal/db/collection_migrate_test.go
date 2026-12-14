package db_test

import (
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// h is an id as lower(hex()) renders it.
func h(id uid.ID) string { return strings.ReplaceAll(id.String(), "-", "") }

// Accounts, households, movies and lists of the custom collections fixture.
var (
	ann, ben, kit, cal = uid.N(1), uid.N(2), uid.N(3), uid.N(4)
	home, away         = uid.N(101), uid.N(102)
	// m1 PG 1999-05-01, m2 R 2001, m3 PG 2005, m4 G 2003-01-01, m5 a bare
	// 2003, unrated.
	m1, m2, m3, m4, m5 = uid.N(301), uid.N(302), uid.N(303), uid.N(304), uid.N(305)
	saga               = uid.N(409)
	mix                = uid.N(602)
)

// customCollections is a server at schema 14 holding custom collections of
// every shape: hand-ordered, in release order, empty, of colliding names,
// smart ones with and without a sort and a limit, one longer than a rank
// digit, one of another household; a TMDB collection; a playlist holding a
// custom and a TMDB collection beside titles, a station playing it, and a
// playlist of another household left alone.
func customCollections(t *testing.T) *sql.DB {
	t.Helper()
	d := open(t)
	if err := db.MigrateTo(d, 14); err != nil {
		t.Fatal(err)
	}
	exec(t, d, `INSERT INTO account (id, kind, name, created_at, modified_at) VALUES (?, 'adult', 'Ann', 0, 0), (?, 'adult', 'Cal', 0, 0)`, ann, cal)
	exec(t, d, `INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (?, 'Home', ?, 0, 0), (?, 'Away', ?, 0, 0)`,
		home, ann, away, cal)
	exec(t, d, `UPDATE account SET household_id = CASE id WHEN ?1 THEN ?2 ELSE ?3 END`, ann, home, away)
	exec(t, d, `INSERT INTO account (id, kind, name, household_id, movie_ceiling, tv_ceiling, created_at, modified_at) VALUES
		(?, 'adult', 'Ben', ?, NULL, NULL, 0, 0), (?, 'kid', 'Kit', ?, 'PG', 'TV-Y7', 0, 0)`, ben, home, kit, home)
	exec(t, d, `INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (?, 'Movies', 'movies', 0, 0)`, uid.N(201))
	for _, m := range []struct {
		id           uid.ID
		title        string
		year         int
		date, rating any
	}{
		{m1, "Alpha", 1999, "1999-05-01", "PG"}, {m2, "Bravo", 2001, "2001-01-01", "R"}, {m3, "Charlie", 2005, "2005-01-01", "PG"},
		{m4, "Delta", 2003, "2003-01-01", "G"}, {m5, "Echo", 2003, nil, nil},
	} {
		exec(t, d, `INSERT INTO item (id, library_id, kind, parsed_title, parsed_year, added_at, created_at, modified_at)
			VALUES (?, ?, 'movie', ?, ?, 0, 0, 0)`, m.id, uid.N(201), m.title, m.year)
		if m.date != nil {
			exec(t, d, `INSERT INTO item_metadata (item_id, source, title, release_date, content_rating) VALUES (?, 'local', ?, ?, ?)`,
				m.id, m.title, m.date, m.rating)
		}
	}
	coll := func(id uid.ID, household uid.ID, name string, created, modified int, movies ...uid.ID) {
		exec(t, d, `INSERT INTO collection (id, source, household_id, name, created_at, modified_at, created_by, modified_by)
			VALUES (?, 'custom', ?, ?, ?, ?, ?, ?)`, id, household, name, created, modified, ben, ann)
		for _, m := range movies {
			exec(t, d, `INSERT INTO collection_movie (collection_id, item_id) VALUES (?, ?)`, id, m)
		}
	}
	coll(uid.N(401), home, "Faves", 100, 150, m3, m1, m2)
	exec(t, d, `UPDATE collection_movie SET position = CASE item_id WHEN ?1 THEN 0 WHEN ?2 THEN 1 ELSE 2 END WHERE collection_id = ?3`, m3, m1, uid.N(401))
	coll(uid.N(402), home, "Dates", 110, 110, m3, m1, m5, m4)
	coll(uid.N(403), home, "Empty", 120, 120)
	coll(uid.N(404), home, "Twin", 10, 10)
	coll(uid.N(406), home, "TWIN", 20, 20)
	coll(uid.N(405), home, "twin", 20, 20)
	coll(uid.N(407), home, "Late", 130, 130, m2)
	coll(uid.N(408), away, "Faves", 140, 140, m1)
	coll(uid.N(411), home, "Smart plain", 150, 150, m3, m4)
	coll(uid.N(412), home, "Smart limited", 160, 160, m1, m3)
	coll(uid.N(413), home, "Smart sorted", 170, 170)
	var big []uid.ID
	for i := range 70 {
		big = append(big, uid.N(1000+i))
		exec(t, d, `INSERT INTO item (id, library_id, kind, parsed_title, parsed_year, added_at, created_at, modified_at)
			VALUES (?, ?, 'movie', ?, 2010, 0, 0, 0)`, big[i], uid.N(201), fmt.Sprintf("Big %02d", 69-i))
	}
	coll(uid.N(414), home, "Big", 180, 180, big...)
	exec(t, d, `INSERT INTO smart_list (id, collection_id, match, sort_field, sort_descending, item_limit, created_at, modified_at, created_by, modified_by)
		VALUES (?, ?, 'all', NULL, 0, NULL, 1, 1, ?, ?), (?, ?, 'any', 'runtime', 1, 2, 1, 1, NULL, NULL), (?, ?, 'all', 'runtime', 1, NULL, 1, 1, NULL, NULL)`,
		uid.N(501), uid.N(411), ben, ben, uid.N(502), uid.N(412), uid.N(503), uid.N(413))
	exec(t, d, `INSERT INTO smart_group (id, list_id, position, match, created_at, modified_at) VALUES
		(?, ?, 0, 'any', 1, 1), (?, ?, 0, 'all', 1, 1), (?, ?, 0, 'all', 1, 1)`, uid.N(511), uid.N(501), uid.N(512), uid.N(502), uid.N(513), uid.N(503))
	exec(t, d, `INSERT INTO smart_condition (id, group_id, position, field, operator, text_value, number_value, created_at, modified_at) VALUES
		(?, ?, 0, 'year', 'ge', NULL, 2000, 1, 1), (?, ?, 1, 'genre', 'contains', 'drama', NULL, 1, 1),
		(?, ?, 0, 'title', 'contains', 'a', NULL, 1, 1), (?, ?, 0, 'hdr', 'isTrue', NULL, NULL, 1, 1)`,
		uid.N(521), uid.N(511), uid.N(522), uid.N(511), uid.N(523), uid.N(512), uid.N(524), uid.N(513))
	exec(t, d, `INSERT INTO collection (id, source, tmdb_id, name, overview, poster_path, backdrop_path, created_at, modified_at)
		VALUES (?, 'tmdb', 77, 'Saga', 'All of it', '/p.jpg', '/b.jpg', 5, 6)`, saga)
	exec(t, d, `INSERT INTO collection_movie (collection_id, item_id) VALUES (?1, ?2), (?1, ?3)`, saga, m1, m4)

	exec(t, d, `INSERT INTO playlist (id, account_id, name, kind, station_owned, created_at, modified_at) VALUES
		(?, ?, 'FAVES', 'movies', 0, 0, 0), (?, ?, 'Dates', 'movies', 1, 0, 0), (?, ?, 'Mix', 'movies', 0, 0, 0), (?, ?, 'Other', 'movies', 0, 0, 0)`,
		uid.N(600), ann, uid.N(601), ann, mix, ben, uid.N(603), cal)
	entry := func(id, playlistID uid.ID, itemID, collectionID any, rank string) {
		exec(t, d, `INSERT INTO playlist_entry (id, playlist_id, item_id, collection_id, rank, added_at, created_at, modified_at, created_by, modified_by)
			VALUES (?, ?, ?, ?, ?, 55, 55, 56, ?, ?)`, id, playlistID, itemID, collectionID, rank, ben, ben)
	}
	entry(uid.N(701), mix, m4, nil, "a0")
	entry(uid.N(702), mix, nil, uid.N(402), "a1")
	entry(uid.N(703), mix, nil, saga, "a1")
	entry(uid.N(704), mix, m1, nil, "a2")
	entry(uid.N(705), uid.N(603), m1, nil, "a5")
	exec(t, d, `INSERT INTO edition (id, item_id, created_at, modified_at) VALUES (?, ?, 0, 0)`, uid.N(901), m1)
	exec(t, d, `INSERT INTO station (id, account_id, playlist_id, name, visibility, created_at, modified_at) VALUES (?, ?, ?, 'Mix TV', 'private', 0, 0)`,
		uid.N(801), ben, mix)
	exec(t, d, `INSERT INTO station_program (id, station_id, item_id, edition_id, entry_id, loop, position, starts_at, ends_at, created_at, modified_at)
		VALUES (?, ?, ?, ?, ?, 0, 0, 0, 1, 0, 0)`, uid.N(811), uid.N(801), m1, uid.N(901), uid.N(702))
	exec(t, d, `INSERT INTO task (id, name, kind, next_run_at, created_at, modified_at) VALUES (?, 'Smart lists', 'smart', 99999, 0, 0)`, uid.N(951))
	return d
}

// converted is the playlist of owner's named name.
func converted(t *testing.T, d *sql.DB, owner uid.ID, name string) uid.ID {
	t.Helper()
	var id uid.ID
	if err := d.QueryRow(`SELECT id FROM playlist WHERE account_id = ? AND name = ? AND NOT station_owned`, owner, name).Scan(&id); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return id
}

// Every custom collection becomes a movies playlist of its household's
// adult, shared with the household to write, holding its movies in the
// order it showed them under ranks the server makes, its rules and audit
// fields carried; a playlist entry naming one becomes its movies there.
// Then only TMDB collections remain, in a schema that holds nothing else.
func TestMigrationTurnsCustomCollectionsIntoPlaylists(t *testing.T) {
	d := customCollections(t)
	before := time.Now().UnixMilli()
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	after := time.Now().UnixMilli()

	// Each list as name, kind, audit fields, smart, items in order, ranks,
	// shares; owners' other playlists as they were.
	rows := func(owner uid.ID) []string {
		return strings1(t, d, `SELECT p.name || ' ' || p.kind || ' ' || p.created_at || '/' || p.modified_at || ' ' ||
				COALESCE(NULLIF(lower(hex(p.created_by)), ''), '-') || '/' || COALESCE(NULLIF(lower(hex(p.modified_by)), ''), '-') || ' ' ||
				EXISTS (SELECT 1 FROM smart_list l WHERE l.playlist_id = p.id) || ' [' ||
				COALESCE((SELECT group_concat(lower(hex(item_id)), ',') FROM (SELECT item_id FROM playlist_entry WHERE playlist_id = p.id ORDER BY rank, id)), '') || '] [' ||
				COALESCE((SELECT group_concat(rank, ',') FROM (SELECT rank FROM playlist_entry WHERE playlist_id = p.id ORDER BY rank, id)), '') || '] ' ||
				COALESCE((SELECT group_concat(lower(hex(household_id)) || ':' || access || ':' || created_at) FROM playlist_household_share WHERE playlist_id = p.id), '-') ||
				' ' || (SELECT COUNT(*) FROM playlist_share WHERE playlist_id = p.id)
			FROM playlist p WHERE p.account_id = ? AND NOT p.station_owned AND p.name <> 'Big' ORDER BY p.name, p.created_at, p.id`, owner)
	}
	list := func(name string, created, modified int, smart int, items []uid.ID, household uid.ID) string {
		var hs, ranks []string
		for _, m := range items {
			hs = append(hs, h(m))
		}
		keys, err := playlist.NKeysBetween("", "", len(items))
		if err != nil {
			t.Fatal(err)
		}
		ranks = append(ranks, keys...)
		return fmt.Sprintf("%s movies %d/%d %s/%s %d [%s] [%s] %s:write:%d 0", name, created, modified, h(ben), h(ann), smart,
			strings.Join(hs, ","), strings.Join(ranks, ","), h(household), created)
	}
	want := []string{
		list("Dates", 110, 110, 0, []uid.ID{m1, m5, m4, m3}, home),
		list("Empty", 120, 120, 0, nil, home),
		"FAVES movies 0/0 -/- 0 [] [] - 0",
		list("Faves (collection)", 100, 150, 0, []uid.ID{m3, m1, m2}, home),
		list("Late", 130, 130, 0, []uid.ID{m2}, home),
		list("Smart limited", 160, 160, 1, []uid.ID{m1, m3}, home),
		list("Smart plain", 150, 150, 1, []uid.ID{m4, m3}, home),
		list("Smart sorted", 170, 170, 1, nil, home),
		list("TWIN (collection)", 20, 20, 0, nil, home),
		list("Twin", 10, 10, 0, nil, home),
		list("twin (collection)", 20, 20, 0, nil, home),
	}
	if got := rows(ann); !slices.Equal(got, want) {
		t.Errorf("Ann's playlists\n got %q\nwant %q", got, want)
	}
	if got, want := rows(cal), []string{list("Faves", 140, 140, 0, []uid.ID{m1}, away), "Other movies 0/0 -/- 0 [" + h(m1) + "] [a5] - 0"}; !slices.Equal(got, want) {
		t.Errorf("Cal's playlists\n got %q\nwant %q", got, want)
	}

	// The long one ranks past a's 62 keys, ordered by title within its year.
	bigID := converted(t, d, ann, "Big")
	keys, _ := playlist.NKeysBetween("", "", 70)
	var bigWant []string
	for i, k := range keys {
		bigWant = append(bigWant, h(uid.N(1069-i))+" "+k)
	}
	if got := strings1(t, d, `SELECT lower(hex(item_id)) || ' ' || rank FROM playlist_entry WHERE playlist_id = ? ORDER BY rank, id`, bigID); !slices.Equal(got, bigWant) {
		t.Errorf("Big\n got %v\nwant %v", got, bigWant)
	}
	for _, k := range strings1(t, d, `SELECT DISTINCT rank FROM playlist_entry`) {
		if err := playlist.ValidKey(k); err != nil {
			t.Errorf("rank %q: %v", k, err)
		}
	}

	// New ids are UUIDv7: a playlist's at its collection's creation, an
	// entry of a converted list at the migration, one standing in for a
	// collection entry at that entry's creation.
	for _, q := range []string{`SELECT id FROM playlist`, `SELECT id FROM playlist_entry`} {
		for _, id := range strings1(t, d, `SELECT lower(hex(id)) FROM (`+q+`)`) {
			if _, err := uid.Parse(id[:8] + "-" + id[8:12] + "-" + id[12:16] + "-" + id[16:20] + "-" + id[20:]); err != nil {
				t.Errorf("%s: %v", id, err)
			}
		}
	}
	ms := func(id uid.ID) int64 {
		var v int64
		for _, b := range id[:6] {
			v = v<<8 | int64(b)
		}
		return v
	}
	if got := ms(converted(t, d, ann, "Faves (collection)")); got != 100 {
		t.Errorf("a playlist's id time %d, want its collection's creation", got)
	}
	var entryID uid.ID
	var added, created, modified int64
	var by *uid.ID
	if err := d.QueryRow(`SELECT id, added_at, created_at, modified_at, created_by FROM playlist_entry WHERE playlist_id = ? LIMIT 1`,
		converted(t, d, ann, "Dates")).Scan(&entryID, &added, &created, &modified, &by); err != nil {
		t.Fatal(err)
	}
	if t0 := ms(entryID); t0 < before || t0 > after || added != created || created != modified || created < before || created > after || by != nil {
		t.Errorf("a converted list's entry: id at %d, added %d, created %d, modified %d, by %v; migrated in [%d, %d]",
			t0, added, created, modified, by, before, after)
	}

	// Mix: its collection entry becomes the collection's movies in its
	// order, a movie already there kept twice, the TMDB entry kept; every
	// entry is ranked anew and a new one carries the old one's audit fields.
	stand := strings.Join([]string{"55", "55", "56", h(ben), h(ben)}, " ")
	wantMix := []string{
		h(uid.N(701)) + " " + h(m4) + " - a0",
		"new " + h(m1) + " - a1 " + stand, "new " + h(m5) + " - a2 " + stand, "new " + h(m4) + " - a3 " + stand, "new " + h(m3) + " - a4 " + stand,
		h(uid.N(703)) + " - " + h(saga) + " a5",
		h(uid.N(704)) + " " + h(m1) + " - a6",
	}
	gotMix := strings1(t, d, `SELECT CASE WHEN id IN (?2, ?3, ?4) THEN lower(hex(id)) ELSE 'new' END || ' ' || COALESCE(NULLIF(lower(hex(item_id)), ''), '-') || ' ' ||
			COALESCE(NULLIF(lower(hex(collection_id)), ''), '-') || ' ' || rank ||
			CASE WHEN id IN (?2, ?3, ?4) THEN '' ELSE ' ' || added_at || ' ' || created_at || ' ' || modified_at || ' ' || lower(hex(created_by)) || ' ' || lower(hex(modified_by)) END
		FROM playlist_entry WHERE playlist_id = ?1 ORDER BY rank, id`, mix, uid.N(701), uid.N(703), uid.N(704))
	if !slices.Equal(gotMix, wantMix) {
		t.Errorf("Mix\n got %q\nwant %q", gotMix, wantMix)
	}
	for _, id := range strings1(t, d, `SELECT lower(hex(id)) FROM playlist_entry WHERE playlist_id = ? AND id NOT IN (?, ?, ?)`, mix, uid.N(701), uid.N(703), uid.N(704)) {
		var id16 uid.ID
		if err := id16.Scan(mustUnhex(t, id)); err != nil {
			t.Fatal(err)
		}
		if ms(id16) != 55 {
			t.Errorf("a stand-in entry's id time %d, want 55", ms(id16))
		}
	}
	if got := strings1(t, d, `SELECT COALESCE(NULLIF(lower(hex(entry_id)), ''), 'NULL') FROM station_program`); !slices.Equal(got, []string{"NULL"}) {
		t.Errorf("the program of the replaced entry names it: %v", got)
	}

	// Rules: each list moves to its playlist with its groups and
	// conditions; without a limit it sorts by year, as it showed.
	if got, want := strings1(t, d, `SELECT lower(hex(l.id)) || ' ' || p.name || ' ' || l.match || ' ' || COALESCE(l.sort_field, '-') || ' ' ||
			l.sort_descending || ' ' || COALESCE(l.item_limit, '-') || ' ' || COALESCE(l.play_days, '-') || ' ' || COALESCE(NULLIF(lower(hex(l.created_by)), ''), '-') || ' ' ||
			(SELECT group_concat(c.field || ':' || c.operator || ':' || COALESCE(c.text_value, c.number_value, '-'), ',')
				FROM (SELECT c.* FROM smart_group g JOIN smart_condition c ON c.group_id = g.id WHERE g.list_id = l.id ORDER BY g.position, c.position) c)
		FROM smart_list l JOIN playlist p ON p.id = l.playlist_id ORDER BY l.id`), []string{
		h(uid.N(501)) + " Smart plain all year 0 - - " + h(ben) + " year:ge:2000,genre:contains:drama",
		h(uid.N(502)) + " Smart limited any runtime 1 2 - - title:contains:a",
		h(uid.N(503)) + " Smart sorted all year 0 - - - hdr:isTrue:-",
	}; !slices.Equal(got, want) {
		t.Errorf("rules\n got %q\nwant %q", got, want)
	}
	if got := strings1(t, d, `SELECT CAST(next_run_at AS TEXT) FROM task WHERE kind = 'smart'`); !slices.Equal(got, []string{"0"}) {
		t.Errorf("the Smart lists task is not due: %v", got)
	}

	// Only the TMDB collection is left, in a schema of TMDB collections.
	if got := strings1(t, d, `SELECT lower(hex(id)) || ' ' || tmdb_id || ' ' || name || ' ' || overview || ' ' || poster_path || ' ' || backdrop_path || ' ' ||
			created_at || '/' || modified_at || ' ' || (SELECT group_concat(lower(hex(item_id)), ',') FROM (SELECT item_id FROM collection_movie WHERE collection_id = c.id ORDER BY item_id))
		FROM collection c`); !slices.Equal(got, []string{h(saga) + " 77 Saga All of it /p.jpg /b.jpg 5/6 " + h(m1) + "," + h(m4)}) {
		t.Errorf("collections %v", got)
	}
	for tb, want := range map[string][]string{
		"collection":       {"id", "tmdb_id", "name", "overview", "poster_path", "backdrop_path", "created_at", "modified_at", "sync_version"},
		"collection_movie": {"collection_id", "item_id", "sync_version"},
		"smart_list": {"id", "playlist_id", "match", "created_at", "modified_at", "created_by", "modified_by", "sync_version", "sort_field",
			"sort_descending", "item_limit", "play_days"},
	} {
		if got := strings1(t, d, `SELECT name FROM pragma_table_info(?) ORDER BY cid`, tb); !slices.Equal(got, want) {
			t.Errorf("%s columns %v, want %v", tb, got, want)
		}
	}
	var tmdbOnly int
	if err := d.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('collection') WHERE name = 'tmdb_id' AND "notnull"`).Scan(&tmdbOnly); err != nil || tmdbOnly != 1 {
		t.Errorf("collection.tmdb_id may be NULL: %v", err)
	}
	if _, err := d.Exec(`INSERT INTO smart_list (id, match, created_at, modified_at) VALUES (?, 'all', 0, 0)`, uid.N(599)); err == nil {
		t.Error("a smart list of nothing is stored")
	}
	for _, idx := range []string{"collection_sync", "collection_movie_item", "collection_movie_sync", "smart_list_sync", "playlist_entry_collection"} {
		if !slices.Contains(names(t, d, "index"), idx) {
			t.Errorf("index %s is gone", idx)
		}
	}
	if slices.Contains(names(t, d, "index"), "collection_household") {
		t.Error("collection_household is left")
	}
	exec(t, d, `DELETE FROM collection_movie WHERE collection_id = ?`, saga)
	if n := strings1(t, d, `SELECT CAST(COUNT(*) AS TEXT) FROM collection`); !slices.Equal(n, []string{"0"}) {
		t.Errorf("a TMDB collection left empty stays: %v", n)
	}
}

// A kid sees a converted collection's playlist as it saw the collection:
// one holding a movie it may see, and neither an empty one nor one of
// movies it may not see.
func TestMigratedCollectionsShowKidsWhatTheyShowedThem(t *testing.T) {
	d := customCollections(t)
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	who, err := account.New(d).Get(kit)
	if err != nil {
		t.Fatal(err)
	}
	lists := playlist.New(d)
	listed, err := lists.List(kit, "", service.AudienceFor(who), 100, 0)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range listed {
		got = append(got, p.Name)
	}
	// Big's movies are unrated; Late's is R; Empty, Smart sorted and the
	// twins hold none. These are the collections the kid saw before.
	if want := []string{"Dates", "Faves (collection)", "Smart limited", "Smart plain"}; !slices.Equal(got, want) {
		t.Errorf("the kid lists %v, want %v", got, want)
	}
	for _, name := range []string{"Late", "Empty", "Big"} {
		if ok, err := lists.Plays(converted(t, d, ann, name), service.AudienceFor(who)); err != nil || ok {
			t.Errorf("%s plays something to the kid: %v %v", name, ok, err)
		}
	}
	if access, err := lists.Access(converted(t, d, ann, "Late"), kit); err != nil || access != playlist.Read {
		t.Errorf("the kid's share of Late: %q %v", access, err)
	}
	if access, err := lists.Access(converted(t, d, ann, "Late"), ben); err != nil || access != playlist.Write {
		t.Errorf("Ben's share of Late: %q %v", access, err)
	}
}

func mustUnhex(t *testing.T, s string) []byte {
	t.Helper()
	b := make([]byte, len(s)/2)
	if _, err := fmt.Sscanf(s, "%x", &b); err != nil {
		t.Fatal(err)
	}
	return b
}
