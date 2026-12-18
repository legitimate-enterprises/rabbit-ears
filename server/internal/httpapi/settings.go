package httpapi

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/scan"
	"github.com/rabbitears-media/server/server/internal/serverinfo"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/transcode"
	"github.com/rabbitears-media/server/server/internal/uid"
)

func (s *Server) settings() (api.Settings, error) {
	info, err := s.svc.Server.Get()
	if err != nil {
		return api.Settings{}, err
	}
	f, err := s.svc.Sampler.Sample(s.svc.DataDir)
	if err != nil {
		return api.Settings{}, err
	}
	out := api.Settings{ServerName: info.Name, TasksPaused: info.TasksPaused, Gravatar: &info.Gravatar, DataDir: s.svc.DataDir, Port: s.svc.Port, DatabasePath: s.svc.DatabasePath, PublicUrl: optStr(s.svc.PublicURL),
		MaxTranscodes: info.MaxTranscodes, TranscodeCacheCapBytes: info.TranscodeCacheCapBytes, ReadAheadSeconds: info.ReadAheadSeconds,
		RequestsEnabled: info.RequestsEnabled, RequestsAutoApprove: info.RequestsAutoApprove,
		Storage: api.StorageFacts{TranscodeCacheBytes: s.svc.Playback.Engine.Usage(), TranscodeCacheCapBytes: info.TranscodeCacheCapBytes,
			DiskFreeBytes: int64(f.DiskFree), DiskTotalBytes: int64(f.DiskTotal)}, //nolint:gosec // disk sizes fit int64
		Hardware: api.HardwareFacts{CpuModel: f.CPUModel, Cores: f.Cores, MemoryBytes: int64(f.MemoryTotal), VideoToolbox: f.VideoToolbox}, //nolint:gosec // memory fits int64
		Metadata: api.MetadataSources{HasTmdbKey: s.svc.TMDB.Configured(), OwnTmdbKey: info.TMDBKey != "", Source: optEnum[api.MetadataSource](info.Metadata.Source),
			Mode: optEnum[api.MetadataMode](info.Metadata.Mode)}, Email: toEmailSettings(info.Email)}
	out.Metadata.TmdbConfigured = out.Metadata.HasTmdbKey
	return out, nil
}

// toEmailSettings serves e but its password, telling only whether one is
// saved.
func toEmailSettings(e serverinfo.Email) api.EmailSettings {
	out := api.EmailSettings{Enabled: e.Enabled, Host: optStr(e.Host), Port: e.Port, Encryption: api.EmailEncryption(e.Encryption),
		Username: optStr(e.Username), HasPassword: e.Password != "", From: optEnum[openapi_types.Email](e.From)}
	out.PasswordSet = out.HasPassword
	return out
}

// emailFrom applies an email edit to the saved settings; a member left out
// keeps its setting.
func emailFrom(in *api.EmailSettingsInput, e serverinfo.Email) serverinfo.Email {
	if in == nil {
		return e
	}
	e.Enabled, e.Host, e.Port = or(in.Enabled, e.Enabled), strings.TrimSpace(or(in.Host, e.Host)), or(in.Port, e.Port)
	e.Encryption = string(or(in.Encryption, api.EmailEncryption(e.Encryption)))
	e.Username, e.Password, e.From = or(in.Username, e.Username), or(in.Password, e.Password), strings.TrimSpace(or(in.From, e.From))
	return e
}

// GetSettings returns the editable settings with the facts the Settings
// cards show.
func (s *Server) GetSettings(context.Context, api.GetSettingsRequestObject) (api.GetSettingsResponseObject, error) {
	v, err := s.settings()
	return api.GetSettings200JSONResponse(v), err
}

// ReplaceSettings saves the editable settings. The TMDB key goes first, so
// a rejected one changes nothing.
func (s *Server) ReplaceSettings(ctx context.Context, r api.ReplaceSettingsRequestObject) (api.ReplaceSettingsResponseObject, error) {
	info, err := s.svc.Server.Get()
	if err != nil {
		return nil, err
	}
	paused := or(r.Body.TasksPaused, info.TasksPaused)
	sources := serverinfo.Sources{Source: string(or(r.Body.MetadataSource, api.MetadataSource(info.Metadata.Source))),
		Mode: string(or(r.Body.MetadataMode, api.MetadataMode(info.Metadata.Mode)))}
	if !sources.Valid() {
		return nil, invalid("metadataSource", "metadata comes from local or remote, only or preferred")
	}
	ownKey := info.TMDBKey != ""
	if key := r.Body.TmdbKey; key != nil {
		ownKey = *key != ""
	}
	requests := or(r.Body.RequestsEnabled, info.RequestsEnabled)
	if requests && !ownKey {
		if r.Body.RequestsEnabled != nil {
			return nil, invalid("requestsEnabled", "needs a TMDB key saved in Settings")
		}
		requests = false // removing the key turns requests off
	}
	email := emailFrom(r.Body.Email, info.Email)
	if field, msg := email.Invalid(); field != "" {
		return nil, invalid(field, msg)
	}
	if key := r.Body.TmdbKey; key != nil {
		err := s.svc.TMDB.Save(ctx, *key)
		if errors.Is(err, service.ErrKeyRejected) {
			return nil, invalid("tmdbKey", err.Error())
		}
		if err != nil {
			return nil, err
		}
		if *key == "" {
			audit(ctx, "Removed the TMDB key")
		} else {
			audit(ctx, "Saved a TMDB key")
		}
	}
	gravatar := or(r.Body.Gravatar, info.Gravatar)
	if err := s.svc.Server.Update(&serverinfo.Info{Name: r.Body.ServerName, TasksPaused: paused, Gravatar: gravatar}, actor(ctx)); err != nil {
		return nil, err
	}
	switch {
	case paused && !info.TasksPaused:
		audit(ctx, "Paused tasks")
	case !paused && info.TasksPaused:
		audit(ctx, "Resumed tasks")
	}
	if gravatar != info.Gravatar {
		audit(ctx, fmt.Sprintf("Turned Gravatar pictures %s", map[bool]string{true: "on", false: "off"}[gravatar]))
	}
	if sources != info.Metadata {
		if err := s.svc.Server.SetSources(sources); err != nil {
			return nil, err
		}
		audit(ctx, fmt.Sprintf("Set metadata to %s %s", sources.Source, sources.Mode))
	}
	if ahead := or(r.Body.ReadAheadSeconds, info.ReadAheadSeconds); ahead != info.ReadAheadSeconds {
		if err := s.svc.Server.SetReadAhead(ahead); err != nil {
			return nil, err
		}
		audit(ctx, fmt.Sprintf("Set the read-ahead to %d seconds", ahead))
	}
	maxVideo, cacheCap := or(r.Body.MaxTranscodes, info.MaxTranscodes), or(r.Body.TranscodeCacheCapBytes, info.TranscodeCacheCapBytes)
	if maxVideo != info.MaxTranscodes || cacheCap != info.TranscodeCacheCapBytes {
		if err := s.svc.Server.SetTranscodeLimits(maxVideo, cacheCap); err != nil {
			return nil, err
		}
		s.svc.Playback.Engine.SetLimits(transcode.Limits{CacheCap: cacheCap, MaxVideo: maxVideo})
		audit(ctx, fmt.Sprintf("Set the transcode limit to %d and the cache cap to %d bytes", maxVideo, cacheCap))
	}
	if requests != info.RequestsEnabled {
		if err := s.svc.Server.SetRequests(requests); err != nil {
			return nil, err
		}
		audit(ctx, fmt.Sprintf("Turned requests %s", map[bool]string{true: "on", false: "off"}[requests]))
	}
	if auto := or(r.Body.RequestsAutoApprove, info.RequestsAutoApprove); auto != info.RequestsAutoApprove {
		if err := s.svc.Server.SetRequestsAutoApprove(auto); err != nil {
			return nil, err
		}
		audit(ctx, fmt.Sprintf("Turned automatic request approval %s", map[bool]string{true: "on", false: "off"}[auto]))
	}
	if email != info.Email {
		if err := s.svc.Server.SetEmail(email); err != nil {
			return nil, err
		}
		switch {
		case email.Enabled && !info.Email.Enabled:
			audit(ctx, "Turned email on")
		case !email.Enabled && info.Email.Enabled:
			audit(ctx, "Turned email off")
		default:
			audit(ctx, "Saved the email settings")
		}
	}
	v, err := s.settings()
	return api.ReplaceSettings200JSONResponse(v), err
}

// SendTestEmail sends the test message to the calling admin's email.
func (s *Server) SendTestEmail(ctx context.Context, _ api.SendTestEmailRequestObject) (api.SendTestEmailResponseObject, error) {
	if err := s.svc.Mail.Test(caller(ctx).account.Email); err != nil {
		return nil, err
	}
	audit(ctx, "Sent a test email")
	return api.SendTestEmail204Response{}, nil
}

// GetStats samples the Dashboard gauges.
func (s *Server) GetStats(context.Context, api.GetStatsRequestObject) (api.GetStatsResponseObject, error) {
	f, err := s.svc.Sampler.Sample(s.svc.DataDir)
	if err != nil {
		return nil, err
	}
	eng := s.svc.Playback.Engine
	//nolint:gosec // byte counts fit int64
	return api.GetStats200JSONResponse{CpuPercent: f.CPUPercent, MemoryUsedBytes: int64(f.MemoryUsed), MemoryTotalBytes: int64(f.MemoryTotal),
		StorageUsedBytes: int64(f.DiskTotal - f.DiskFree), StorageTotalBytes: int64(f.DiskTotal),
		ActiveTranscodes: len(eng.Transcoding()), MaxTranscodes: eng.Limits().MaxVideo}, nil
}

// ClearTranscodeCache deletes cached segments of every session not playing.
func (s *Server) ClearTranscodeCache(ctx context.Context, _ api.ClearTranscodeCacheRequestObject) (api.ClearTranscodeCacheResponseObject, error) {
	active, err := s.svc.Sessions.Repo().Active()
	if err != nil {
		return nil, err
	}
	keep := map[uid.ID]bool{}
	for _, v := range active {
		keep[v.ID] = true
	}
	if err := s.svc.Playback.Engine.Clear(keep); err != nil {
		return nil, err
	}
	audit(ctx, "Cleared the transcode cache")
	return api.ClearTranscodeCache204Response{}, nil
}

// RefreshAllMetadata makes every item due and queues the metadata task.
func (s *Server) RefreshAllMetadata(ctx context.Context, _ api.RefreshAllMetadataRequestObject) (api.RefreshAllMetadataResponseObject, error) {
	now := time.Now().UTC()
	if _, err := s.svc.Items.Repo().MarkAllDue(now); err != nil {
		return nil, err
	}
	if err := s.runMetadata(now); err != nil {
		return nil, err
	}
	audit(ctx, "Refreshed all metadata")
	return api.RefreshAllMetadata202Response{}, nil
}

// runMetadata asks the metadata task to run now.
func (s *Server) runMetadata(now time.Time) error {
	tasks, err := s.svc.Tasks.Repo().List()
	if err != nil {
		return err
	}
	for _, t := range tasks {
		if t.Kind == scan.MetadataKind {
			if err := s.svc.Tasks.Repo().RequestRun(t.ID, now); err != nil {
				return err
			}
		}
	}
	return nil
}

// RequestTaskRun is Run now.
func (s *Server) RequestTaskRun(_ context.Context, r api.RequestTaskRunRequestObject) (api.RequestTaskRunResponseObject, error) {
	if err := s.svc.Tasks.Repo().RequestRun(r.TaskId, time.Now().UTC()); err != nil {
		return nil, err
	}
	t, err := s.svc.Tasks.Repo().Get(r.TaskId)
	if err != nil {
		return nil, err
	}
	v, err := s.task(t)
	return api.RequestTaskRun202JSONResponse(v), err
}

// GetTaskRun returns one run of the task.
func (s *Server) GetTaskRun(_ context.Context, r api.GetTaskRunRequestObject) (api.GetTaskRunResponseObject, error) {
	run, err := s.svc.Tasks.Repo().Run(r.RunId)
	if err == nil && run.TaskID != r.TaskId {
		err = db.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return api.GetTaskRun200JSONResponse(toRun(run)), nil
}
