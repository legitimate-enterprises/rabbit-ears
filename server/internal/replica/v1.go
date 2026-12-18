// Package replica defines what a device's local copy of the server holds,
// the projection, and keeps every row of it versioned so a client can catch
// up from any version it holds.
package replica

import (
	"slices"
	"strings"

	"github.com/rabbitears-media/server/server/internal/item"
)

// Schema is one version of the projection. The triggers, and the diffs and
// snapshots clients read, all derive from it.
type Schema struct {
	Version int
	Tables  []Table
	// Unsynced holds, per source table, the columns no replica column reads.
	// Every column of a source is read or listed here, so a new one is a
	// decision.
	Unsynced map[string][]string
	// Defines holds, per server table, the changes that alter which rows
	// some household's replica holds in a way no diff carries. A table here
	// without a Table is watched for those changes alone.
	Defines map[string]Defines
	// NotSynced is every other server table.
	NotSynced []string
	// Rereads lists the changes that alter a column one table derives from
	// another, or which rows a household holds, which re-send its rows.
	Rereads []Reread
	// Leaves lists the deletions after which rows may leave a household's
	// scope without being deleted.
	Leaves []Leave
}

// Leave names the deletions from the server table Source after which rows
// of the server table Table may have left some household's scope. Rows,
// over the deleted row, selects each such row's key and that household's
// id, as k1 onward: the row is buried for that household alone, its id in
// the key part after the row's key, and that tombstone reaches it only
// while the row stays out of its scope, and, once the row is deleted, only
// where the row's own tombstone does not.
type Leave struct {
	Source, Table string
	Rows          func(row string) string
}

// Reread names the changes to the server table Source, a change of Update's
// columns or, if Rows, an insert or delete, that re-send the rows of Table's
// Source that Where selects.
type Reread struct {
	Source string
	Update []string
	Rows   bool
	Table  string
	// Where is the condition over Table's row that the Source row, OLD or
	// NEW, selects it by.
	Where func(row string) string
	// Leave is whether the change may also take those rows out of a
	// household's scope: before it, each household holding one is addressed
	// a tombstone of it, which reaches the household only while the row
	// stays out of its scope.
	Leave bool
}

// Table is one table of the replica, read from one server table.
type Table struct {
	Name   string
	Source string
	// Key is Source's primary key, which the replica table shares.
	Key  []string
	Cols []Col
	// Scope is the condition a Source row meets to be in a household's
	// replica, ?1 being the household's id; empty, every row is.
	Scope string
	// TombScope is the condition, over sync_tombstone's k1 to k3, a
	// tombstone of a deleted Source row meets to reach a household; empty,
	// every one does. reach decides one addressed to a household.
	TombScope string
}

// Col is one replica column: Expr over the Source row, reading only the
// Source columns in Watch.
type Col struct {
	Name, Expr string
	Watch      []string
	// Type is the declared type of a column Expr derives, which no Source
	// column of its name declares.
	Type string
}

// Defines names the changes to a server table that make clients snapshot.
type Defines struct {
	Rows   bool     // inserting or deleting a row, or changing its key
	Update []string // changing one of these columns
	// When, if set, is the condition over the row, OLD or NEW, a change
	// above alters a scope only for.
	When func(row string) string
	// Households, if set, selects over the changed row, NEW, the households
	// that snapshot; otherwise every household does.
	Households func(row string) string
}

func plain(names ...string) []Col {
	cols := make([]Col, len(names))
	for i, n := range names {
		cols[i] = Col{Name: n, Expr: n, Watch: []string{n}}
	}
	return cols
}

// editors are a row's created_by and modified_by, each only when the
// household relates to that profile: no one learns the id of a stranger who
// edited what reaches them.
var editors = func() []Col {
	var out []Col
	for _, c := range []string{"created_by", "modified_by"} {
		out = append(out, Col{Name: c, Expr: `CASE WHEN ` + c + ` IN (` + related + `) THEN ` + c + ` END`, Watch: []string{c}})
	}
	return out
}()

// fileName is the last element of the path in column c, all a member sees of
// a path on the server.
func fileName(c string) string {
	return `substr(` + c + `, length(rtrim(` + c + `, replace(` + c + `, '/', ''))) + 1)`
}

// artPath is a metadata image as a member sees it: TMDB's path whole, since
// it names TMDB's image; one in a store as its address there, "store/name";
// any other, a file on the server, by its name.
func artPath(c string) Col {
	return Col{Name: c, Expr: `CASE WHEN source = 'remote' AND provider = 'tmdb' THEN ` + c + ` WHEN ` + item.StoreRef(c) + ` <> '' THEN ` +
		item.StoreRef(c) + ` ELSE ` + fileName(c) + ` END`,
		Watch: []string{c, "source", "provider"}}
}

// kidsContent is an item's audience as the flag before it read, for the
// clients that read that flag: on a channel 1 when it is for everyone or
// for kids, on any other item 1 when it is for kids and 0 when it is for
// everyone or adults; NULL where it has none.
var kidsContent = Col{Name: "kids_content", Type: "INTEGER", Watch: []string{"audience", "kind"},
	Expr: `CASE WHEN kind = 'channel' THEN CASE WHEN audience IN ('` + item.ForEveryone + `','` + item.ForKids + `') THEN 1 END
		ELSE audience = '` + item.ForKids + `' END`}

// shownAudience is item.ShownAudience over an item row, whose rating it
// reads from item_shown: NULL on a kind with no audience.
var shownAudience = Col{Name: "shown_audience", Type: "TEXT", Watch: []string{"audience", "kind"}, Expr: func() string {
	rating := `(SELECT s.content_rating FROM item_shown s WHERE s.item_id = item.id)`
	list := func(ratings []string) string { return `('` + strings.Join(ratings, `','`) + `')` }
	out := `CASE`
	for _, kind := range []string{item.Movie, item.Show} {
		out += ` WHEN kind = '` + kind + `' THEN COALESCE(audience, CASE WHEN ` + rating + ` IN ` + list(item.KidsRatings[kind]) +
			` THEN '` + item.ForKids + `' WHEN ` + rating + ` IN ` + list(item.EveryoneRatings[kind]) +
			` THEN '` + item.ForEveryone + `' ELSE '` + item.ForAdults + `' END)`
	}
	return out + ` WHEN kind = '` + item.Channel + `' THEN COALESCE(audience, '` + item.ForAdults + `') END`
}()}

// Scope fragments, each a SELECT of ids for the household ?1.
const (
	// members are the profiles a device of the household can be.
	members = `SELECT account_id FROM membership WHERE household_id = ?1`
	// owned are the playlists members own, playlists those and the ones that
	// reach them.
	owned     = `SELECT id FROM playlist WHERE account_id IN (` + members + `)`
	playlists = owned + ` UNION SELECT playlist_id FROM playlist_reach WHERE account_id IN (` + members + `)`
	// incoming are the friend requests to members, those sent to the email
	// of one other than its sender.
	incoming = `SELECT r.id FROM friend_request r JOIN account a ON a.email = r.email AND a.id <> r.from_id
		WHERE a.id IN (` + members + `)`
	// offered are the profile offers to members, those sent to the email of
	// one other than its sender.
	offered = `SELECT o.id FROM profile_offer o JOIN account a ON a.email = o.email AND a.id <> o.from_id
		WHERE a.id IN (` + members + `)`
	// friends are the members' friends.
	friends = `SELECT b_id FROM friendship WHERE a_id IN (` + members + `)
		UNION SELECT a_id FROM friendship WHERE b_id IN (` + members + `)`
	// related are who shares a household with a member, members among them,
	// and members' friends.
	related = `SELECT m2.account_id FROM membership m1 JOIN membership m2 ON m2.household_id = m1.household_id
			WHERE m1.account_id IN (` + members + `)
		UNION ` + friends
	// stations are those a member owns or may tune to, as station.SeenOf.
	stations = `SELECT s.id FROM station s JOIN account a ON a.id = s.account_id
		WHERE s.account_id IN (` + members + `) OR s.visibility = 'server' OR s.visibility = 'household' AND a.household_id = ?1`
	// aired are the playlists of those stations, which one of another
	// household brings without its owner's other playlists.
	aired = `SELECT playlist_id FROM station WHERE id IN (` + stations + `)`
)

var (
	// known are members and the accounts some member may see: no other
	// person reaches the replica.
	known = members + ` UNION SELECT account_id FROM account_visible WHERE profile_id IN (` + members + `)`
	// households are the ones REST names to members: this one, members'
	// households, known friends' own and those offering members a profile.
	households = `SELECT ?1 UNION SELECT household_id FROM membership WHERE account_id IN (` + members + `)
		UNION SELECT household_id FROM account WHERE id IN (` + friends + `) AND id IN (` + known + `)
		UNION SELECT household_id FROM profile_offer WHERE id IN (` + offered + `)`
)

// V1 is sync schema 1. It carries only what the REST API shows a household
// member who is not an admin, and never a secret, a path on the server or
// an image's bytes. Catalog tables are whole: an adult sees every title.
var V1 = Schema{
	Version: 1,
	Tables: []Table{
		{Name: "library", Source: "library", Key: []string{"id"}, Cols: plain("id", "name", "kind")},
		{Name: "item", Source: "item", Key: []string{"id"}, Cols: append(plain("id", "library_id", "parent_id", "kind", "parsed_title",
			"parsed_year", "season_number", "episode_number", "disc_number", "track_number", "artist_id", "sort_title", "added_at",
			"audience", "explicit"), kidsContent, shownAudience)},
		{Name: "item_metadata", Source: "item_metadata", Key: []string{"item_id", "source"}, Cols: append(plain("item_id", "source",
			"provider", "provider_id", "status", "title", "overview", "release_date", "runtime_minutes", "content_rating", "external_id",
			"published_at"), artPath("poster_path"), artPath("backdrop_path"),
			// item_shown reads them, and they change with every refresh.
			Col{Name: "fetched_at", Expr: "NULL"}, Col{Name: "retry_at", Expr: "NULL"})},
		{Name: "item_genre", Source: "item_genre", Key: []string{"item_id", "genre_id", "source"}, Cols: plain("item_id", "genre_id", "source")},
		{Name: "genre", Source: "genre", Key: []string{"id"}, Cols: plain("id", "name", "tmdb_id")},
		{Name: "person", Source: "person", Key: []string{"id"}, Cols: append(plain("id", "tmdb_id", "name", "profile_path"),
			Col{Name: "headshot_url", Expr: `CASE WHEN COALESCE(profile_path, '') <> '' THEN '` + item.ArtURL + `w185' || profile_path END`,
				Watch: []string{"profile_path"}, Type: "TEXT"})},
		{Name: "credit", Source: "credit", Key: []string{"id"}, Cols: plain("id", "item_id", "person_id", "kind", "character", "job",
			"department", "position")},
		{Name: "item_keyword", Source: "item_keyword", Key: []string{"item_id", "keyword_id"}, Cols: plain("item_id", "keyword_id")},
		{Name: "edition", Source: "edition", Key: []string{"id"}, Cols: plain("id", "item_id", "tag", "runtime_ms")},
		{Name: "edition_file", Source: "edition_file", Key: []string{"edition_id", "media_file_id"}, Cols: plain("edition_id", "media_file_id")},
		{Name: "media_file", Source: "media_file", Key: []string{"id"}, Cols: plain("id", "size_bytes", "container", "duration_ms",
			"bitrate", "missing_at")},
		{Name: "track", Source: "track", Key: []string{"id"}, Cols: plain("id", "media_file_id", "stream_index", "kind", "codec",
			"profile", "level", "language", "title", "is_default", "is_forced", "bitrate", "width", "height", "frame_rate", "bit_depth",
			"pixel_format", "color_primaries", "color_transfer", "hdr_format", "channels", "channel_layout", "sample_rate",
			"subtitle_is_text")},
		{Name: "chapter", Source: "chapter", Key: []string{"id"}, Cols: plain("id", "media_file_id", "position", "start_ms", "end_ms", "title")},
		// Only active occasions. One without a month and day names, as its
		// holiday, the key of its dates in the snapshot's holiday_date.
		{Name: "occasion", Source: "occasion", Key: []string{"id"}, Cols: append(plain("id", "name"),
			append([]Col{{Name: "holiday", Expr: `CASE WHEN month IS NULL THEN ` + holidayKey("id") + ` END`, Watch: []string{"month"}, Type: "TEXT"}},
				slices.Concat(plain("month", "day", "days_before", "days_after", "color1", "color2", "color3", "created_at", "modified_at"),
					editors, plain("wash_strength", "wash_brightness", "wash_sharpness", "wash_reach"))...)...),
			Scope: `active AND ?1 IS NOT NULL`},
		{Name: "occasion_keyword", Source: "occasion_keyword", Key: []string{"occasion_id", "keyword_id"}, Cols: plain("occasion_id", "keyword_id"),
			Scope: activeOccasion},
		{Name: "occasion_item", Source: "occasion_item", Key: []string{"occasion_id", "item_id"}, Cols: plain("occasion_id", "item_id"),
			Scope: activeOccasion},
		{Name: "occasion_exclusion", Source: "occasion_exclusion", Key: []string{"occasion_id", "item_id"}, Cols: plain("occasion_id", "item_id"),
			Scope: activeOccasion},
		{Name: "occasion_phrase", Source: "occasion_phrase", Key: []string{"occasion_id", "phrase"}, Cols: plain("occasion_id", "phrase"),
			Scope: activeOccasion},
		// Admin settings, but item_shown and metadata_setting read them and
		// every item response shows their effect.
		{Name: "server_info", Source: "server_info", Key: []string{"id"}, Cols: plain("id", "name", "metadata_source", "metadata_mode")},

		{Name: "collection", Source: "collection", Key: []string{"id"}, Cols: plain("id", "tmdb_id", "name", "overview", "poster_path",
			"backdrop_path", "created_at", "modified_at")},
		{Name: "collection_movie", Source: "collection_movie", Key: []string{"collection_id", "item_id"}, Cols: plain("collection_id", "item_id")},

		{Name: "household", Source: "household", Key: []string{"id"}, Cols: append(plain("id", "name", "adult_id", "created_at", "modified_at"),
			editors...),
			Scope: `id IN (` + households + `)`},
		{Name: "account", Source: "account", Key: []string{"id"}, Cols: slices.Concat(plain("id", "kind", "email", "name", "is_admin",
			"household_id", "birthday", "filter_mode", "movie_ceiling", "tv_ceiling", "revoked_at", "created_at", "modified_at"),
			editors, plain("hide_kids_content", "color", "no_autoplay", "skip_forward_seconds", "skip_back_seconds",
				"audio_language", "subtitle_language"),
			[]Col{{Name: "has_pin", Expr: `COALESCE(pin_hash, '') <> ''`, Watch: []string{"pin_hash"}}, pending}),
			Scope: `id IN (` + members + `)`},
		// The other accounts members see, as a share shows them.
		{Name: "account_card", Source: "account", Key: []string{"id"}, Cols: append(plain("id", "name", "kind", "color", "household_id",
			"revoked_at"), pending), Scope: `id IN (` + known + `)`},
		// The email of members' friends, which no other account card shows.
		{Name: "friend_card", Source: "account", Key: []string{"id"}, Cols: plain("id", "email"),
			Scope: `id IN (` + friends + `) AND id IN (` + known + `)`},
		// Each member paired with each account it may see.
		{Name: "account_visible", Source: "account_visible", Key: []string{"profile_id", "account_id"}, Cols: plain("profile_id", "account_id"),
			Scope:     `profile_id IN (` + members + `)`,
			TombScope: `0`},
		{Name: "household_member", Source: "household_member", Key: []string{"household_id", "account_id"},
			Cols: plain("household_id", "account_id"), Scope: `household_id = ?1 OR account_id IN (` + members + `)`,
			TombScope: `k1 IN (` + households + `) OR k2 IN (` + known + `)`},
		// Nothing writes adult_link. It stays, empty: a client built for
		// schema 1 discards a replica that lacks it.
		{Name: "adult_link", Source: "adult_link", Key: []string{"a_id", "b_id"}, Cols: plain("a_id", "b_id", "tv", "created_at"),
			Scope:     `a_id IN (` + members + `) OR b_id IN (` + members + `)`,
			TombScope: `k1 IN (` + known + `) OR k2 IN (` + known + `)`},
		{Name: "friendship", Source: "friendship", Key: []string{"a_id", "b_id"}, Cols: plain("a_id", "b_id", "created_at"),
			Scope:     `(a_id IN (` + members + `) OR b_id IN (` + members + `)) AND a_id IN (` + known + `) AND b_id IN (` + known + `)`,
			TombScope: `k1 IN (` + known + `) OR k2 IN (` + known + `)`},
		// Members' own requests, as they sent them: whatever the receiver
		// does, none of these columns changes.
		{Name: "friend_request", Source: "friend_request", Key: []string{"id"}, Cols: plain("id", "from_id", "email", "created_at",
			"expires_at"), Scope: `from_id IN (` + members + `)`},
		// The requests to members, to_id being the member asked.
		{Name: "friend_request_in", Source: "friend_request", Key: []string{"id"}, Cols: append(plain("id", "from_id", "created_at",
			"expires_at"), Col{Name: "to_id", Expr: `(SELECT a.id FROM account a WHERE a.email = friend_request.email)`,
			Watch: []string{"email"}, Type: "BLOB"}), Scope: `id IN (` + incoming + `)`},
		// Its tombstones reach the decliner's households alone, so no
		// sender learns of a decline from one.
		{Name: "friend_request_decline", Source: "friend_request_decline", Key: []string{"account_id", "request_id"},
			Cols: plain("account_id", "request_id", "created_at"), Scope: `account_id IN (` + members + `)`,
			TombScope: `k1 IN (` + members + `)`},
		// The household's own offers, as they were sent: whatever the
		// receiver does, none of these columns changes. to_id is always
		// NULL; a client built for schema 1 discards a replica without it.
		{Name: "profile_offer", Source: "profile_offer", Key: []string{"id"}, Cols: append(plain("id", "profile_id", "household_id",
			"from_id", "email", "created_at", "expires_at", "modified_at", "created_by", "modified_by"),
			Col{Name: "to_id", Expr: `NULL`, Type: "BLOB"}), Scope: `household_id = ?1`},
		// The offers to members, to_id being the member offered to.
		{Name: "profile_offer_in", Source: "profile_offer", Key: []string{"id"}, Cols: append(plain("id", "profile_id", "household_id",
			"from_id", "created_at", "expires_at"), Col{Name: "to_id", Expr: `(SELECT a.id FROM account a WHERE a.email = profile_offer.email)`,
			Watch: []string{"email"}, Type: "BLOB"}), Scope: `id IN (` + offered + `)`},
		// Its tombstones reach the decliner's households alone, so no
		// offering household learns of a decline from one.
		{Name: "profile_offer_decline", Source: "profile_offer_decline", Key: []string{"account_id", "offer_id"},
			Cols: plain("account_id", "offer_id", "created_at"), Scope: `account_id IN (` + members + `)`,
			TombScope: `k1 IN (` + members + `)`},
		{Name: "account_allow", Source: "account_allow", Key: []string{"account_id", "item_id"}, Cols: plain("account_id", "item_id"),
			Scope: `account_id IN (` + members + `)`, TombScope: `k1 IN (` + members + `) OR ` + gone("k1", "account")},
		{Name: "watch_state", Source: "watch_state", Key: []string{"account_id", "item_id"}, Cols: plain("account_id", "item_id",
			"position_ms", "watched", "play_count", "last_played_at", "changed_at", "edition_id"),
			Scope: `account_id IN (` + members + `)`, TombScope: `k1 IN (` + members + `) OR ` + gone("k1", "account")},
		// A member's place in a playlist or collection; the client derives
		// what plays next from it as getPlaylistProgress does.
		{Name: "playlist_progress", Source: "playlist_progress", Key: []string{"account_id", "playlist_id"}, Cols: plain("account_id",
			"playlist_id", "entry_id", "item_id", "seq", "started_at", "changed_at"),
			Scope: `account_id IN (` + members + `)`, TombScope: `k1 IN (` + members + `) OR ` + gone("k1", "account")},
		{Name: "collection_progress", Source: "collection_progress", Key: []string{"account_id", "collection_id"}, Cols: plain("account_id",
			"collection_id", "item_id", "seq", "started_at", "changed_at"),
			Scope: `account_id IN (` + members + `)`, TombScope: `k1 IN (` + members + `) OR ` + gone("k1", "account")},
		{Name: "favorite", Source: "favorite", Key: []string{"account_id", "item_id"}, Cols: plain("account_id", "item_id", "created_at"),
			Scope: `account_id IN (` + members + `)`, TombScope: `k1 IN (` + members + `) OR ` + gone("k1", "account")},
		{Name: "favorite_playlist", Source: "favorite_playlist", Key: []string{"account_id", "playlist_id"},
			Cols:  plain("account_id", "playlist_id", "created_at"),
			Scope: `account_id IN (` + members + `)`, TombScope: `k1 IN (` + members + `) OR ` + gone("k1", "account")},
		{Name: "favorite_collection", Source: "favorite_collection", Key: []string{"account_id", "collection_id"},
			Cols:  plain("account_id", "collection_id", "created_at"),
			Scope: `account_id IN (` + members + `)`, TombScope: `k1 IN (` + members + `) OR ` + gone("k1", "account")},
		{Name: "home_row", Source: "home_row", Key: []string{"account_id", "kind"}, Cols: plain("account_id", "kind", "position", "enabled"),
			Scope: `account_id IN (` + members + `)`, TombScope: `k1 IN (` + members + `) OR ` + gone("k1", "account")},
		// station_owned is not in a response, but which playlists the lists
		// leave out is.
		// owner_id replaces account_id, which schema 1 keeps never NULL.
		{Name: "playlist", Source: "playlist", Key: []string{"id"}, Cols: slices.Concat(plain("id"), ownerCol("account_id", "account_id"),
			plain("name", "kind", "last_played_at", "created_at", "modified_at"), editors, plain("station_owned"),
			ownerCol("owner_id", "account_id")), Scope: `id IN (` + playlists + ` UNION ` + aired + `)`},
		{Name: "playlist_entry", Source: "playlist_entry", Key: []string{"id"}, Cols: slices.Concat(plain("id", "playlist_id", "item_id",
			"collection_id", "rank", "added_at", "edition_id", "created_at", "modified_at"), editors), Scope: `playlist_id IN (` + playlists + ` UNION ` + aired + `)`},
		// A smart list's rules are not synced: clients read which lists are
		// smart, and their titles from playlist_entry.
		{Name: "smart_list", Source: "smart_list", Key: []string{"id"}, Cols: plain("id", "playlist_id", "created_at"),
			Scope: `playlist_id IN (` + playlists + ` UNION ` + aired + `)`},
		{Name: "playlist_share", Source: "playlist_share", Key: []string{"playlist_id", "account_id"},
			Cols:      plain("playlist_id", "account_id", "access", "created_at"),
			Scope:     `account_id IN (` + members + `) OR playlist_id IN (` + owned + `)`,
			TombScope: `k1 IN (` + playlists + `) OR k2 IN (` + known + `)`},
		{Name: "playlist_household_share", Source: "playlist_household_share", Key: []string{"playlist_id", "household_id"},
			Cols:      plain("playlist_id", "household_id", "access", "created_at"),
			Scope:     `household_id = ?1 OR playlist_id IN (` + owned + `)`,
			TombScope: `k1 IN (` + playlists + `) OR k2 IN (` + households + `)`},
		// owner_household_id is the owner's household, whose account
		// another household's replica lacks. owner_id and it replace
		// account_id and household_id, which schema 1 keeps never NULL.
		{Name: "station", Source: "station", Key: []string{"id"}, Cols: slices.Concat(plain("id"), ownerCol("account_id", "account_id"),
			plain("playlist_id", "name", "shuffled", "visibility", "rating", "loop", "created_at", "modified_at"), editors, plain("timing"),
			ownerCol("household_id", ownerHousehold), ownerCol("owner_id", "account_id"), ownerCol("owner_household_id", ownerHousehold)),
			Scope: `id IN (` + stations + `)`},
		{Name: "station_day", Source: "station_day", Key: []string{"station_id", "weekday"}, Cols: plain("station_id", "weekday"),
			Scope: `station_id IN (` + stations + `)`, TombScope: `k1 IN (` + stations + `) OR ` + gone("k1", "station")},
		{Name: "station_time", Source: "station_time", Key: []string{"id"}, Cols: plain("id", "station_id", "from_minute", "to_minute"),
			Scope: `station_id IN (` + stations + `)`},
		{Name: "station_program", Source: "station_program", Key: []string{"id"}, Cols: plain("id", "station_id", "item_id",
			"edition_id", "entry_id", "loop", "position", "starts_at", "ends_at"), Scope: `station_id IN (` + stations + `)`},
		{Name: "station_loop", Source: "station_loop", Key: []string{"station_id", "position"}, Cols: plain("station_id", "position",
			"entry_id", "item_id"), Scope: `station_id IN (` + stations + `)`,
			TombScope: `k1 IN (` + stations + `) OR ` + gone("k1", "station")},
		// item_id NULL marks an uploaded image.
		{Name: "cover", Source: "cover", Key: []string{"id"}, Cols: plain("id", "playlist_id", "station_id", "item_id", "backdrop",
			"created_at"), Scope: `playlist_id IN (` + playlists + `) OR station_id IN (` + stations + `)`},
		// The household's devices share one replica; each keeps its own.
		{Name: "download", Source: "download", Key: []string{"id"}, Cols: plain("id", "device_id", "account_id", "item_id",
			"edition_id", "media_file_id", "quality", "created_at", "modified_at", "created_by", "modified_by"),
			Scope: `device_id IN (SELECT id FROM device WHERE household_id = ?1)`},
	},
	Unsynced: map[string][]string{
		"library": {"scan_hour", "watch_files", "last_scanned_at", "created_at", "modified_at", "created_by", "modified_by"},
		// A system row's audit columns move with every scan and probe
		// (item.Update rewrites modified_at on each), and no member reads them.
		"item":            {"path", "created_at", "modified_at"},
		"item_metadata":   {"fetched_at", "retry_at", "sidecar_stamp", "identity_stamp"},
		"media_file":      {"path", "file_modified_at", "created_at", "modified_at", "probed_at", "previews_failed_for", "probe_failed_at", "probe_error", "fingerprint"},
		"genre":           {"created_at", "modified_at"},
		"person":          {"created_at", "modified_at"},
		"credit":          {"created_at", "modified_at"},
		"edition":         {"created_at", "modified_at"},
		"track":           {"dv_profile", "created_at", "modified_at"},
		"chapter":         {"thumbnail_path", "created_at", "modified_at"},
		"station_program": {"created_at", "modified_at"},
		"server_info": {"created_at", "modified_at", "tasks_paused", "tmdb_key", "gravatar", "read_ahead_seconds", "max_transcodes",
			"transcode_cache_cap_bytes", "requests_enabled", "requests_auto_approve", "email_enabled", "smtp_host", "smtp_port", "smtp_encryption", "smtp_username", "smtp_password",
			"email_from", "server_id", "tls_key", "tls_certificate", "created_by", "modified_by"},
		"account":          {"pin_failures", "pin_locked_until"},
		"household_member": {"created_at"},
		// A station's time range and a cover show no audit field in a
		// response.
		"station_time": {"created_at", "modified_at", "created_by", "modified_by"},
		"cover":        {"jpeg", "modified_at", "created_by", "modified_by"},
		"download":     {"conversion_id"},
		// A request is never edited; who made it is its sender.
		"friend_request": {"modified_at", "created_by", "modified_by"},
		// Editing the rules changes no synced row.
		"smart_list": {"match", "modified_at", "created_by", "modified_by", "sort_field", "sort_descending", "item_limit", "play_days"},
		// Every occasion a replica holds is active.
		"occasion": {"active"},
	},
	Defines: map[string]Defines{
		"adult_link": {Rows: true, Update: []string{"tv"}},
		// A device moving brings it a replica of another household, whose
		// version means nothing to the one it moves to.
		"device":   {Update: []string{"household_id"}, Households: func(row string) string { return `SELECT ` + row + `.household_id` }},
		"occasion": {Update: []string{"active"}},
		// A snapshot alone carries the dates, as holiday_date.
		"occasion_date": {Rows: true, Update: []string{"at"}},
	},
	// item_shown, which shown_audience reads, takes a movie's or show's
	// rating from its metadata rows by the server's metadata setting.
	Rereads: slices.Concat(joins("household_member", "account_id", "household_id", nil), joins("account", "id", "household_id", []string{"household_id"}),
		shares("playlist_share", "account_id"), shares("playlist_household_share", "household_id"), []Reread{
			{Source: "item_metadata", Rows: true, Update: []string{"item_id", "source", "content_rating"}, Table: "item",
				Where: func(row string) string { return `id = ` + row + `.item_id` }},
			{Source: "server_info", Update: []string{"metadata_source", "metadata_mode"}, Table: "item",
				Where: func(string) string { return `kind IN ('` + item.Movie + `','` + item.Show + `')` }},
			// A pair made or ended changes who knows the account it names: its
			// card, households and friendships, the owner of its playlists and
			// stations, and the editor of the people rows it edited.
			{Source: "account_visible", Rows: true, Table: "account",
				Where: func(row string) string { return `id = ` + row + `.account_id OR ` + editedByAccount(row) }},
			{Source: "account_visible", Rows: true, Table: "household",
				Where: func(row string) string {
					return `id IN (SELECT household_id FROM membership WHERE account_id = ` + row + `.account_id) OR ` + editedByAccount(row)
				}},
			{Source: "account_visible", Rows: true, Table: "friendship",
				Where: func(row string) string { return row + `.account_id IN (a_id, b_id)` }},
			{Source: "account_visible", Rows: true, Table: "playlist", Where: func(row string) string { return `account_id = ` + row + `.account_id` }},
			{Source: "account_visible", Rows: true, Table: "station", Where: func(row string) string { return `account_id = ` + row + `.account_id` }},
			{Source: "account_visible", Rows: true, Table: "occasion", Where: editedByAccount},
			// A friendship made or ended changes the friend cards of the two,
			// their own households, and the editors their households are named.
			{Source: "friendship", Rows: true, Table: "account", Where: func(row string) string { return `id IN (` + row + `.a_id, ` + row + `.b_id)` }},
			{Source: "friendship", Rows: true, Table: "household", Leave: true, Where: func(row string) string {
				return `id IN (SELECT household_id FROM account WHERE id IN (` + row + `.a_id, ` + row + `.b_id))`
			}},
			{Source: "friendship", Rows: true, Table: "playlist", Where: editedBy},
			{Source: "friendship", Rows: true, Table: "playlist_entry", Where: editedBy},
			{Source: "friendship", Rows: true, Table: "station", Where: editedBy},
			// email names who a request or an offer is to, and so which
			// households offer a profile.
			{Source: "account", Update: []string{"email"}, Table: "friend_request", Where: byEmail, Leave: true},
			{Source: "account", Update: []string{"email"}, Table: "profile_offer", Where: byEmail, Leave: true},
			{Source: "account", Update: []string{"email"}, Table: "household", Leave: true, Where: func(row string) string {
				return `id IN (SELECT household_id FROM profile_offer WHERE ` + byEmail(row) + `)`
			}},
			{Source: "profile_offer", Rows: true, Update: []string{"household_id", "email"}, Table: "household", Where: is("id", "household_id"),
				Leave: true},
			// A playlist's owner's households hold it and what is its.
			{Source: "playlist", Update: []string{"account_id"}, Table: "playlist", Where: is("id", "id"), Leave: true},
			{Source: "playlist", Update: []string{"account_id"}, Table: "playlist_entry", Where: is("playlist_id", "id"), Leave: true},
			{Source: "playlist", Update: []string{"account_id"}, Table: "smart_list", Where: is("playlist_id", "id"), Leave: true},
			{Source: "playlist", Update: []string{"account_id"}, Table: "cover", Where: is("playlist_id", "id"), Leave: true},
			{Source: "playlist", Update: []string{"account_id"}, Table: "playlist_share", Where: is("playlist_id", "id"), Leave: true},
			{Source: "playlist", Update: []string{"account_id"}, Table: "playlist_household_share", Where: is("playlist_id", "id"), Leave: true},
			// Who may tune to a station holds it, what is its, and its playlist.
			{Source: "station", Rows: true, Update: stationScope, Table: "station", Where: is("id", "id"), Leave: true},
			{Source: "station", Rows: true, Update: stationScope, Table: "station_day", Where: is("station_id", "id"), Leave: true},
			{Source: "station", Rows: true, Update: stationScope, Table: "station_time", Where: is("station_id", "id"), Leave: true},
			{Source: "station", Rows: true, Update: stationScope, Table: "station_program", Where: is("station_id", "id"), Leave: true},
			{Source: "station", Rows: true, Update: stationScope, Table: "station_loop", Where: is("station_id", "id"), Leave: true},
			{Source: "station", Rows: true, Update: stationScope, Table: "cover", Leave: true,
				Where: func(row string) string { return `station_id = ` + row + `.id OR playlist_id = ` + row + `.playlist_id` }},
			{Source: "station", Rows: true, Update: stationScope, Table: "playlist", Where: is("id", "playlist_id"), Leave: true},
			{Source: "station", Rows: true, Update: stationScope, Table: "playlist_entry", Where: is("playlist_id", "playlist_id"), Leave: true},
			{Source: "station", Rows: true, Update: stationScope, Table: "smart_list", Where: is("playlist_id", "playlist_id"), Leave: true},
			// A device's downloads are its household's.
			{Source: "device", Update: []string{"household_id"}, Table: "download", Where: is("device_id", "id"), Leave: true},
		}),
	Leaves: []Leave{
		// A pair ended may end its profile's households knowing the pair,
		// the account it names, that account's households and its
		// friendships with their members.
		{Source: "account_visible", Table: "account_visible", Rows: func(row string) string {
			return `SELECT ` + row + `.profile_id AS k1, ` + row + `.account_id AS k2, household_id AS k3 FROM membership WHERE account_id = ` +
				row + `.profile_id`
		}},
		{Source: "account_visible", Table: "account", Rows: func(row string) string {
			return `SELECT ` + row + `.account_id AS k1, household_id AS k2 FROM membership WHERE account_id = ` + row + `.profile_id`
		}},
		{Source: "account_visible", Table: "household", Rows: func(row string) string {
			return `SELECT q.household_id AS k1, p.household_id AS k2 FROM membership p, membership q WHERE p.account_id = ` + row +
				`.profile_id AND q.account_id = ` + row + `.account_id`
		}},
		{Source: "account_visible", Table: "friendship", Rows: func(row string) string {
			return `SELECT f.a_id AS k1, f.b_id AS k2, p.household_id AS k3 FROM membership p JOIN friendship f ON ` + row +
				`.account_id IN (f.a_id, f.b_id) WHERE p.account_id = ` + row + `.profile_id AND CASE WHEN f.a_id = ` + row +
				`.account_id THEN f.b_id ELSE f.a_id END IN (SELECT account_id FROM membership WHERE household_id = p.household_id)`
		}},
		// A friendship ended ends each one's households knowing the other's
		// email.
		{Source: "friendship", Table: "account", Rows: func(row string) string {
			return `SELECT ` + row + `.b_id AS k1, household_id AS k2 FROM membership WHERE account_id = ` + row + `.a_id
				UNION SELECT ` + row + `.a_id, household_id FROM membership WHERE account_id = ` + row + `.b_id`
		}},
	},
	NotSynced: []string{
		"account_identity", "client_log_entry", "conversion", "device_link", "identity_evidence", "identity_evidence_country", "identity_review", "join_code",
		"library_folder", "log_entry", "log_part", "playback_session", "seek_preview", "session_plan_entry", "song_release",
		"sso_provider", "task", "task_run", "throughput_sample", "watch_together", "watch_together_member", "keyframe_probe", "keyframe",
		"schema_migration", "sync_clock", "sync_scope", "sync_tombstone", "sync_action", "smart_group", "smart_condition",
		"play", "default_playlist_given", "password_reset", "api_key", "media_request", "media_request_season", "media_request_requester",
		"api_key_operation", "webhook", "webhook_kind", "extension", "extension_nav",
	},
}

// editedBy is whether a row's editors include either of the friendship
// row's two, whom editors names only to who relates to them.
func editedBy(row string) string {
	return `created_by IN (` + row + `.a_id, ` + row + `.b_id) OR modified_by IN (` + row + `.a_id, ` + row + `.b_id)`
}

// editedByAccount is whether a row's editors include the account_visible
// row's account.
func editedByAccount(row string) string {
	return row + `.account_id IN (created_by, modified_by)`
}

// activeOccasion is whether the row's occasion is active, as only those
// reach a replica.
const activeOccasion = `occasion_id IN (SELECT id FROM occasion WHERE active) AND ?1 IS NOT NULL`

// holidayKey is the key an occasion of id c gives its dates in holiday_date.
func holidayKey(c string) string { return `lower(hex(` + c + `))` }

// gone is whether the row of table that key part k names no longer
// exists. Deleting it deletes its rows elsewhere, and their tombstones go to
// every household: one scoped through it could no longer tell whether it
// held them.
func gone(k, table string) string { return k + ` NOT IN (SELECT id FROM ` + table + `)` }

// ownerHousehold is a station's owner's household.
const ownerHousehold = `(SELECT o.household_id FROM account o WHERE o.id = station.account_id)`

// unseen stands for an owner the household may not see in a column schema 1
// keeps never NULL: a UUIDv7 no row has.
const unseen = `X'00000000000070008000000000000000'`

// ownerCol is column name holding expr, an id of a row's owner or of what is
// theirs, only when the owner, account_id, is one the household knows. The
// columns schema 1 keeps never NULL hold unseen instead of NULL.
func ownerCol(name, expr string) []Col {
	e := `CASE WHEN account_id IN (` + known + `) THEN ` + expr + ` END`
	if name == "account_id" || name == "household_id" {
		e = `COALESCE(` + e + `, ` + unseen + `)`
	}
	return []Col{{Name: name, Expr: e, Watch: []string{"account_id"}, Type: "BLOB"}}
}

// pending marks an adult invited who has not yet joined.
var pending = Col{Name: "pending", Expr: `kind = 'adult' AND COALESCE(password_hash, '') = ''`, Watch: []string{"kind", "password_hash"}}

// is selects a row whose column col holds the source row's column of.
func is(col, of string) func(row string) string {
	return func(row string) string { return col + ` = ` + row + `.` + of }
}

// byEmail selects a request or an offer to the account row's email.
func byEmail(row string) string { return `email = ` + row + `.email` }

// stationScope are the columns of a station that decide who may tune to it.
var stationScope = []string{"visibility", "account_id", "playlist_id"}

// shares are the Rereads of a playlist shared, or no longer, by the share
// table source, other being its key column besides playlist_id: the
// playlist and what is its reach or leave whom the share names.
func shares(source, other string) []Reread {
	var out []Reread
	for _, t := range []struct{ table, col string }{{"playlist", "id"}, {"playlist_entry", "playlist_id"}, {"smart_list", "playlist_id"},
		{"cover", "playlist_id"}} {
		out = append(out, Reread{Source: source, Rows: true, Update: []string{"playlist_id", other}, Table: t.table,
			Where: is(t.col, "playlist_id"), Leave: true})
	}
	return out
}

// joins are the Rereads of a profile, the source row's column profile,
// joining or leaving the household in its column household: by an insert
// or delete, or with update, by a change of those columns. What is the
// profile's, and what reaches it, enter or leave that household's scope;
// what is of whom the profile sees or shares a household with, and of that
// household's members, enter or leave the scope of the profile's
// households, or name an owner or editor some household may now see or
// no longer.
func joins(source, profile, household string, update []string) []Reread {
	type sel = func(row string) string
	p := func(row string) string { return row + `.` + profile }
	h := func(row string) string { return row + `.` + household }
	people := func(row string) string {
		return `SELECT ` + p(row) + ` UNION SELECT account_id FROM account_visible WHERE profile_id = ` + p(row) +
			` UNION SELECT q.account_id FROM membership m JOIN membership q ON q.household_id = m.household_id WHERE m.account_id = ` + p(row) +
			` UNION SELECT account_id FROM membership WHERE household_id = ` + h(row)
	}
	among := func(cols ...string) sel {
		return func(row string) string {
			out := make([]string, len(cols))
			for i, c := range cols {
				out[i] = c + ` IN (` + people(row) + `)`
			}
			return strings.Join(out, " OR ")
		}
	}
	own := func(row string) string { return `account_id = ` + p(row) }
	stations := func(row string) string {
		return `SELECT id FROM station WHERE ` + among("account_id", "created_by", "modified_by")(row)
	}
	playlists := func(row string) string {
		return `SELECT id FROM playlist WHERE ` + among("account_id", "created_by", "modified_by")(row) +
			` OR id IN (SELECT playlist_id FROM playlist_share WHERE account_id = ` + p(row) + `)
			OR id IN (SELECT playlist_id FROM playlist_household_share WHERE household_id = ` + h(row) + `
				OR household_id IN (SELECT household_id FROM membership WHERE account_id = ` + p(row) + `))
			OR id IN (SELECT playlist_id FROM station WHERE id IN (` + stations(row) + `))`
	}
	in := func(col string, set sel) sel {
		return func(row string) string { return col + ` IN (` + set(row) + `)` }
	}
	either := func(a, b sel) sel { return func(row string) string { return `(` + a(row) + `) OR (` + b(row) + `)` } }
	emailed := func(row string) string { return `email IN (SELECT email FROM account WHERE id = ` + p(row) + `)` }
	var out []Reread
	for _, t := range []struct {
		table string
		where sel
	}{
		{"account", among("id")},
		{"household", either(is("id", household), in("id", func(row string) string {
			return `SELECT household_id FROM membership WHERE account_id IN (` + people(row) + `)
				UNION SELECT household_id FROM profile_offer WHERE ` + emailed(row)
		}))},
		{"account_visible", is("profile_id", profile)},
		{"household_member", either(is("household_id", household), among("account_id"))},
		{"adult_link", either(is("a_id", profile), is("b_id", profile))},
		{"friendship", among("a_id", "b_id")},
		{"friend_request", either(is("from_id", profile), emailed)},
		{"friend_request_decline", own},
		{"profile_offer", emailed},
		{"profile_offer_decline", own},
		{"account_allow", own},
		{"watch_state", own},
		{"playlist_progress", own},
		{"collection_progress", own},
		{"favorite", own},
		{"favorite_playlist", own},
		{"favorite_collection", own},
		{"home_row", own},
		{"playlist", in("id", playlists)},
		{"playlist_entry", either(in("playlist_id", playlists), among("created_by", "modified_by"))},
		{"smart_list", in("playlist_id", playlists)},
		{"cover", either(in("playlist_id", playlists), in("station_id", stations))},
		{"playlist_share", either(own, in("playlist_id", playlists))},
		{"playlist_household_share", either(is("household_id", household), in("playlist_id", playlists))},
		{"station", in("id", stations)},
		{"station_day", in("station_id", stations)},
		{"station_time", in("station_id", stations)},
		{"station_program", in("station_id", stations)},
		{"station_loop", in("station_id", stations)},
	} {
		out = append(out, Reread{Source: source, Rows: update == nil, Update: update, Table: t.table, Where: t.where, Leave: true})
	}
	return out
}
