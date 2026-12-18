package service

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/live"
	"github.com/rabbitears-media/server/server/internal/mediarequest"
	"github.com/rabbitears-media/server/server/internal/tmdb"
	"github.com/rabbitears-media/server/server/internal/uid"
)

var (
	// ErrInLibrary is a request for a title the library already has.
	ErrInLibrary = errors.New("the library already has it")
	// ErrRequestDeclined is a request for a title whose request an admin declined.
	ErrRequestDeclined = errors.New("an admin declined the request for this title")
	// ErrNotAllowed is a request operation by a kid, or an admin-only one by
	// anyone else.
	ErrNotAllowed = errors.New("not allowed")
)

// InvalidError is a request the service refuses as malformed.
type InvalidError struct{ Field, Message string }

func (e *InvalidError) Error() string { return e.Field + ": " + e.Message }

const (
	maxReason      = 500
	maxExternalRef = 200
)

// RequestSettings is what the server's settings say about requests.
type RequestSettings interface {
	RequestsOn() bool
	AutoApprove() bool
}

// TitleSource reads a title and its seasons from TMDB.
type TitleSource interface {
	MovieTitle(ctx context.Context, id int64) (*tmdb.TitleDetails, error)
	ShowTitle(ctx context.Context, id int64) (*tmdb.TitleDetails, error)
}

// TitleRef names a title by its TMDB id.
type TitleRef struct {
	Kind   string
	TMDBID int64
}

// TitleStatus is what the library and the requests say of a title.
type TitleStatus struct {
	// ItemID is the matched library item.
	ItemID  *uid.ID
	Request *mediarequest.Request
	// Mine is whether the caller is a requester.
	Mine bool
}

// Caller is the service's view of who acts: the active profile, which is
// the requester, and whether it counts as an admin.
type Caller struct {
	Profile *account.Account
	Admin   bool
}

// RequestUpdate is an admin's change to a request; nil fields stay.
type RequestUpdate struct {
	Status, Reason, ExternalRef *string
	ImportedAt                  *time.Time
}

// RequestService owns every rule of requests for titles outside the library.
type RequestService struct {
	repo     *mediarequest.Repo
	d        db.DBTX
	settings RequestSettings
	// Titles is TMDB; set before the first request.
	Titles TitleSource
	Events *live.Hub
	// Now stamps requesters; nil is the clock.
	Now func() time.Time
}

// NewRequestService returns a RequestService over d.
func NewRequestService(d db.DBTX, settings RequestSettings) *RequestService {
	return &RequestService{repo: mediarequest.New(d), d: d, settings: settings}
}

func (s *RequestService) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

// allow refuses a kid, then any caller while requests are off.
func (s *RequestService) allow(who Caller) error {
	if who.Profile.Kind == account.Kid {
		return ErrNotAllowed
	}
	if !s.settings.RequestsOn() {
		return ErrRequestsOff
	}
	return nil
}

// startStatus is where a new or reopened request starts for who.
func (s *RequestService) startStatus(who Caller) string {
	if who.Admin || s.settings.AutoApprove() {
		return mediarequest.Approved
	}
	return mediarequest.Pending
}

func (s *RequestService) announce(q *mediarequest.Request) {
	s.Events.Publish(live.Event{Kind: live.Request, Change: q.Status, RequestID: new(q.ID)})
}

// Create makes who a requester of the title, creating its request when
// there is none. created is whether the request is new.
func (s *RequestService) Create(ctx context.Context, who Caller, kind string, tmdbID int64, seasons []int) (q *mediarequest.Request, created bool, err error) {
	if err := s.allow(who); err != nil {
		return nil, false, err
	}
	var det *tmdb.TitleDetails
	switch kind {
	case "movie":
		if len(seasons) > 0 {
			return nil, false, &InvalidError{"seasons", "a movie has none"}
		}
		det, err = s.Titles.MovieTitle(ctx, tmdbID)
	case "show":
		if len(seasons) == 0 {
			return nil, false, &InvalidError{"seasons", "name at least one season"}
		}
		det, err = s.Titles.ShowTitle(ctx, tmdbID)
		if err == nil {
			seasons, err = checkSeasons(det, seasons)
		}
	default:
		return nil, false, &InvalidError{"kind", "movie or show"}
	}
	if err != nil {
		return nil, false, err
	}
	if kind == "movie" {
		ids, err := s.libraryItems("movie", []int64{tmdbID})
		if err != nil {
			return nil, false, err
		}
		if len(ids) > 0 {
			return nil, false, ErrInLibrary
		}
	} else {
		have, err := s.SeasonsInLibrary(tmdbID)
		if err != nil {
			return nil, false, err
		}
		seasons = slices.DeleteFunc(seasons, func(n int) bool { return have[n] })
		if len(seasons) == 0 {
			return nil, false, ErrInLibrary
		}
	}

	status := s.startStatus(who)
	existing, err := s.repo.ByTitle(kind, tmdbID)
	if errors.Is(err, db.ErrNotFound) {
		n := &mediarequest.Request{Kind: kind, TMDBID: tmdbID, Title: det.Name, ReleaseDate: det.ReleaseDate, PosterPath: det.PosterPath,
			Status: status}
		if det.TVDBID != 0 {
			n.TVDBID = new(det.TVDBID)
		}
		for _, number := range seasons {
			n.Seasons = append(n.Seasons, mediarequest.Season{Number: number})
		}
		if err = s.repo.Create(n, who.Profile.ID); err == nil {
			s.announce(n)
			return n, true, nil
		}
		if !errors.Is(err, db.ErrConflict) {
			return nil, false, err
		}
		// Someone requested the title between the lookup and the insert.
		existing, err = s.repo.ByTitle(kind, tmdbID)
	}
	if err != nil {
		return nil, false, err
	}
	if existing.Status == mediarequest.Declined {
		return nil, false, ErrRequestDeclined
	}
	if err := s.repo.AddRequester(existing.ID, who.Profile.ID, s.now()); err != nil {
		return nil, false, err
	}
	added, err := s.repo.AddSeasons(existing.ID, seasons)
	if err != nil {
		return nil, false, err
	}
	if (kind == "movie" && existing.Status == mediarequest.Available) || (kind == "show" && added > 0) {
		changed := existing.Status != status
		existing.Status = status
		existing.Reason, existing.ImportedAt = "", nil
		if err := s.repo.Update(existing, &who.Profile.ID); err != nil {
			return nil, false, err
		}
		if changed {
			s.announce(existing)
		}
	}
	q, err = s.repo.Get(existing.ID)
	return q, false, err
}

// checkSeasons returns the requested seasons sorted and without repeats, or
// refuses one TMDB does not list for the show; season 0 is never listed.
func checkSeasons(det *tmdb.TitleDetails, seasons []int) ([]int, error) {
	listed := map[int]bool{}
	for _, v := range det.Seasons {
		listed[v.Number] = v.Number >= 1
	}
	for _, n := range seasons {
		if !listed[n] {
			return nil, &InvalidError{"seasons", fmt.Sprintf("season %d is not one the show has", n)}
		}
	}
	out := slices.Clone(seasons)
	slices.Sort(out)
	return slices.Compact(out), nil
}

func (s *RequestService) visible(who Caller, id uid.ID) (*mediarequest.Request, error) {
	q, err := s.repo.Get(id)
	if err != nil {
		return nil, err
	}
	if !who.Admin && !slices.ContainsFunc(q.Requesters, func(r mediarequest.Requester) bool { return r.AccountID == who.Profile.ID }) {
		return nil, db.ErrNotFound
	}
	return q, nil
}

// Get returns a request an admin, or one of its requesters, may read;
// anyone else gets db.ErrNotFound. Its Requesters are everyone's; the
// caller hides them from non-admins.
func (s *RequestService) Get(who Caller, id uid.ID) (*mediarequest.Request, error) {
	if err := s.allow(who); err != nil {
		return nil, err
	}
	return s.visible(who, id)
}

// List returns every request to an admin and the caller's own to anyone
// else, newest first; mine narrows an admin's to their own too.
func (s *RequestService) List(who Caller, status string, mine bool) ([]*mediarequest.Request, error) {
	if err := s.allow(who); err != nil {
		return nil, err
	}
	f := mediarequest.Filter{Status: status}
	if mine || !who.Admin {
		f.Requester = &who.Profile.ID
	}
	return s.repo.List(f)
}

var settable = []string{mediarequest.Approved, mediarequest.Declined, mediarequest.Processing, mediarequest.Failed}

// Update is an admin's change to a request.
func (s *RequestService) Update(ctx context.Context, who Caller, id uid.ID, u RequestUpdate) (*mediarequest.Request, error) {
	if err := s.allow(who); err != nil {
		return nil, err
	}
	if !who.Admin {
		return nil, ErrNotAllowed
	}
	if u.Status != nil && !slices.Contains(settable, *u.Status) {
		return nil, &InvalidError{"status", "approved, declined, processing or failed"}
	}
	if u.Reason != nil && len([]rune(*u.Reason)) > maxReason {
		return nil, &InvalidError{"reason", fmt.Sprintf("at most %d characters", maxReason)}
	}
	if u.ExternalRef != nil && len([]rune(*u.ExternalRef)) > maxExternalRef {
		return nil, &InvalidError{"externalRef", fmt.Sprintf("at most %d characters", maxExternalRef)}
	}
	q, err := s.repo.Get(id)
	if err != nil {
		return nil, err
	}
	was := q.Status
	if u.Status != nil {
		q.Status = *u.Status
		if q.Status == mediarequest.Approved {
			q.Reason, q.ImportedAt = "", nil
			if q.Kind == "show" && q.TVDBID == nil {
				// A failed lookup leaves the id missing, as it was.
				if det, err := s.Titles.ShowTitle(ctx, q.TMDBID); err == nil && det.TVDBID != 0 {
					q.TVDBID = new(det.TVDBID)
				}
			}
		}
	}
	if u.Reason != nil {
		q.Reason = *u.Reason
	}
	if q.Status != mediarequest.Declined && q.Status != mediarequest.Failed {
		q.Reason = ""
	}
	if u.ExternalRef != nil {
		q.ExternalRef = *u.ExternalRef
	}
	if u.ImportedAt != nil {
		q.ImportedAt = u.ImportedAt
	}
	if err := s.repo.Update(q, &who.Profile.ID); err != nil {
		return nil, err
	}
	if q.Status != was {
		s.announce(q)
	}
	return q, nil
}

// Delete removes a request for an admin. For another requester it withdraws
// their ask, and removes the request only when no requester is left and it
// is still pending. Anyone else gets db.ErrNotFound.
func (s *RequestService) Delete(who Caller, id uid.ID) error {
	if err := s.allow(who); err != nil {
		return err
	}
	q, err := s.visible(who, id)
	if err != nil {
		return err
	}
	if who.Admin {
		return s.repo.Delete(id)
	}
	left, err := s.repo.RemoveRequester(id, who.Profile.ID)
	if err != nil || left > 0 || q.Status != mediarequest.Pending {
		return err
	}
	return s.repo.Delete(id)
}

// libraryItems maps TMDB ids to the matched library item of kind, the
// earliest when several match.
func (s *RequestService) libraryItems(kind string, tmdbIDs []int64) (map[int64]uid.ID, error) {
	out := map[int64]uid.ID{}
	if len(tmdbIDs) == 0 {
		return out, nil
	}
	args, marks := []any{kind}, ""
	for _, id := range tmdbIDs {
		args, marks = append(args, id), marks+"?,"
	}
	rows, err := s.d.Query(`SELECT m.provider_id, MIN(i.id) FROM item i JOIN item_metadata m ON m.item_id = i.id
		WHERE i.kind = ? AND m.provider = 'tmdb' AND m.status = 'matched' AND m.provider_id IN (`+marks[:len(marks)-1]+`)
		GROUP BY m.provider_id`, args...)
	_, err = db.Collect(rows, err, func(sc db.Scanner) (struct{}, error) {
		var tmdbID int64
		var id uid.ID
		if err := sc.Scan(&tmdbID, &id); err != nil {
			return struct{}{}, db.Wrap(err)
		}
		out[tmdbID] = id
		return struct{}{}, nil
	})
	return out, err
}

// SeasonsInLibrary reports which seasons of the show matched to tmdbID have
// an episode in the library.
func (s *RequestService) SeasonsInLibrary(tmdbID int64) (map[int]bool, error) {
	rows, err := s.d.Query(`SELECT DISTINCT se.season_number FROM item sh
		JOIN item_metadata m ON m.item_id = sh.id AND m.provider = 'tmdb' AND m.status = 'matched' AND m.provider_id = ?
		JOIN item se ON se.parent_id = sh.id AND se.kind = 'season' AND se.season_number IS NOT NULL
		WHERE sh.kind = 'show' AND EXISTS (SELECT 1 FROM item e WHERE e.parent_id = se.id AND e.kind = 'episode')`, tmdbID)
	ns, err := db.Collect(rows, err, func(sc db.Scanner) (int, error) {
		var n int
		return n, db.Wrap(sc.Scan(&n))
	})
	out := make(map[int]bool, len(ns))
	for _, n := range ns {
		out[n] = true
	}
	return out, err
}

// Statuses answers, for every ref, what the library and the requests say of
// it for the profile who.
func (s *RequestService) Statuses(who uid.ID, refs []TitleRef) (map[TitleRef]TitleStatus, error) {
	out := make(map[TitleRef]TitleStatus, len(refs))
	byKind := map[string][]int64{}
	for _, r := range refs {
		out[r] = TitleStatus{}
		byKind[r.Kind] = append(byKind[r.Kind], r.TMDBID)
	}
	for kind, ids := range byKind {
		items, err := s.libraryItems(kind, ids)
		if err != nil {
			return nil, err
		}
		qs, err := s.repo.ByTitles(kind, ids)
		if err != nil {
			return nil, err
		}
		for id, itemID := range items {
			out[TitleRef{kind, id}] = TitleStatus{ItemID: &itemID}
		}
		for _, q := range qs {
			ref := TitleRef{kind, q.TMDBID}
			st := out[ref]
			st.Request = q
			st.Mine = slices.ContainsFunc(q.Requesters, func(r mediarequest.Requester) bool { return r.AccountID == who })
			out[ref] = st
		}
	}
	return out, nil
}

// Reconcile marks available the requests whose titles the library now has,
// and returns a summary.
func (s *RequestService) Reconcile(ctx context.Context) (string, error) {
	open, err := s.repo.List(mediarequest.Filter{Open: true})
	if err != nil {
		return "", err
	}
	made := 0
	for _, q := range open {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		ok, err := s.reconcile(q)
		if err != nil {
			return "", err
		}
		if ok {
			made++
		}
	}
	return fmt.Sprintf("%d requests now available", made), nil
}

// reconcile reports whether q became available.
func (s *RequestService) reconcile(q *mediarequest.Request) (bool, error) {
	if q.Kind == "movie" {
		items, err := s.libraryItems("movie", []int64{q.TMDBID})
		if err != nil || len(items) == 0 {
			return false, err
		}
	} else {
		have, err := s.SeasonsInLibrary(q.TMDBID)
		if err != nil {
			return false, err
		}
		all := len(q.Seasons) > 0
		for _, v := range q.Seasons {
			if v.Available {
				continue
			}
			if !have[v.Number] {
				all = false
				continue
			}
			if err := s.repo.SetSeasonAvailable(q.ID, v.Number); err != nil {
				return false, err
			}
		}
		if !all {
			return false, nil
		}
	}
	q.Status = mediarequest.Available
	if err := s.repo.Update(q, nil); err != nil {
		return false, err
	}
	s.announce(q)
	return true, nil
}
