package httpapi_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// synced is an env whose snapshots are kept for the test.
func synced(t *testing.T) *env {
	t.Helper()
	e := newEnv(t)
	e.svc.Sync.Dir = t.TempDir()
	return e
}

// syncGet answers path as token's device, whatever its status.
func (e *env) syncGet(path, token string) *http.Response {
	e.t.Helper()
	req, err := http.NewRequest("GET", e.url+path, nil)
	must(e.t, err)
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	must(e.t, err)
	return res
}

// replica downloads token's household's snapshot and opens it read-only
// until the test ends; it also returns the snapshot's bytes.
func (e *env) replica(token string) (*sql.DB, []byte) {
	e.t.Helper()
	res := e.syncGet("/sync/snapshot?schema=1", token)
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	must(e.t, err)
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/vnd.sqlite3" || !res.Uncompressed && res.ContentLength != int64(len(body)) {
		e.t.Fatalf("snapshot %d %q %d bytes of %d", res.StatusCode, res.Header.Get("Content-Type"), len(body), res.ContentLength)
	}
	p := filepath.Join(e.t.TempDir(), "replica.sqlite")
	must(e.t, os.WriteFile(p, body, 0o600))
	r, err := sql.Open("sqlite", "file:"+p+"?mode=ro")
	must(e.t, err)
	e.t.Cleanup(func() { _ = r.Close() })
	return r, body
}

// snapshot downloads token's household's snapshot and returns its bytes and
// replica_meta's version and household.
func (e *env) snapshot(token string) ([]byte, int64, uid.ID) {
	e.t.Helper()
	r, body := e.replica(token)
	var v int64
	var h uid.ID
	must(e.t, r.QueryRow(`SELECT version, household_id FROM replica_meta`).Scan(&v, &h))
	return body, v, h
}

func TestSyncAnswersOnlyASignedInDevice(t *testing.T) {
	e := synced(t)
	locked, _, err := e.svc.Devices.Register(e.plain.account.ID, e.plain.household.ID, "Tablet", "ios")
	must(t, err)
	e.expect(204, "POST", "/me/lock", locked, nil, nil)
	for _, path := range []string{"/sync/changes?schema=1", "/sync/snapshot?schema=1", "/sync/version?afterVersion=0"} {
		raw := e.expect(401, "GET", path, "", nil, nil)
		if errorCode(t, raw) != "unauthorized" {
			t.Errorf("%s without a token: %s", path, raw)
		}
		if raw := e.expect(403, "GET", path, locked, nil, nil); errorCode(t, raw) != "device_locked" {
			t.Errorf("%s locked: %s", path, raw)
		}
	}
}

func TestSyncValidatesParameters(t *testing.T) {
	e := synced(t)
	tok := e.plain.token
	_, v, _ := e.snapshot(tok)
	for _, path := range []string{
		"/sync/changes", "/sync/changes?schema=0", "/sync/changes?schema=1&afterVersion=-1", "/sync/changes?schema=1&limit=0",
		"/sync/changes?schema=1&limit=5001",
		"/sync/snapshot", "/sync/snapshot?schema=2", "/sync/version", "/sync/version?afterVersion=-1",
		// The deprecated names are checked as their replacements are, and
		// not taken beside them.
		"/sync/changes?schema=1&since=-1", "/sync/version?after=-1",
		"/sync/changes?schema=1&afterVersion=0&since=0", "/sync/changes?schema=1&after=x&cursor=x", "/sync/version?afterVersion=0&after=0",
	} {
		if raw := e.expect(400, "GET", path, tok, nil, nil); errorCode(t, raw) != "bad_request" {
			t.Errorf("%s: %s", path, raw)
		}
	}
	// A cursor not of this pass, as one kept from before a restore, starts
	// over from a snapshot rather than failing every time it is sent.
	for _, after := range []string{"nonsense", fmt.Sprintf("%d.0.%d", v+1, v)} {
		var c api.SyncChanges
		e.expect(200, "GET", fmt.Sprintf("/sync/changes?schema=1&afterVersion=%d&after=%s", v, after), tok, nil, &c)
		if c.Mode != api.Snapshot || c.Tables != nil {
			t.Errorf("after %s: %+v", after, c)
		}
	}
	var c api.SyncChanges
	e.expect(200, "GET", "/sync/changes?schema=2&afterVersion=0", tok, nil, &c)
	want := api.SyncRanges{ApiMin: "0.21.0", ApiMax: "1.2.3", SchemaMin: 1, SchemaMax: 1}
	if c.Mode != api.Unsupported || c.Ranges != want || c.Version != nil || c.Tables != nil {
		t.Errorf("a schema the server lacks: %+v", c)
	}
}

// A client snapshots first, catches up from the snapshot's version with
// diffs of its own household's rows, and downloads the same file while
// nothing it holds changed.
func TestSyncSnapshotThenChanges(t *testing.T) {
	e := synced(t)
	tok := e.plain.token
	var c api.SyncChanges
	e.expect(200, "GET", "/sync/changes?schema=1", tok, nil, &c)
	if c.Mode != api.Snapshot || c.Ranges.SchemaMax != 1 {
		t.Fatalf("with nothing held: %+v", c)
	}
	first, v, h := e.snapshot(tok)
	if h != e.plain.household.ID {
		t.Errorf("snapshot of household %s", h)
	}
	since := fmt.Sprintf("/sync/changes?schema=1&afterVersion=%d", v)
	e.expect(200, "GET", since, tok, nil, &c)
	if c.Mode != api.Diff || c.Version == nil || *c.Version != v || c.Cursor != nil || len(*c.Tables)+len(*c.Tombstones) != 0 {
		t.Fatalf("caught up: %+v", c)
	}
	e.renameProfile(e.admin, "Elsewhere")
	if again, w, _ := e.snapshot(tok); w != v || !bytes.Equal(again, first) {
		t.Errorf("another household's change rebuilt the snapshot at %d", w)
	}
	e.renameProfile(e.plain, "Renamed")
	e.expect(200, "GET", since, tok, nil, &c)
	if c.Mode != api.Diff || len(*c.Tables) != 2 || (*c.Tables)[0].Name != "account" || (*c.Tables)[1].Name != "account_card" {
		t.Fatalf("after a rename: %+v", c)
	}
	acc := (*c.Tables)[0]
	if acc.Columns[0] != "id" || acc.Rows[0][0] != e.plain.account.ID.String() || acc.Rows[0][slices.Index(acc.Columns, "name")] != "Renamed" {
		t.Errorf("account row %v %v", acc.Columns, acc.Rows)
	}
	if _, w, _ := e.snapshot(tok); w <= v {
		t.Errorf("a change the household sees left the snapshot at %d", w)
	}
}

func (e *env) renameProfile(u user, name string) {
	e.t.Helper()
	u.account.Name = name
	must(e.t, e.svc.Accounts.Repo().Update(u.account, nil))
}

// wait asks the doorbell after v, timing the answer.
func (e *env) wait(token string, v int64) (bool, time.Duration) {
	e.t.Helper()
	var b api.SyncBell
	began := time.Now()
	e.expect(200, "GET", fmt.Sprintf("/sync/version?afterVersion=%d", v), token, nil, &b)
	if b.Ranges.SchemaMin != 1 {
		e.t.Errorf("ranges %+v", b.Ranges)
	}
	return b.Changed, time.Since(began)
}

func TestSyncDoorbell(t *testing.T) {
	e := synced(t)
	tok := e.plain.token
	_, v, _ := e.snapshot(tok)
	e.svc.EventHold = 300 * time.Millisecond
	if changed, took := e.wait(tok, v); changed || took < 300*time.Millisecond {
		t.Errorf("nothing new: changed %v after %v", changed, took)
	}
	if changed, took := e.wait(tok, 0); !changed || took > 200*time.Millisecond {
		t.Errorf("a snapshot to take: changed %v after %v", changed, took)
	}

	e.svc.EventHold = 5 * time.Second
	go func() {
		time.Sleep(100 * time.Millisecond)
		e.renameProfile(e.admin, "Elsewhere")
		time.Sleep(900 * time.Millisecond)
		e.renameProfile(e.plain, "Renamed")
	}()
	if changed, took := e.wait(tok, v); !changed || took < time.Second || took > 3*time.Second {
		t.Errorf("a change the household sees after another's: changed %v after %v", changed, took)
	}
}

func TestSyncDoorbellRefusesASignedOutDevice(t *testing.T) {
	e := synced(t)
	tok := e.plain.token
	_, v, _ := e.snapshot(tok)
	e.svc.EventHold = 5 * time.Second
	go func() {
		time.Sleep(100 * time.Millisecond)
		must(t, e.svc.Devices.Repo().Revoke(e.plain.deviceID, time.Now()))
	}()
	began := time.Now()
	e.expect(401, "GET", fmt.Sprintf("/sync/version?afterVersion=%d", v), tok, nil, nil)
	if took := time.Since(began); took > 3*time.Second {
		t.Errorf("answered after %v", took)
	}
}

// replicaCount counts what q, a SELECT COUNT(*), finds in token's
// household's replica.
func (e *env) replicaCount(token, q string, args ...any) int {
	e.t.Helper()
	r, _ := e.replica(token)
	var n int
	must(e.t, r.QueryRow(q, args...).Scan(&n))
	return n
}

// A household syncs who made or changed a shared playlist, its entries and
// a server-wide station only when one of its members sees them, and holds
// no card of a stranger the playlist is shared with too.
func TestSyncHidesEditorsNoMemberSees(t *testing.T) {
	e := synced(t)
	s := e.sharedSetup()
	third := e.adult("third@example.test", false)
	e.makeFriends(e.plain.account.ID, e.admin.account.ID)
	e.makeFriends(e.plain.account.ID, third.account.ID)
	e.share(s, e.admin.account.ID, "write")
	e.share(s, third.account.ID, "read")
	e.expect(201, "POST", s.under(e.admin.account.ID)+"/entries", e.admin.token, map[string]any{"itemId": s.g}, nil)
	var st api.Station
	e.expect(201, "POST", "/stations", e.plain.token, map[string]any{"name": "Nights", "playlistId": s.pl.Id}, &st)
	e.expect(200, "PUT", "/admin/stations/"+itoa(st.Id)+"/server-wide", e.admin.token, map[string]any{"serverWide": true}, nil)
	stranger := e.adult("stranger@example.test", false)

	named := func(token string, id uid.ID) int {
		t.Helper()
		return e.replicaCount(token, `SELECT (SELECT COUNT(*) FROM playlist_entry WHERE ?1 IN (created_by, modified_by))
			+ (SELECT COUNT(*) FROM playlist WHERE ?1 IN (created_by, modified_by))
			+ (SELECT COUNT(*) FROM station WHERE ?1 IN (created_by, modified_by))
			+ (SELECT COUNT(*) FROM account_card WHERE id = ?1)`, id)
	}
	if named(third.token, e.admin.account.ID) != 0 {
		t.Fatal("a reader's household learns of an editor none of it sees")
	}
	if named(stranger.token, e.plain.account.ID) != 0 {
		t.Fatal("a household learns who made a server-wide station")
	}
	if named(e.plain.token, e.admin.account.ID) == 0 || named(third.token, e.plain.account.ID) == 0 {
		t.Fatal("a household is not told of an editor a member sees")
	}
}

// A household's replica names a server-wide station's owner, and the owner
// of the playlist it plays, only when one of its members sees them: the
// owner columns are NULL and the columns they replace hold the placeholder.
func TestSyncHidesAServerWideStationsOwnerNoMemberSees(t *testing.T) {
	e := synced(t)
	e.stationClock()
	pl := e.nightsPlaylist(map[uid.ID]int64{e.film(e.library("movies"), "Lantern", "2001-01-01", "PG"): 90})
	var st api.Station
	e.expect(201, "POST", "/stations", e.plain.token, map[string]any{"name": "Nights", "playlistId": pl}, &st)
	e.expect(200, "PUT", "/admin/stations/"+itoa(st.Id)+"/server-wide", e.admin.token, map[string]any{"serverWide": true}, nil)
	friend := e.adult("friend@example.test", false)
	e.makeFriends(e.plain.account.ID, friend.account.ID)
	owner, household := e.plain.account.ID, e.plain.household.ID
	zero, err := uid.Parse("00000000-0000-7000-8000-000000000000")
	must(t, err)

	named := func(who user) bool {
		t.Helper()
		n := e.replicaCount(who.token, `SELECT (SELECT COUNT(*) FROM station WHERE id = ?1 AND owner_id = ?2 AND account_id = ?2
				AND owner_household_id = ?3 AND household_id = ?3)
			+ (SELECT COUNT(*) FROM playlist WHERE id = ?4 AND owner_id = ?2 AND account_id = ?2)`, st.Id, owner, household, pl)
		hidden := e.replicaCount(who.token, `SELECT (SELECT COUNT(*) FROM station WHERE id = ?1 AND owner_id IS NULL AND account_id = ?2
				AND owner_household_id IS NULL AND household_id = ?2)
			+ (SELECT COUNT(*) FROM playlist WHERE id = ?3 AND owner_id IS NULL AND account_id = ?2)`, st.Id, zero, pl)
		if n+hidden != 2 || n != 0 && n != 2 {
			t.Fatalf("%s: named %d, hidden %d", who.account.Email, n, hidden)
		}
		return n == 2
	}
	if !named(e.plain) || !named(friend) {
		t.Fatal("a household is not told the owner a member sees")
	}
	if named(e.admin) || named(e.adult("stranger@example.test", false)) {
		t.Fatal("a household learns who owns a server-wide station")
	}
}

// A client that predates afterVersion and after pages through the same
// changes with since and cursor, and waits with after.
func TestSyncAnswersTheDeprecatedParameterNames(t *testing.T) {
	e := synced(t)
	tok := e.plain.token
	_, v, _ := e.snapshot(tok)
	e.renameProfile(e.plain, "Renamed")
	page := func(path string) api.SyncChanges {
		t.Helper()
		var c api.SyncChanges
		e.expect(200, "GET", path, tok, nil, &c)
		return c
	}
	now := page(fmt.Sprintf("/sync/changes?schema=1&limit=1&afterVersion=%d", v))
	then := page(fmt.Sprintf("/sync/changes?schema=1&limit=1&since=%d", v))
	if now.Cursor == nil || !reflect.DeepEqual(now, then) {
		t.Fatalf("first page by afterVersion %+v, by since %+v", now, then)
	}
	now = page(fmt.Sprintf("/sync/changes?schema=1&limit=1&afterVersion=%d&after=%s", v, url.QueryEscape(*now.Cursor)))
	then = page(fmt.Sprintf("/sync/changes?schema=1&limit=1&since=%d&cursor=%s", v, url.QueryEscape(*then.Cursor)))
	if now.Tables == nil || !reflect.DeepEqual(now, then) {
		t.Fatalf("next page by after %+v, by cursor %+v", now, then)
	}
	var b api.SyncBell
	e.expect(200, "GET", fmt.Sprintf("/sync/version?after=%d", v), tok, nil, &b)
	if !b.Changed {
		t.Fatal("the bell by after missed a change")
	}
}

// asked answers path as token's device with Accept-Encoding as given, none
// when empty, and returns the body as it was sent: Go's client would
// otherwise ask for gzip and decode it.
func (e *env) asked(path, token, acceptEncoding string) (*http.Response, []byte) {
	e.t.Helper()
	req, err := http.NewRequest("GET", e.url+path, nil)
	must(e.t, err)
	req.Header.Set("Authorization", "Bearer "+token)
	if acceptEncoding != "" {
		req.Header.Set("Accept-Encoding", acceptEncoding)
	}
	res, err := (&http.Client{Transport: &http.Transport{DisableCompression: true}}).Do(req)
	must(e.t, err)
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	must(e.t, err)
	return res, body
}

func gunzipped(t *testing.T, b []byte) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(b))
	must(t, err)
	out, err := io.ReadAll(zr)
	must(t, err)
	return out
}

// kept lists the snapshot files the server holds, by name.
func (e *env) kept() []string {
	e.t.Helper()
	files, err := filepath.Glob(filepath.Join(e.svc.Sync.Dir, "*"))
	must(e.t, err)
	for i, f := range files {
		files[i] = filepath.Base(f)
	}
	return files
}

const snapshotPath = "/sync/snapshot?schema=1"

// A client that accepts gzip gets the snapshot compressed, with the length
// of what is sent and the bytes of the file it would otherwise get; one
// that does not gets that file as before.
func TestSyncSnapshotIsGzippedWhenAccepted(t *testing.T) {
	e := synced(t)
	tok := e.plain.token
	plain, want := e.asked(snapshotPath, tok, "")
	if plain.StatusCode != 200 || plain.Header.Get("Content-Type") != "application/vnd.sqlite3" ||
		plain.Header.Get("Content-Encoding") != "" || plain.Header.Get("Vary") != "" || plain.ContentLength != int64(len(want)) {
		t.Fatalf("without Accept-Encoding: %d %v, %d bytes", plain.StatusCode, plain.Header, len(want))
	}
	for _, accept := range []string{"gzip", "deflate, gzip;q=0.8, br"} {
		res, sent := e.asked(snapshotPath, tok, accept)
		if res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/vnd.sqlite3" ||
			res.Header.Get("Content-Encoding") != "gzip" || !slices.Equal(res.Header.Values("Vary"), []string{"Accept-Encoding"}) {
			t.Fatalf("with %q: %d %v", accept, res.StatusCode, res.Header)
		}
		if res.ContentLength != int64(len(sent)) || len(sent) >= len(want) {
			t.Errorf("with %q: %d bytes of %d declared, the file %d", accept, len(sent), res.ContentLength, len(want))
		}
		if !bytes.Equal(gunzipped(t, sent), want) {
			t.Errorf("with %q: the decompressed snapshot is not the identity one", accept)
		}
	}
	// A client that asks for something else gets the file as it is.
	res, body := e.asked(snapshotPath, tok, "identity")
	if res.Header.Get("Content-Encoding") != "" || !bytes.Equal(body, want) {
		t.Errorf("with identity: %v", res.Header)
	}
}

// A snapshot an older server built has no gzip beside it; the first
// client that accepts gzip gets one made, and the next the same file.
func TestSyncSnapshotGzipIsMadeForAnOlderSnapshot(t *testing.T) {
	e := synced(t)
	tok := e.plain.token
	old, err := e.svc.Sync.Snapshot(context.Background(), e.plain.household.ID)
	must(t, err)
	_ = old.Close()
	want, err := os.ReadFile(old.Path)
	must(t, err)
	if len(e.kept()) != 1 {
		t.Fatalf("an older server's cache: %v", e.kept())
	}
	res, sent := e.asked(snapshotPath, tok, "gzip")
	if res.Header.Get("Content-Encoding") != "gzip" || res.ContentLength != int64(len(sent)) || !bytes.Equal(gunzipped(t, sent), want) {
		t.Fatalf("%v, %d bytes", res.Header, len(sent))
	}
	if kept := e.kept(); len(kept) != 2 || kept[1] != filepath.Base(old.Path)+".gz" {
		t.Errorf("cache holds %v", kept)
	}
	if _, again := e.asked(snapshotPath, tok, "gzip"); !bytes.Equal(again, sent) {
		t.Error("another ask sent another file")
	}
}

// A snapshot built anew leaves the older one's gzip behind it no more than
// its file.
func TestSyncSnapshotRebuildDropsTheOlderGzip(t *testing.T) {
	e := synced(t)
	tok := e.plain.token
	e.asked(snapshotPath, tok, "gzip")
	first := e.kept()
	if len(first) != 2 {
		t.Fatalf("cache holds %v", first)
	}
	e.renameProfile(e.plain, "Renamed")
	_, sent := e.asked(snapshotPath, tok, "gzip")
	if now := e.kept(); len(now) != 2 || slices.Contains(first, now[0]) || slices.Contains(first, now[1]) {
		t.Errorf("cache held %v and holds %v", first, now)
	}
	if got := gunzipped(t, sent); len(got) == 0 {
		t.Error("an empty snapshot")
	}
}
