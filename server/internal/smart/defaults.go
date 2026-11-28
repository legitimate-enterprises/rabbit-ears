package smart

// Default is a smart music playlist the server gives each profile once.
// Key names it in default_playlist_given, so it never changes.
type Default struct {
	Key, Name string
	Rules     Rules
}

// Defaults are the built-in playlists, each of 100 songs at most, their
// days the last 90 as of whenever the list is applied.
var Defaults = []Default{
	{"new", "New to the library", only(Condition{Field: "added", Operator: "lt", Number: n(90)},
		Order{Field: "added", Limit: 100})},
	{"released", "Newly released", only(Condition{Field: "released", Operator: "lt", Number: n(90)},
		Order{Field: "released", Limit: 100})},
	{"most-played", "Most played", only(Condition{Field: "playCount", Operator: "ge", Number: n(1)},
		Order{Field: "playCount", Descending: true, Limit: 100, PlayDays: 90})},
	{"least-recent", "Least recently played", only(Condition{Field: "playCount", Operator: "ge", Number: n(1)},
		Order{Field: "lastPlayed", Descending: true, Limit: 100})},
	{"favorites", "Favorites", only(Condition{Field: "favorite", Operator: "isTrue"},
		Order{Field: "favorited", Limit: 100})},
}

func n(v int64) *int64 { return &v }

// only is the rules of one condition in the order o.
func only(c Condition, o Order) Rules {
	return Rules{Match: All, Groups: []Group{{Match: All, Conditions: []Condition{c}}}, Order: &o}
}
