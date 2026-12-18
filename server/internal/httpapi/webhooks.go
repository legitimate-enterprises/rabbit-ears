package httpapi

import (
	"context"
	"errors"
	"net/url"
	"strings"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/extension"
	"github.com/rabbitears-media/server/server/internal/uid"
	"github.com/rabbitears-media/server/server/internal/webhook"
)

func (s *Server) toWebhook(w *webhook.Webhook) (api.Webhook, error) {
	managed, err := s.managedBy(s.svc.Extensions.ManagingWebhook, w.ID)
	return api.Webhook{Id: w.ID, Name: w.Name, Url: w.URL, Enabled: w.Enabled,
		Kinds: mapAll(w.Kinds, func(k string) api.EventKind { return api.EventKind(k) }), LastAttemptAt: w.LastAttemptAt,
		LastStatus: w.LastStatus, LastError: w.LastError, CreatedAt: w.CreatedAt, ModifiedAt: w.ModifiedAt, CreatedBy: w.CreatedBy,
		ModifiedBy: w.ModifiedBy, ManagedBy: managed}, err
}

// managedBy is the id of the extension owner finds for id, if any.
func (s *Server) managedBy(owner func(uid.ID) (*extension.Extension, error), id uid.ID) (*uid.ID, error) {
	e, err := owner(id)
	switch {
	case errors.Is(err, db.ErrNotFound):
		return nil, nil
	case err != nil:
		return nil, err
	}
	return &e.ID, nil
}

// checkHTTPURL refuses a URL that is not http or https with a host, one
// with a user or a fragment, which would travel with every request or never
// arrive, and, unless queries are allowed, one with a query, which paths
// appended to it would misplace.
func checkHTTPURL(field, raw string, queries bool) error {
	if u, err := url.Parse(raw); err != nil || u.Host == "" || u.Scheme != "http" && u.Scheme != "https" {
		return invalid(field, "must be an http or https URL")
	} else if u.User != nil || strings.Contains(raw, "#") {
		return invalid(field, "must have no user or fragment")
	} else if !queries && strings.Contains(raw, "?") {
		return invalid(field, "must have no query")
	}
	return nil
}

// webhookFrom applies an input to w, refusing a URL that is not http or
// https with a host.
func webhookFrom(in *api.WebhookInput, w *webhook.Webhook) error {
	if err := checkHTTPURL("url", in.Url, true); err != nil {
		return err
	}
	w.Name, w.URL, w.Enabled = in.Name, in.Url, or(in.Enabled, true)
	w.Kinds = mapAll(in.Kinds, func(k api.EventKind) string { return string(k) })
	return nil
}

// ListWebhooks pages every webhook, newest first.
func (s *Server) ListWebhooks(_ context.Context, r api.ListWebhooksRequestObject) (api.ListWebhooksResponseObject, error) {
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, _, err := s.svc.Webhooks.Repo().List(limit+1, offset)
	if err != nil {
		return nil, err
	}
	rows, next := window(rows, limit, offset)
	items, err := mapErr(rows, s.toWebhook)
	return api.ListWebhooks200JSONResponse{Items: items, NextOffset: next}, err
}

// CreateWebhook makes a webhook, answering its secret once.
func (s *Server) CreateWebhook(ctx context.Context, r api.CreateWebhookRequestObject) (api.CreateWebhookResponseObject, error) {
	w := &webhook.Webhook{ID: or(r.Body.Id, uid.ID{})}
	if err := webhookFrom(r.Body, w); err != nil {
		return nil, err
	}
	secret, err := s.svc.Webhooks.Create(w, caller(ctx).account.ID)
	if err != nil {
		return nil, err
	}
	audit(ctx, "Created webhook ", w.Name)
	v, err := s.toWebhook(w)
	return api.CreateWebhook201JSONResponse{Webhook: v, Secret: secret}, err
}

// GetWebhook returns one webhook, without its secret.
func (s *Server) GetWebhook(_ context.Context, r api.GetWebhookRequestObject) (api.GetWebhookResponseObject, error) {
	w, err := s.svc.Webhooks.Repo().Get(r.WebhookId)
	if err != nil {
		return nil, err
	}
	v, err := s.toWebhook(w)
	return api.GetWebhook200JSONResponse(v), err
}

// UpdateWebhook replaces a webhook's name, URL, enabled flag and kinds.
func (s *Server) UpdateWebhook(ctx context.Context, r api.UpdateWebhookRequestObject) (api.UpdateWebhookResponseObject, error) {
	if err := sameID(r.Body.Id, r.WebhookId); err != nil {
		return nil, err
	}
	w, err := s.svc.Webhooks.Repo().Get(r.WebhookId)
	if err != nil {
		return nil, err
	}
	if err := webhookFrom(r.Body, w); err != nil {
		return nil, err
	}
	if err := s.svc.Webhooks.Update(w, actor(ctx)); err != nil {
		return nil, err
	}
	audit(ctx, "Changed webhook ", w.Name)
	v, err := s.toWebhook(w)
	return api.UpdateWebhook200JSONResponse(v), err
}

// DeleteWebhook removes a webhook.
func (s *Server) DeleteWebhook(ctx context.Context, r api.DeleteWebhookRequestObject) (api.DeleteWebhookResponseObject, error) {
	w, err := s.svc.Webhooks.Repo().Get(r.WebhookId)
	if err != nil {
		return nil, err
	}
	if err := s.svc.Webhooks.Delete(w.ID); err != nil {
		return nil, err
	}
	audit(ctx, "Deleted webhook ", w.Name)
	return api.DeleteWebhook204Response{}, nil
}

// RotateWebhookSecret gives a webhook a new secret, answered once.
func (s *Server) RotateWebhookSecret(ctx context.Context, r api.RotateWebhookSecretRequestObject) (api.RotateWebhookSecretResponseObject, error) {
	secret, err := s.svc.Webhooks.Rotate(r.WebhookId, actor(ctx))
	if err != nil {
		return nil, err
	}
	w, err := s.svc.Webhooks.Repo().Get(r.WebhookId)
	if err != nil {
		return nil, err
	}
	audit(ctx, "Rotated webhook secret of ", w.Name)
	v, err := s.toWebhook(w)
	return api.RotateWebhookSecret200JSONResponse{Webhook: v, Secret: secret}, err
}

// TestWebhook sends a webhook one test delivery and answers what the
// receiver said.
func (s *Server) TestWebhook(ctx context.Context, r api.TestWebhookRequestObject) (api.TestWebhookResponseObject, error) {
	w, err := s.svc.Webhooks.Repo().Get(r.WebhookId)
	if err != nil {
		return nil, err
	}
	status, sendErr := s.svc.Webhooks.Test(ctx, w)
	out := api.TestWebhook200JSONResponse{Status: status}
	if sendErr != nil {
		out.Error = optStr(sendErr.Error())
	}
	return out, nil
}
