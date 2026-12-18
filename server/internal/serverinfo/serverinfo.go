// Package serverinfo holds the server's own identity, set at first run, and
// its repository.
package serverinfo

import (
	"errors"
	"net"
	"strings"
	"time"
	"unicode"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/mail"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// Info is the single server row.
type Info struct {
	Name string
	// TasksPaused holds scheduled and file-change task runs; Run now still runs.
	TasksPaused bool
	// Gravatar shows adults' Gravatar pictures.
	Gravatar bool
	// TMDBKey is the saved TMDB API key, empty when none is saved. It is a
	// secret: never served or logged.
	TMDBKey string
	// RequestsEnabled lets adults browse TMDB and request titles. It can be
	// on only while TMDBKey is saved.
	RequestsEnabled bool
	// RequestsAutoApprove makes every new request start approved. It
	// stands whether or not requests are on.
	RequestsAutoApprove bool
	// Metadata is where titles' metadata and artwork come from.
	Metadata Sources
	// ReadAheadSeconds is how far past the newest segment a player fetched
	// a stream is converted, and the forward buffer players are asked to hold.
	ReadAheadSeconds int
	// MaxTranscodes is how many video transcodes run at once.
	MaxTranscodes int
	// TranscodeCacheCapBytes is how much the segment cache holds before idle
	// sessions' segments are pruned.
	TranscodeCacheCapBytes int64
	Email                  Email
	CreatedAt              time.Time
	ModifiedAt             time.Time
}

// Repo persists the server row.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

// Get returns the server row, or db.ErrNotFound before first run.
func (r *Repo) Get() (*Info, error) {
	var i Info
	var created, modified int64
	e := &i.Email
	if err := r.d.QueryRow(`SELECT name, tasks_paused, gravatar, COALESCE(tmdb_key, ''), requests_enabled, requests_auto_approve, metadata_source, metadata_mode, read_ahead_seconds, max_transcodes,
		transcode_cache_cap_bytes, email_enabled, COALESCE(smtp_host, ''), smtp_port, smtp_encryption, COALESCE(smtp_username, ''),
		COALESCE(smtp_password, ''), COALESCE(email_from, ''), created_at, modified_at FROM server_info WHERE id = 1`).
		Scan(&i.Name, &i.TasksPaused, &i.Gravatar, &i.TMDBKey, &i.RequestsEnabled, &i.RequestsAutoApprove, &i.Metadata.Source, &i.Metadata.Mode, &i.ReadAheadSeconds, &i.MaxTranscodes,
			&i.TranscodeCacheCapBytes, &e.Enabled, &e.Host, &e.Port, &e.Encryption, &e.Username, &e.Password, &e.From, &created, &modified); err != nil {
		return nil, db.Wrap(err)
	}
	i.CreatedAt, i.ModifiedAt = db.FromMs(created), db.FromMs(modified)
	return &i, nil
}

// ID returns the server's id, made and kept the first time it is asked
// for; db.ErrNotFound before first run.
func (r *Repo) ID() (uid.ID, error) {
	var id *uid.ID
	if err := r.d.QueryRow(`SELECT server_id FROM server_info WHERE id = 1`).Scan(&id); err != nil {
		return uid.ID{}, db.Wrap(err)
	}
	if id != nil {
		return *id, nil
	}
	// A concurrent first ask keeps whichever id was written first.
	if _, err := r.d.Exec(`UPDATE server_info SET server_id = ? WHERE id = 1 AND server_id IS NULL`, uid.New()); err != nil {
		return uid.ID{}, db.Wrap(err)
	}
	return r.ID()
}

// Save creates or renames the server row.
func (r *Repo) Save(name string) error {
	now := db.Ms(time.Now().UTC())
	_, err := r.d.Exec(`INSERT INTO server_info (id, name, created_at, modified_at) VALUES (1, ?1, ?2, ?2)
		ON CONFLICT (id) DO UPDATE SET name = ?1, modified_at = ?2`, name, now)
	return db.Wrap(err)
}

// Update writes the editable fields of the server row, changed by by;
// db.ErrNotFound before first run.
func (r *Repo) Update(i *Info, by *uid.ID) error {
	return db.ExecOne(r.d, `UPDATE server_info SET name = ?, tasks_paused = ?, gravatar = ?, modified_at = ?, modified_by = ? WHERE id = 1`,
		i.Name, i.TasksPaused, i.Gravatar, db.Ms(time.Now().UTC()), by)
}

// SetTMDBKey saves the TMDB API key, or removes it when key is empty;
// db.ErrNotFound before first run.
func (r *Repo) SetTMDBKey(key string) error {
	return db.ExecOne(r.d, `UPDATE server_info SET tmdb_key = NULLIF(?, ''), modified_at = ? WHERE id = 1`, key, db.Ms(time.Now().UTC()))
}

// SetRequests turns requests on or off; db.ErrNotFound before first run.
func (r *Repo) SetRequests(on bool) error {
	return db.ExecOne(r.d, `UPDATE server_info SET requests_enabled = ?, modified_at = ? WHERE id = 1`, on, db.Ms(time.Now().UTC()))
}

// SetRequestsAutoApprove turns automatic approval of new requests on or
// off; db.ErrNotFound before first run.
func (r *Repo) SetRequestsAutoApprove(on bool) error {
	return db.ExecOne(r.d, `UPDATE server_info SET requests_auto_approve = ?, modified_at = ? WHERE id = 1`, on, db.Ms(time.Now().UTC()))
}

// Metadata sources and modes.
const (
	Local     = "local"
	Remote    = "remote"
	Only      = "only"
	Preferred = "preferred"
)

// Sources is the pair of metadata settings: Source is Local (the files'
// tags, art and sidecars) or Remote (TMDB, MusicBrainz, the Cover Art
// Archive, YouTube avatars); Mode Only uses no other, Preferred fills each
// field Source lacks from the other.
type Sources struct{ Source, Mode string }

// Default is every server's setting until an admin changes it.
var Default = Sources{Local, Only}

// UseRemote reports whether remote data is shown and fetched.
func (s Sources) UseRemote() bool { return s.Source == Remote || s.Mode == Preferred }

// Valid reports whether both settings are known values.
func (s Sources) Valid() bool {
	return (s.Source == Local || s.Source == Remote) && (s.Mode == Only || s.Mode == Preferred)
}

// Sources returns the metadata settings, Default before first run.
func (r *Repo) Sources() (Sources, error) {
	i, err := r.Get()
	switch {
	case errors.Is(err, db.ErrNotFound):
		return Default, nil
	case err != nil:
		return Sources{}, err
	}
	return i.Metadata, nil
}

// SetSources saves the metadata settings; db.ErrNotFound before first run.
func (r *Repo) SetSources(s Sources) error {
	return db.ExecOne(r.d, `UPDATE server_info SET metadata_source = ?, metadata_mode = ?, modified_at = ? WHERE id = 1`,
		s.Source, s.Mode, db.Ms(time.Now().UTC()))
}

// DefaultReadAhead is every server's read-ahead, in seconds, until an admin
// changes it.
const DefaultReadAhead = 300

// ReadAhead returns the read-ahead in seconds, DefaultReadAhead before
// first run.
func (r *Repo) ReadAhead() (int, error) {
	i, err := r.Get()
	switch {
	case errors.Is(err, db.ErrNotFound):
		return DefaultReadAhead, nil
	case err != nil:
		return 0, err
	}
	return i.ReadAheadSeconds, nil
}

// SetReadAhead saves the read-ahead in seconds, which the row keeps within
// 30 to 600; db.ErrNotFound before first run.
func (r *Repo) SetReadAhead(seconds int) error {
	return db.ExecOne(r.d, `UPDATE server_info SET read_ahead_seconds = ?, modified_at = ? WHERE id = 1`, seconds, db.Ms(time.Now().UTC()))
}

// Every server's transcode limits until an admin changes them.
const (
	DefaultMaxTranscodes          = 3
	DefaultTranscodeCacheCapBytes = 20_000_000_000
)

// TranscodeLimits returns the transcode limit and the cache cap in bytes,
// the defaults before first run.
func (r *Repo) TranscodeLimits() (int, int64, error) {
	i, err := r.Get()
	switch {
	case errors.Is(err, db.ErrNotFound):
		return DefaultMaxTranscodes, DefaultTranscodeCacheCapBytes, nil
	case err != nil:
		return 0, 0, err
	}
	return i.MaxTranscodes, i.TranscodeCacheCapBytes, nil
}

// SetTranscodeLimits saves the transcode limit and the cache cap in bytes,
// which the row keeps within 1 to 8 and 1 GB to 1 TB; db.ErrNotFound
// before first run.
func (r *Repo) SetTranscodeLimits(maxTranscodes int, cacheCapBytes int64) error {
	return db.ExecOne(r.d, `UPDATE server_info SET max_transcodes = ?, transcode_cache_cap_bytes = ?, modified_at = ? WHERE id = 1`,
		maxTranscodes, cacheCapBytes, db.Ms(time.Now().UTC()))
}

// Email encryptions: TLS from the first byte, as on port 465, or STARTTLS
// after a plain greeting, as on 587. Mail is never sent unencrypted.
const (
	TLS      = "tls"
	STARTTLS = "starttls"
)

// Email is the mail server the server sends through. Password is a secret:
// never served or logged.
type Email struct {
	Enabled                  bool
	Host                     string
	Port                     int
	Encryption               string
	Username, Password, From string
}

// Invalid names the first field, as the API names it, that keeps e from
// being saved and says why; "" when e may be saved.
func (e Email) Invalid() (field, msg string) {
	switch {
	case e.Encryption != TLS && e.Encryption != STARTTLS:
		return "email.encryption", "tls or starttls"
	case e.Port < 1 || e.Port > 65535:
		return "email.port", "1 to 65535"
	case strings.ContainsFunc(e.Host, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || r == '/' }),
		strings.Contains(e.Host, ":") && net.ParseIP(e.Host) == nil:
		return "email.host", "a host name or address alone, such as smtp.example.com"
	case e.From != "" && !mail.Bare(e.From):
		return "email.from", "an email address alone, such as tv@example.com"
	case e.Enabled && e.Host == "":
		return "email.host", "required to send email"
	case e.Enabled && e.From == "":
		return "email.from", "required to send email"
	}
	return "", ""
}

// SetEmail saves the mail server; db.ErrNotFound before first run.
func (r *Repo) SetEmail(e Email) error {
	return db.ExecOne(r.d, `UPDATE server_info SET email_enabled = ?, smtp_host = NULLIF(?, ''), smtp_port = ?, smtp_encryption = ?,
		smtp_username = NULLIF(?, ''), smtp_password = NULLIF(?, ''), email_from = NULLIF(?, ''), modified_at = ? WHERE id = 1`,
		e.Enabled, e.Host, e.Port, e.Encryption, e.Username, e.Password, e.From, db.Ms(time.Now().UTC()))
}
