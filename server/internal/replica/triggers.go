package replica

import (
	"database/sql"
	"slices"
	"strings"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
)

// Every change to a synced column moves sync_clock by one and stamps its row
// with the new value, or leaves a tombstone at it. SQLite runs one write
// transaction at a time and a reader sees the clock in the same snapshot as
// the rows, so any change a reader has not seen is above the clock it read.
// The stamp sets only sync_version, which no trigger watches, so it fires
// none.

// bump is the statement that moves the clock. scope, unless empty, is when
// the change also makes clients snapshot: those of the households that
// households selects, or, without it, every household's.
func bump(scope, households string) string {
	switch {
	case scope == "":
		return `UPDATE sync_clock SET version = version + 1;`
	case households == "":
		return `UPDATE sync_clock SET version = version + 1, scope_version = CASE WHEN ` + scope + ` THEN version + 1 ELSE scope_version END;`
	}
	return `UPDATE sync_clock SET version = version + 1; INSERT INTO sync_scope (household_id, version) SELECT id, (SELECT version FROM sync_clock)
		FROM household WHERE (` + scope + `) AND id IN (` + households + `) ON CONFLICT (household_id) DO UPDATE SET version = excluded.version;`
}

// hold is the statements that, before the rows of source that where
// selects change, address a tombstone of each to every household whose
// scope of a table read from source holds it, the household's id in the key
// part after the row's key; reach lets one reach the household only while
// the row stays out of its scope. A deleted row's tombstone that reaches a
// household by TombScope, which the change may make false, is addressed to
// it too: for a table with a TombScope, where reads only key columns.
func (s Schema) hold(source string, key []string, where string) string {
	var held []string
	var tomb string
	for _, tb := range s.Tables {
		if tb.Source == source {
			held = append(held, scoped(tb.Scope))
			if tb.TombScope != "" {
				tomb = tb.TombScope
			}
		}
	}
	insert := `INSERT OR REPLACE INTO sync_tombstone (tbl, k1, k2, k3, version, at) SELECT '` + source + `', `
	stamp := `, (SELECT version FROM sync_clock) + row_number() OVER (), CAST(strftime('%s', 'now') AS INTEGER) * 1000`
	k := strings.Split(parts("c", key), ", ")
	k[len(key)] = "holder.id"
	out := insert + strings.Join(k, ", ") + stamp + `
		FROM (SELECT rowid AS r, ` + strings.Join(key, ", ") + ` FROM ` + source + ` WHERE ` + where + `) c JOIN household holder
		ON EXISTS (SELECT 1 FROM ` + source + ` WHERE rowid = c.r AND (` + strings.ReplaceAll(strings.Join(held, " OR "), "?1", "holder.id") + `));
		UPDATE sync_clock SET version = version + changes();`
	if tomb == "" {
		return out
	}
	names := []string{"k1", "k2", "k3"}
	as := make([]string, len(key))
	for i, c := range key {
		as[i] = names[i] + ` AS ` + c
	}
	k = []string{"t.k1", "t.k2", "t.k3"}
	k[len(key)] = "holder.id"
	return out + ` ` + insert + strings.Join(k, ", ") + stamp + `
		FROM (SELECT * FROM (SELECT k1, k2, k3, ` + strings.Join(as, ", ") + ` FROM sync_tombstone WHERE tbl = '` + source + `' AND ` +
		names[len(key)] + ` = 0) WHERE ` + where + `) t JOIN household holder ON ` + strings.ReplaceAll(scoped(tomb), "?1", "holder.id") + `;
		UPDATE sync_clock SET version = version + changes();`
}

// Triggers returns the CREATE TRIGGER statement of every sync trigger, by
// name.
func (s Schema) Triggers() map[string]string {
	out := map[string]string{}
	keys, watch := map[string][]string{}, map[string][]string{}
	for _, tb := range s.Tables {
		keys[tb.Source] = tb.Key
		for _, c := range tb.Cols {
			watch[tb.Source] = union(watch[tb.Source], c.Watch)
		}
	}
	for name, def := range s.Defines {
		watch[name] = union(watch[name], def.Update)
		if keys[name] == nil {
			var households string
			if def.Households != nil {
				households = def.Households("NEW")
			}
			out["sync_"+name+"_update"] = `CREATE TRIGGER sync_` + name + `_update AFTER UPDATE OF ` + strings.Join(def.Update, ", ") +
				` ON ` + name + ` WHEN ` + changed(def.Update) + ` BEGIN ` + bump(changed(def.Update), households) + ` END`
			if def.Rows {
				for _, ev := range []string{"insert", "delete"} {
					out["sync_"+name+"_"+ev] = `CREATE TRIGGER sync_` + name + `_` + ev + ` AFTER ` + strings.ToUpper(ev) + ` ON ` + name +
						` BEGIN ` + bump("1", "") + ` END`
				}
			}
		}
	}
	for name, key := range keys {
		def := s.Defines[name]
		rows, gone, scope := "", "", def.Update
		if def.Rows {
			rows, gone, scope = "1", "1", union(scope, key)
			if def.When != nil {
				rows, gone = def.When("NEW"), def.When("OLD")
			}
		}
		stampNew := `UPDATE ` + name + ` SET sync_version = (SELECT version FROM sync_clock) WHERE rowid = NEW.rowid;`
		clearNew := `DELETE FROM sync_tombstone WHERE ` + match(name, "NEW", key) + `;`
		clearOld := `DELETE FROM sync_tombstone WHERE ` + match(name, "OLD", key)
		bury := `INSERT INTO sync_tombstone (tbl, k1, k2, k3, version, at) SELECT '` + name + `', ` + parts("OLD", key) +
			`, (SELECT version FROM sync_clock), CAST(strftime('%s', 'now') AS INTEGER) * 1000`
		var scopeWhen string
		if len(scope) > 0 {
			scopeWhen = changed(scope)
			if def.When != nil {
				scopeWhen = `(` + scopeWhen + `) AND (` + def.When("OLD") + ` OR ` + def.When("NEW") + `)`
			}
		}
		out["sync_"+name+"_insert"] = `CREATE TRIGGER sync_` + name + `_insert AFTER INSERT ON ` + name + ` BEGIN ` +
			bump(rows, "") + ` ` + stampNew + ` ` + clearNew + ` END`
		out["sync_"+name+"_update"] = `CREATE TRIGGER sync_` + name + `_update AFTER UPDATE OF ` + strings.Join(watch[name], ", ") +
			` ON ` + name + ` WHEN ` + changed(watch[name]) + ` BEGIN ` + bump(scopeWhen, "") + ` ` + stampNew + ` ` +
			clearOld + ` AND (` + changed(key) + `); ` + bury + ` WHERE ` + changed(key) + `; ` + clearNew + ` END`
		out["sync_"+name+"_delete"] = `CREATE TRIGGER sync_` + name + `_delete AFTER DELETE ON ` + name + ` BEGIN ` +
			bump(gone, "") + ` ` + clearOld + `; ` + bury + `; END`
	}
	for _, r := range s.Rereads {
		// Each row re-sent takes a version of its own, as a page ends after
		// a whole version.
		stamp := func(where string) string {
			return `UPDATE ` + r.Table + ` SET sync_version = v.n FROM (SELECT rowid AS r, (SELECT version FROM sync_clock) + row_number() OVER () AS n
				FROM ` + r.Table + ` WHERE ` + where + `) v WHERE ` + r.Table + `.rowid = v.r; UPDATE sync_clock SET version = version + changes();`
		}
		name := "sync_" + r.Source + "_" + r.Table + "_"
		if len(r.Update) > 0 {
			// Named by the columns too, as one source may reread a table on
			// changes to different columns.
			name := name + strings.Join(r.Update, "_") + "_"
			out[name+"update"] = `CREATE TRIGGER ` + name + `update AFTER UPDATE OF ` + strings.Join(r.Update, ", ") + ` ON ` + r.Source +
				` WHEN ` + changed(r.Update) + ` BEGIN ` + stamp(`(`+r.Where("OLD")+`) OR (`+r.Where("NEW")+`)`) + ` END`
			if r.Leave {
				out[name+"hold_update"] = `CREATE TRIGGER ` + name + `hold_update BEFORE UPDATE OF ` + strings.Join(r.Update, ", ") + ` ON ` + r.Source +
					` WHEN ` + changed(r.Update) + ` BEGIN ` + s.hold(r.Table, keys[r.Table], `(`+r.Where("OLD")+`) OR (`+r.Where("NEW")+`)`) + ` END`
			}
		}
		if r.Rows {
			out[name+"insert"] = `CREATE TRIGGER ` + name + `insert AFTER INSERT ON ` + r.Source + ` BEGIN ` + stamp(r.Where("NEW")) + ` END`
			out[name+"delete"] = `CREATE TRIGGER ` + name + `delete AFTER DELETE ON ` + r.Source + ` BEGIN ` + stamp(r.Where("OLD")) + ` END`
			if r.Leave {
				out[name+"hold_delete"] = `CREATE TRIGGER ` + name + `hold_delete BEFORE DELETE ON ` + r.Source + ` BEGIN ` +
					s.hold(r.Table, keys[r.Table], r.Where("OLD")) + ` END`
			}
		}
	}
	for _, l := range s.Leaves {
		k := []string{"k1", "k2", "k3"}[:len(keys[l.Table])+1]
		for len(k) < 3 {
			k = append(k, "0")
		}
		name := "sync_" + l.Source + "_" + l.Table + "_leave"
		out[name] = `CREATE TRIGGER ` + name + ` AFTER DELETE ON ` + l.Source + ` BEGIN INSERT OR REPLACE INTO sync_tombstone (tbl, k1, k2, k3, version, at)
			SELECT '` + l.Table + `', ` + strings.Join(k, ", ") + `, (SELECT version FROM sync_clock) + row_number() OVER (),
			CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM (` + l.Rows("OLD") + `); UPDATE sync_clock SET version = version + changes(); END`
	}
	return out
}

func union(a, b []string) []string {
	for _, c := range b {
		if !slices.Contains(a, c) {
			a = append(a, c)
		}
	}
	return a
}

// changed is whether any of cols differs between OLD and NEW. BINARY, since
// a NOCASE column would compare a change of case as no change.
func changed(cols []string) string {
	parts := make([]string, len(cols))
	for i, c := range cols {
		parts[i] = `OLD.` + c + ` IS NOT NEW.` + c + ` COLLATE BINARY`
	}
	return strings.Join(parts, " OR ")
}

// parts is row's key as k1 to k3, an id part its 16 bytes, the unused
// parts 0. The unary + strips a column's affinity: compared with an INTEGER
// column, k1 to k3 would take its affinity and lose their index, a scan of
// every tombstone per write. A BLOB column has none to strip.
func parts(row string, key []string) string {
	out := []string{"0", "0", "0"}
	for i, c := range key {
		out[i] = `+` + row + `.` + c
	}
	return strings.Join(out, ", ")
}

func match(tbl, row string, key []string) string {
	p := strings.Split(parts(row, key), ", ")
	return `tbl = '` + tbl + `' AND k1 = ` + p[0] + ` AND k2 = ` + p[1] + ` AND k3 = ` + p[2]
}

// Migrate applies every pending migration and installs V1's triggers,
// release being the server's version. Migrations run with no sync trigger,
// so one may drop or rebuild a synced column, and the rows they write are
// not stamped: after any, after a new release and whenever the installed
// triggers differ from V1's, every client snapshots.
func Migrate(d *sql.DB, release string) error {
	var applied int
	err := d.QueryRow(`SELECT COUNT(*) FROM sqlite_schema WHERE name = 'schema_migration'`).Scan(&applied)
	if err != nil {
		return err
	}
	if applied > 0 {
		if applied, err = db.Version(d); err != nil {
			return err
		}
	}
	if applied < db.LatestVersion() {
		if err := db.InTx(d, func(tx db.DBTX) error { return drop(tx) }); err != nil {
			return err
		}
	}
	if err := db.Migrate(d); err != nil {
		return err
	}
	want := V1.Triggers()
	return db.InTx(d, func(tx db.DBTX) error {
		have, err := installed(tx)
		if err != nil {
			return err
		}
		var was string
		if err := tx.QueryRow(`SELECT release FROM sync_clock`).Scan(&was); err != nil {
			return err
		}
		same := len(have) == len(want)
		for name, q := range want {
			same = same && have[name] == q
		}
		if !same {
			if err := drop(tx); err != nil {
				return err
			}
			for _, q := range want {
				if _, err := tx.Exec(q); err != nil {
					return err
				}
			}
		}
		if same && was == release {
			return nil
		}
		_, err = tx.Exec(`UPDATE sync_clock SET version = version + 1, scope_version = version + 1, release = ?`, release)
		return err
	})
}

func installed(d db.DBTX) (map[string]string, error) {
	rows, err := d.Query(`SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'sync\_%' ESCAPE '\'`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var name, q string
		if err := rows.Scan(&name, &q); err != nil {
			return nil, err
		}
		out[name] = q
	}
	return out, rows.Err()
}

func drop(d db.DBTX) error {
	have, err := installed(d)
	if err != nil {
		return err
	}
	for name := range have {
		if _, err := d.Exec(`DROP TRIGGER ` + name); err != nil {
			return err
		}
	}
	return nil
}
