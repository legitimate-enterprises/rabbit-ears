package db_test

import (
	"database/sql"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func day(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

// nth is the nth weekday of a month, counted from its end when n < 0.
func nth(y int, m time.Month, wd time.Weekday, n int) time.Time {
	if n < 0 {
		t := day(y, m+1, 0)
		return t.AddDate(0, 0, -int((t.Weekday()-wd+7)%7))
	}
	t := day(y, m, 1)
	return t.AddDate(0, 0, int((wd-t.Weekday()+7)%7)+7*(n-1))
}

// easter is the Gregorian computus (anonymous algorithm).
func easter(y int) time.Time {
	a, b, c := y%19, y/100, y%100
	d, e := b/4, b%4
	f := (b + 8) / 25
	g := (b - f + 1) / 3
	h := (19*a + b - d - g + 15) % 30
	i, k := c/4, c%4
	l := (32 + 2*e + 2*i - h - k) % 7
	m := (a + 11*h + 22*l) / 451
	return day(y, time.Month((h+l-7*m+114)/31), (h+l-7*m+114)%31+1)
}

// movingRules are the occasions that fall on another day each year; the
// rest fall on a fixed month and day.
var movingRules = map[string]func(int) time.Time{
	"Easter":       easter,
	"Mother's Day": func(y int) time.Time { return nth(y, time.May, time.Sunday, 2) },
	"Memorial Day": func(y int) time.Time { return nth(y, time.May, time.Monday, -1) },
	"Father's Day": func(y int) time.Time { return nth(y, time.June, time.Sunday, 3) },
	"Labor Day":    func(y int) time.Time { return nth(y, time.September, time.Monday, 1) },
	"Thanksgiving": func(y int) time.Time { return nth(y, time.November, time.Thursday, 4) },
	// The first candle, from Hebcal.
	"Hanukkah": func(y int) time.Time {
		return map[int]time.Time{2026: day(2026, 12, 4), 2027: day(2027, 12, 24), 2028: day(2028, 12, 12), 2029: day(2029, 12, 1),
			2030: day(2030, 12, 20), 2031: day(2031, 12, 9), 2032: day(2032, 11, 27), 2033: day(2033, 12, 16), 2034: day(2034, 12, 6),
			2035: day(2035, 12, 25), 2036: day(2036, 12, 13)}[y]
	},
}

var fixedDays = map[string]string{"New Year's Day": "1/1", "Valentine's Day": "2/14", "St. Patrick's Day": "3/17", "May the 4th": "5/4",
	"Independence Day": "7/4", "National Dog Day": "8/26", "Halloween": "10/31", "Christmas": "12/25", "New Year's Eve": "12/31"}

func exec(t *testing.T, d *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := d.Exec(q, args...); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

func strings1(t *testing.T, d *sql.DB, q string, args ...any) []string {
	t.Helper()
	rows, err := d.Query(q, args...)
	out, err := db.Collect(rows, err, db.Column[string])
	if err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return out
}

// occasionRows describes every occasion by name: its id, dates rule,
// window, active flag, colors, wash, keywords, phrase count, first phrase,
// hand-added items and exclusions.
func occasionRows(t *testing.T, d *sql.DB) map[string]string {
	t.Helper()
	rows, err := d.Query(`SELECT o.name, lower(hex(o.id)) || ' ' ||
			COALESCE(o.month || '/' || o.day, (SELECT group_concat(strftime('%Y-%m-%d', at / 1000, 'unixepoch'), ',')
				FROM (SELECT at FROM occasion_date WHERE occasion_id = o.id ORDER BY at)), '-') || ' ' ||
			o.days_before || '/' || o.days_after || ' ' || o.active || ' ' ||
			COALESCE(o.color1 || o.color2 || o.color3, '-') || ' ' ||
			o.wash_strength || ',' || o.wash_brightness || ',' || o.wash_sharpness || ',' || o.wash_reach || ' ' ||
			COALESCE((SELECT group_concat(keyword_id) FROM (SELECT keyword_id FROM occasion_keyword WHERE occasion_id = o.id ORDER BY keyword_id)), '-') || ' ' ||
			(SELECT COUNT(*) FROM occasion_phrase WHERE occasion_id = o.id) || ' ' ||
			COALESCE((SELECT phrase FROM occasion_phrase WHERE occasion_id = o.id ORDER BY rowid LIMIT 1), '-') || ' ' ||
			(SELECT COUNT(*) FROM occasion_item WHERE occasion_id = o.id) || ' ' ||
			(SELECT COUNT(*) FROM occasion_exclusion WHERE occasion_id = o.id)
		FROM occasion o`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var n, s string
		if err := rows.Scan(&n, &s); err != nil {
			t.Fatal(err)
		}
		out[n] = s
	}
	return out
}

// A server at the released schema, holding the four built-ins as the
// server had already given them their phrases and colors, an admin's edits
// and occasions of their own, keeps every one of them as it was, anchored
// to its own dates, and gains the defaults it lacks by name.
func TestMigrationFoldsHolidaysIntoOccasions(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 10); err != nil {
		t.Fatal(err)
	}
	exec(t, d, `INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (?, 'M', 'movies', 0, 0)`, uid.N(1))
	for i := 1; i <= 2; i++ {
		exec(t, d, `INSERT INTO item (id, library_id, kind, parsed_title, added_at, created_at, modified_at) VALUES (?, ?, 'movie', 'T', 0, 0, 0)`,
			uid.N(10+i), uid.N(1))
	}
	// What SeedBuiltIns left: the built-ins given their phrases and colors.
	exec(t, d, `UPDATE occasion SET color1 = '#111111', color2 = '#222222', color3 = '#333333', modified_at = 5`)
	exec(t, d, `INSERT INTO occasion_phrase (occasion_id, phrase) SELECT id, 'Hello ' || name FROM occasion`)
	exec(t, d, `DELETE FROM occasion_seed`)
	exec(t, d, `UPDATE occasion SET days_after = 60, wash_strength = 300 WHERE name = 'Halloween'`)
	exec(t, d, `INSERT INTO occasion_keyword (occasion_id, keyword_id) SELECT id, 99 FROM occasion WHERE name = 'Christmas'`)
	exec(t, d, `INSERT INTO occasion (id, name, month, day, days_before, days_after, created_at, modified_at) VALUES
		(?, 'Disaster Spring', 4, 1, 0, 29, 1, 1), (?, 'valentine''s DAY', 2, 14, 3, 0, 1, 1)`, uid.N(1), uid.N(2))
	exec(t, d, `INSERT INTO occasion (id, name, holiday, days_before, days_after, created_at, modified_at) VALUES
		(?, 'Turkey Day', 'thanksgiving', 2, 2, 1, 1)`, uid.N(3))
	exec(t, d, `INSERT INTO occasion_keyword (occasion_id, keyword_id) VALUES (?1, 5096), (?1, 189411)`, uid.N(1))
	exec(t, d, `INSERT INTO occasion_item (occasion_id, item_id) VALUES (?, ?)`, uid.N(1), uid.N(11))
	exec(t, d, `INSERT INTO occasion_exclusion (occasion_id, item_id) VALUES (?, ?)`, uid.N(1), uid.N(12))

	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	got := occasionRows(t, d)
	builtIn := func(n int, dates, window, keywords, name string) string {
		return "000000000000700090000000000000" + string("0123456789abcdef"[n/16]) + string("0123456789abcdef"[n%16]) + " " + dates + " " +
			window + " 1 #111111#222222#333333 200,15,0,100 " + keywords + " 1 Hello " + name + " 0 0"
	}
	thanksgiving := "2026-11-26,2027-11-25,2028-11-23,2029-11-22,2030-11-28,2031-11-27,2032-11-25,2033-11-24,2034-11-23,2035-11-22,2036-11-27"
	for name, want := range map[string]string{
		"Christmas":        builtIn(1, "12/25", "30/5", "99,207317", "Christmas"),
		"Halloween":        strings.Replace(builtIn(2, "10/31", "30/60", "3335", "Halloween"), "200,15", "300,15", 1),
		"May the 4th":      builtIn(3, "5/4", "14/1", "371623", "May the 4th"),
		"National Dog Day": builtIn(4, "8/26", "14/1", "15162", "National Dog Day"),
		"Disaster Spring":  strings.ReplaceAll(uid.N(1).String(), "-", "") + " 4/1 0/29 1 - 200,15,0,100 5096,189411 0 - 1 1",
		"Turkey Day":       strings.ReplaceAll(uid.N(3).String(), "-", "") + " " + thanksgiving + " 2/2 1 - 200,15,0,100 - 0 - 0 0",
		"valentine's DAY":  strings.ReplaceAll(uid.N(2).String(), "-", "") + " 2/14 3/0 1 - 200,15,0,100 - 0 - 0 0",
	} {
		if got[name] != want {
			t.Errorf("%s\n%s\nwant\n%s", name, got[name], want)
		}
	}
	if _, ok := got["Valentine's Day"]; ok {
		t.Error("the default whose name an admin's occasion holds is added")
	}
	added := 0
	for _, name := range []string{"New Year's Day", "St. Patrick's Day", "Easter", "Mother's Day", "Memorial Day", "Father's Day",
		"Independence Day", "Labor Day", "Thanksgiving", "Hanukkah", "New Year's Eve"} {
		if fields := strings.Fields(got[name]); len(fields) == 0 || fields[3] != "1" || fields[4] == "-" || fields[6] == "-" || fields[7] != "50" {
			t.Errorf("%s added as %q", name, got[name])
		} else {
			added++
		}
	}
	if len(got) != 7+added || added != 11 {
		t.Errorf("%d occasions: %v", len(got), got)
	}
	if n := strings1(t, d, `SELECT name FROM sqlite_schema WHERE name IN ('occasion_seed', 'occasion_new')`); len(n) != 0 {
		t.Errorf("left behind %v", n)
	}
	if cols := strings1(t, d, `SELECT name FROM pragma_table_info('occasion') WHERE name = 'holiday'`); len(cols) != 0 {
		t.Error("occasion still has holiday")
	}
}

// A new server has the sixteen default occasions, each active and complete:
// its dates, a window, three colors, its phrases and at least one keyword.
// Those that move have their date of each year from 2026 to 2036.
func TestNewServerHasTheSixteenOccasions(t *testing.T) {
	d := migrated(t)
	got := occasionRows(t, d)
	if len(got) != len(movingRules)+len(fixedDays) {
		t.Fatalf("%d occasions: %v", len(got), got)
	}
	for name, row := range got {
		f := strings.Fields(row)
		if len(f) < 9 || f[3] != "1" || len(f[4]) != 21 || f[6] == "-" || f[7] != "50" {
			t.Errorf("%s: %q", name, row)
			continue
		}
		if md, ok := fixedDays[name]; ok {
			if f[1] != md {
				t.Errorf("%s on %s, want %s", name, f[1], md)
			}
			continue
		}
		rule := movingRules[name]
		if rule == nil {
			t.Errorf("unexpected occasion %s", name)
			continue
		}
		var want []string
		for y := 2026; y <= 2036; y++ {
			want = append(want, rule(y).Format(time.DateOnly))
		}
		if f[1] != strings.Join(want, ",") {
			t.Errorf("%s on %s\nwant %s", name, f[1], strings.Join(want, ","))
		}
	}
	for _, p := range strings1(t, d, `SELECT phrase FROM occasion_phrase`) {
		if n := len([]rune(p)); n < 1 || n > 60 || strings.TrimSpace(p) != p {
			t.Errorf("phrase %q", p)
		}
	}
	ids := strings1(t, d, `SELECT lower(hex(id)) FROM occasion ORDER BY id`)
	for i, id := range ids {
		if want := "000000000000700090000000000000" + string("0123456789abcdef"[(i+1)/16]) + string("0123456789abcdef"[(i+1)%16]); id != want {
			t.Errorf("id %s, want %s", id, want)
		}
	}
	if !slices.Contains(strings1(t, d, `SELECT name FROM occasion WHERE days_before = 30 AND days_after = 5`), "Christmas") {
		t.Error("Christmas lost its window")
	}
	for _, bad := range []string{`UPDATE occasion SET active = 2`, `UPDATE occasion SET month = NULL WHERE name = 'Christmas'`,
		`INSERT INTO occasion_date (occasion_id, at) SELECT id, 1 FROM occasion WHERE name = 'Easter'`} {
		if _, err := d.Exec(bad); err == nil {
			t.Errorf("%s is allowed", bad)
		}
	}
}
