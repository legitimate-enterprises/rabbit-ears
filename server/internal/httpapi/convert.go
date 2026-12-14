package httpapi

import (
	"path/filepath"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/genre"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/household"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/joincode"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/person"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/task"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
)

const defaultLimit = 50

func paging(limit, offset *int) (int, int) {
	return or(limit, defaultLimit), or(offset, 0)
}

// window trims rows fetched with limit+1 at offset and reports where the
// next page starts, if there is one.
func window[T any](rows []T, limit, offset int) ([]T, *int) {
	if len(rows) > limit {
		next := offset + limit
		return rows[:limit], &next
	}
	return rows, nil
}

// slicePage pages a list the repository returns whole.
func slicePage[T any](all []T, limit, offset int) ([]T, *int) {
	if offset >= len(all) {
		return nil, nil
	}
	return window(all[offset:], limit, offset)
}

// mapAll never returns nil, so required arrays encode as [] rather than null.
func mapAll[T, U any](in []T, f func(T) U) []U {
	out := make([]U, 0, len(in))
	for _, v := range in {
		out = append(out, f(v))
	}
	return out
}

// mapErr is mapAll for an f that can fail.
func mapErr[T, U any](in []T, f func(T) (U, error)) ([]U, error) {
	out := make([]U, 0, len(in))
	for _, v := range in {
		u, err := f(v)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, nil
}

// renamed is a query parameter sent as name, or as old, its deprecated
// name, by a client that predates name; sent as both, it is a bad_request.
func renamed[T any](name string, v *T, old string, was *T) (*T, error) {
	if was == nil {
		return v, nil
	}
	if v != nil {
		return nil, invalid(old, "send "+name+" alone")
	}
	return was, nil
}

func or[T any](p *T, def T) T {
	if p == nil {
		return def
	}
	return *p
}

// optTrue is absent for false, as an optional boolean that means false
// when absent is sent.
func optTrue(b bool) *bool {
	if !b {
		return nil
	}
	return &b
}

func optStr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func optEnum[T ~string](s string) *T {
	if s == "" {
		return nil
	}
	v := T(s)
	return &v
}

func enumStr[T ~string](p *T) string {
	if p == nil {
		return ""
	}
	return string(*p)
}

func optDate(t *time.Time) *openapi_types.Date {
	if t == nil {
		return nil
	}
	return &openapi_types.Date{Time: *t}
}

func fromDate(d *openapi_types.Date) *time.Time {
	if d == nil {
		return nil
	}
	t := d.UTC()
	return &t
}

func (s *Server) toLibrary(p principal, l *library.Library, folders []*library.Folder, st api.LibraryStats) (api.Library, error) {
	out := api.Library{Id: l.ID, Name: l.Name, Kind: api.LibraryKind(l.Kind), ScanHour: l.ScanHour, WatchFiles: l.WatchFiles,
		Stats: st, LastScannedAt: l.LastScannedAt, CreatedAt: l.CreatedAt, ModifiedAt: l.ModifiedAt, CreatedBy: l.CreatedBy, ModifiedBy: l.ModifiedBy}
	var err error
	if out.Folders, err = mapErr(folders, func(f *library.Folder) (api.Folder, error) { return s.toFolder(p, f) }); err != nil {
		return out, err
	}
	return out, s.mask(p, &out.CreatedBy, &out.ModifiedBy)
}

func (s *Server) toFolder(p principal, f *library.Folder) (api.Folder, error) {
	out := api.Folder{Id: f.ID, LibraryId: f.LibraryID, Path: f.Path, CreatedAt: f.CreatedAt, ModifiedAt: f.ModifiedAt, CreatedBy: f.CreatedBy,
		ModifiedBy: f.ModifiedBy}
	return out, s.mask(p, &out.CreatedBy, &out.ModifiedBy)
}

// shownPath is a server path as the caller sees it: whole for an admin, else
// only its base name, since where the media lives is the admin's alone.
func shownPath(path string, admin bool) string {
	if admin || path == "" {
		return path
	}
	return filepath.Base(path)
}

// artPath is an image's path as a client sees it: TMDB's whole, since it
// names TMDB's image, and any other, a file on the server, as shownPath.
func artPath(path, from string, admin bool) string {
	if from == item.TMDB {
		return path
	}
	return shownPath(path, admin)
}

func toItem(it *item.Item, m *item.Metadata, admin bool) api.Item {
	out := api.Item{Id: it.ID, LibraryId: it.LibraryID, ParentId: it.ParentID, Kind: api.ItemKind(it.Kind), Path: optStr(shownPath(it.Path, admin)),
		ParsedTitle: it.ParsedTitle, ParsedYear: it.ParsedYear, SeasonNumber: it.SeasonNumber, EpisodeNumber: it.EpisodeNumber,
		AddedAt: it.AddedAt, CreatedAt: it.CreatedAt, ModifiedAt: it.ModifiedAt}
	if it.Kind == item.Movie || it.Kind == item.Show {
		rating := ""
		if m != nil {
			rating = m.ContentRating
		}
		kids := item.IsKidsContent(it.Kind, rating, it.MarkedFor)
		shown := api.Audience(item.ShownAudience(it.Kind, rating, it.MarkedFor))
		out.KidsContent, out.ShownAudience, out.SortTitle = &kids, &shown, optStr(it.SortTitle)
		if it.MarkedFor != "" {
			out.Audience = optEnum[api.Audience](it.MarkedFor)
			out.KidsContentOverride = &kids //nolint:staticcheck // kept for clients that predate audience
		}
	}
	if m != nil {
		var release *openapi_types.Date
		if t, err := time.Parse(time.DateOnly, m.ReleaseDate); err == nil {
			release = &openapi_types.Date{Time: t}
		}
		out.Metadata = &api.ItemMetadata{Provider: optEnum[api.ItemMetadataProvider](m.Provider), ProviderId: m.ProviderID,
			Status: api.ItemMetadataStatus(m.Status), Title: optStr(m.Title), Overview: optStr(m.Overview), ReleaseDate: release,
			RuntimeMinutes: m.RuntimeMinutes, ContentRating: optStr(m.ContentRating), PosterPath: optStr(artPath(m.PosterPath, m.PosterFrom, admin)),
			BackdropPath: optStr(artPath(m.BackdropPath, m.BackdropFrom, admin)), FetchedAt: m.FetchedAt}
	}
	return out
}

func toMediaFile(f *mediafile.File, tracks []*mediafile.Track, chapters []*mediafile.Chapter, admin bool) api.MediaFile {
	out := api.MediaFile{Id: f.ID, ItemId: f.ItemID, Path: shownPath(f.Path, admin), SizeBytes: f.SizeBytes, FileModifiedAt: f.FileModifiedAt,
		Container: optStr(f.Container), DurationMs: f.DurationMs, Bitrate: f.Bitrate, ProbedAt: f.ProbedAt,
		Tracks: mapAll(tracks, toTrack), Chapters: mapAll(chapters, toChapter), MissingAt: f.MissingAt, ProbeFailedAt: f.ProbeFailedAt,
		CreatedAt: f.CreatedAt, ModifiedAt: f.ModifiedAt}
	if admin {
		out.ProbeError = optStr(f.ProbeError)
	}
	return out
}

func toTrack(t *mediafile.Track) api.Track {
	out := api.Track{Id: t.ID, StreamIndex: t.StreamIndex, Kind: api.TrackKind(t.Kind), Codec: t.Codec, Profile: optStr(t.Profile),
		Level: t.Level, Language: optStr(t.Language), Title: optStr(t.Title), IsDefault: t.IsDefault, Forced: t.IsForced,
		Bitrate: t.Bitrate, Width: t.Width, Height: t.Height, FrameRate: t.FrameRate, BitDepth: t.BitDepth,
		PixelFormat: optStr(t.PixelFormat), ColorPrimaries: optStr(t.ColorPrimaries), ColorTransfer: optStr(t.ColorTransfer),
		HdrFormat: optEnum[api.HdrFormat](t.HDRFormat), Channels: t.Channels, ChannelLayout: optStr(t.ChannelLayout),
		SampleRate: t.SampleRate, SubtitleIsText: t.SubtitleIsText}
	out.IsForced = out.Forced
	return out
}

func toChapter(c *mediafile.Chapter) api.Chapter {
	return api.Chapter{Id: c.ID, Position: c.Position, StartMs: c.StartMs, EndMs: c.EndMs, Title: optStr(c.Title)}
}

func (s *Server) toAccount(p principal, a *account.Account) (api.Account, error) {
	locked := a.PINLockedUntil != nil && a.PINLockedUntil.After(time.Now())
	out := api.Account{Id: a.ID, Kind: api.AccountKind(a.Kind), Email: optStr(a.Email), Name: a.Name, IsAdmin: a.IsAdmin,
		HouseholdId: a.HouseholdID, Birthday: optDate(a.Birthday), HasPin: a.PINHash != "", PinLocked: locked, Pending: a.Pending(),
		FilterMode: api.FilterMode(a.FilterMode), MovieCeiling: optEnum[api.MovieRating](a.MovieCeiling),
		TvCeiling: optEnum[api.TvRating](a.TVCeiling), RevokedAt: a.RevokedAt, CreatedAt: a.CreatedAt, ModifiedAt: a.ModifiedAt,
		CreatedBy: a.CreatedBy, ModifiedBy: a.ModifiedBy}
	color, autoplay := a.ShownColor(), !a.NoAutoplay
	out.Color, out.Autoplay = &color, &autoplay
	forward, back := api.SkipSeconds(a.SkipForwardSeconds), api.SkipSeconds(a.SkipBackSeconds)
	out.SkipForwardSeconds, out.SkipBackSeconds = &forward, &back
	out.AudioLanguage, out.SubtitleLanguage = optStr(a.AudioLanguage), optStr(a.SubtitleLanguage)
	if a.Kind == account.Adult {
		out.HideKidsContent = &a.HideKidsContent
	}
	return out, s.mask(p, &out.CreatedBy, &out.ModifiedBy)
}

func (s *Server) toHousehold(p principal, h *household.Household) (api.Household, error) {
	out := api.Household{Id: h.ID, Name: h.Name, AdultId: h.AdultID, CreatedAt: h.CreatedAt, ModifiedAt: h.ModifiedAt,
		CreatedBy: h.CreatedBy, ModifiedBy: h.ModifiedBy}
	return out, s.mask(p, &out.CreatedBy, &out.ModifiedBy)
}

func toDevice(d *device.Device) api.Device {
	return api.Device{Id: d.ID, Name: d.Name, Platform: api.Platform(d.Platform), AccountId: d.AccountID, HouseholdId: d.HouseholdID,
		ProfileId: d.ProfileID, LastSeenAt: d.LastSeenAt, Model: optStr(d.Model), AppVersion: optStr(d.AppVersion), RevokedAt: d.RevokedAt, CreatedAt: d.CreatedAt,
		ModifiedAt: d.ModifiedAt}
}

func toJoinCode(j *joincode.JoinCode) api.JoinCode {
	return api.JoinCode{Id: j.ID, Code: j.Code, Link: "/join/" + j.Code, AccountId: j.AccountID, ExpiresAt: j.ExpiresAt,
		UsedAt: j.UsedAt, RevokedAt: j.RevokedAt, CreatedAt: j.CreatedAt, ModifiedAt: j.ModifiedAt, CreatedBy: j.CreatedBy,
		ModifiedBy: j.ModifiedBy}
}

func toPlanEntry(p *session.PlanEntry) api.PlanEntry {
	return api.PlanEntry{Position: p.Position, Verdict: api.Verdict(p.Verdict), VideoAction: api.StreamAction(p.VideoAction),
		AudioAction: api.StreamAction(p.AudioAction), SubtitleAction: api.PlanEntrySubtitleAction(p.SubtitleAction),
		Bad: p.Bad, BadReason: optStr(p.BadReason)}
}

func toSession(s *session.Session, plan []*session.PlanEntry, d *device.Device) api.Session {
	out := api.Session{Id: s.ID, DeviceId: s.DeviceID, AccountId: s.AccountID, ItemId: s.ItemID, MediaFileId: s.MediaFileID,
		PositionMs: s.PositionMs, CurrentEntry: s.CurrentEntry, Plan: mapAll(plan, toPlanEntry), VideoEncoder: api.VideoEncoderNone,
		StartedAt: s.StartedAt, CreatedAt: s.CreatedAt, ModifiedAt: s.ModifiedAt, EndedAt: s.EndedAt, DeviceAccountId: d.AccountID,
		DeviceName: d.Name, Platform: api.Platform(d.Platform), DeviceModel: optStr(d.Model), AppVersion: optStr(d.AppVersion),
		ClientIp: optStr(s.ClientIP), Local: s.Local, Paused: s.Paused,
		PauseChangedAt: s.PausedChangedAt, EndReason: optEnum[api.SessionEndReason](s.EndReason), EndMessage: optStr(s.EndMessage)}
	if s.CurrentEntry < len(plan) && plan[s.CurrentEntry].VideoAction == session.ActionConvert {
		out.VideoEncoder = api.VideoEncoderSoftware
		if plan[s.CurrentEntry].Encoder == session.EncoderHardware {
			out.VideoEncoder = api.VideoEncoderHardware
		}
	}
	out.Encoder = sessionEncoder(out.VideoEncoder)
	return out
}

// sessionEncoder is the deprecated Session.encoder of v, which named the
// hardware encoder after VideoToolbox.
func sessionEncoder(v api.VideoEncoder) api.SessionEncoder { //nolint:staticcheck // kept for clients that predate videoEncoder
	if v == api.VideoEncoderHardware {
		return api.SessionEncoderVideotoolbox
	}
	return api.SessionEncoder(v) //nolint:staticcheck // kept for clients that predate videoEncoder
}

func toWatchState(w *watchstate.State) api.WatchState {
	return api.WatchState{ItemId: w.ItemID, PositionMs: w.PositionMs, EditionId: w.EditionID, Watched: w.Watched, PlayCount: w.PlayCount,
		LastPlayedAt: w.LastPlayedAt, ChangedAt: w.ChangedAt}
}

func toTask(t *task.Task, last *task.Run) api.Task {
	out := api.Task{Id: t.ID, Name: t.Name, Kind: t.Kind, IntervalSeconds: t.IntervalSeconds, Enabled: t.Enabled,
		NextRunAt: t.NextRunAt, RunRequestedAt: t.RunRequestedAt, CreatedAt: t.CreatedAt, ModifiedAt: t.ModifiedAt}
	if last != nil {
		r := toRun(last)
		out.LastRun = &r
	}
	return out
}

func toRun(r *task.Run) api.TaskRun {
	return api.TaskRun{Id: r.ID, TaskId: r.TaskID, Status: api.TaskRunStatus(r.Status), Progress: r.Progress,
		Error: optStr(r.Error), Summary: optStr(r.Summary), StartedAt: r.StartedAt, FinishedAt: r.FinishedAt}
}

// secondsLeft is an estimate in whole seconds, nil with none.
func secondsLeft(left time.Duration, ok bool) *int {
	if !ok {
		return nil
	}
	n := int(left.Round(time.Second) / time.Second)
	return &n
}

func toGenre(g *genre.Genre) api.Genre { return api.Genre{Id: g.ID, Name: g.Name, TmdbId: g.TMDBID} }

func toPerson(p *person.Person) api.Person {
	return api.Person{Id: p.ID, Name: p.Name, TmdbId: p.TMDBID, ProfilePath: optStr(p.ProfilePath), HeadshotUrl: headshot(p.ProfilePath)}
}

// headshot is the URL of TMDB's headshot path, nil for none.
func headshot(path string) *string {
	if path == "" {
		return nil
	}
	return optStr(item.ArtURL + item.HeadshotSize + path)
}

func toCredits(cs []*person.Credit) api.ItemCredits {
	out := api.ItemCredits{Cast: []api.Credit{}, Crew: []api.Credit{}}
	for _, c := range cs {
		v := api.Credit{PersonId: c.PersonID, Name: c.Name, ProfilePath: optStr(c.ProfilePath), HeadshotUrl: headshot(c.ProfilePath), Character: optStr(c.Character),
			Job: optStr(c.Job), Department: optStr(c.Department)}
		if c.Kind == person.Cast {
			out.Cast = append(out.Cast, v)
		} else {
			out.Crew = append(out.Crew, v)
		}
	}
	return out
}
