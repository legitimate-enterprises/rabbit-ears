package logstore_test

import (
	"bytes"
	"log/slog"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func logged(t *testing.T, m logstore.Message, args ...any) (*logstore.Entry, string) {
	t.Helper()
	var stderr bytes.Buffer
	sink := &memSink{}
	l := slog.New(logstore.NewHandler(slog.NewTextHandler(&stderr, nil), sink, slog.LevelInfo)).With("source", "auth")
	m.Info(l, args...)
	if len(sink.es) != 1 {
		t.Fatalf("entries %d", len(sink.es))
	}
	return sink.es[0], stderr.String()
}

func text(s string) logstore.Part { return logstore.Part{Text: s} }

func ref(k logstore.Kind, n int, name string) logstore.Part {
	return logstore.Part{Ref: &logstore.Ref{Kind: k, ID: uid.N(n), Name: name}}
}

// A message names objects by reference; the message column keeps it as
// plain text with the names inline, and the parts list back in order.
func TestMessagePartsStoreAndListInOrder(t *testing.T) {
	d := dbtest.Open(t)
	r := logstore.New(d)
	e, stderr := logged(t, logstore.Msg("Moved ", logstore.Profile.Of(uid.N(1), "Jacob"), " to household ", logstore.Household.Of(uid.N(2), "Mark"),
		" in session ", logstore.Session.Of(uid.N(3), ""), " by ", logstore.Profile.Of(uid.N(4), "Chris")), "attempt", 2)
	wantMsg := "Moved Jacob to household Mark in session " + uid.N(3).String() + " by Chris attempt=2"
	if e.Message != wantMsg {
		t.Errorf("message %q", e.Message)
	}
	if !strings.Contains(stderr, `msg="`+wantMsg[:len(wantMsg)-len(" attempt=2")]+`"`) || strings.Contains(stderr, "parts") {
		t.Errorf("stderr %q", stderr)
	}
	want := []logstore.Part{text("Moved "), ref(logstore.Profile, 1, "Jacob"), text(" to household "), ref(logstore.Household, 2, "Mark"),
		text(" in session "), ref(logstore.Session, 3, ""), text(" by "), ref(logstore.Profile, 4, "Chris"), text(" attempt=2")}
	if !reflect.DeepEqual(e.Parts, want) {
		t.Fatalf("parts %+v", e.Parts)
	}
	e.At = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	must(t, r.Insert(e))
	must(t, r.Insert(entry(e.At.Add(time.Minute), "info", "scan", "plain")))
	got, err := r.List(logstore.Filter{})
	if err != nil || len(got) != 2 || got[0].Parts != nil || got[1].Message != wantMsg || !reflect.DeepEqual(got[1].Parts, want) {
		t.Fatalf("%+v %v", got, err)
	}
	if got, _ := r.List(logstore.Filter{Q: "household mark"}); len(got) != 1 {
		t.Errorf("search the flattened message: %d", len(got))
	}
	must(t, r.Prune(time.Time{}, 0, 0))
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM log_part`).Scan(&n); err != nil || n != 0 {
		t.Errorf("pruning leaves %d parts (%v)", n, err)
	}
}

// Text and names are scrubbed and escaped as any message is; a name that
// reads as a reference or as HTML stays one plain name, and text that does
// stays plain text.
func TestMessagePartsAreScrubbedAndNeverParsed(t *testing.T) {
	r := logstore.New(dbtest.Open(t))
	forged := `<img src=x onerror=alert(1)> [profile ` + uid.N(9).String() + `]`
	e, stderr := logged(t, logstore.Msg("Signed in with token=SECRET1 as ", logstore.Profile.Of(uid.N(1), "Bearer SECRET2\nlevel=ERROR"),
		" from ", forged, " on ", logstore.Device.Of(uid.N(2), forged)))
	want := []logstore.Part{text("Signed in with token=[redacted] as "), ref(logstore.Profile, 1, `Bearer [redacted]\nlevel=ERROR`),
		text(" from " + forged + " on "), ref(logstore.Device, 2, forged)}
	if !reflect.DeepEqual(e.Parts, want) {
		t.Fatalf("parts %+v", e.Parts)
	}
	for name, s := range map[string]string{"stored": e.Message, "stderr": stderr} {
		if strings.Contains(s, "SECRET") || strings.Contains(strings.TrimSuffix(s, "\n"), "\n") {
			t.Errorf("%s %q", name, s)
		}
	}
	e.At = time.Now()
	must(t, r.Insert(e))
	got, err := r.List(logstore.Filter{})
	if err != nil || !reflect.DeepEqual(got[0].Parts, want) {
		t.Fatalf("%+v %v", got, err)
	}
}

// Kinds are a closed set: an entry naming any other is refused whole.
func TestInsertRefusesUnknownKind(t *testing.T) {
	d := dbtest.Open(t)
	r := logstore.New(d)
	e := entry(time.Now(), "info", "auth", "x")
	e.Parts = []logstore.Part{text("Deleted "), ref("bogus", 1, "x")}
	if err := r.Insert(e); err == nil {
		t.Fatal("want an error")
	}
	if got, _ := r.List(logstore.Filter{}); len(got) != 0 {
		t.Fatalf("stored %+v", got)
	}
	for _, q := range []string{
		`INSERT INTO log_part (log_entry_id, ordinal, text, kind, ref_id, name) VALUES (?, 0, 'x', 'profile', ?, 'n')`,
		`INSERT INTO log_part (log_entry_id, ordinal, text, kind, ref_id, name) VALUES (?, 0, NULL, 'bogus', ?, 'n')`,
		`INSERT INTO log_part (log_entry_id, ordinal, text, kind, ref_id, name) VALUES (?, 0, NULL, 'profile', ?, NULL)`,
	} {
		must(t, r.Insert(entry(time.Now(), "info", "auth", "y")))
		var id uid.ID
		must(t, d.QueryRow(`SELECT id FROM log_entry ORDER BY id DESC LIMIT 1`).Scan(&id))
		if _, err := d.Exec(q, id, uid.N(1)); err == nil {
			t.Errorf("accepted %s", q)
		}
	}
}
