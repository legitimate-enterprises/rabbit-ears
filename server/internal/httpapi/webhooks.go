package httpapi

import (
	"context"
	"net/url"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/uid"
	"github.com/rabbitears-media/server/server/internal/webhook"
)

func toWebhook(w *webhook.Webhook) api.Webhook {
	return api.Webhook{Id: w.ID, Name: w.Name, Url: w.URL, Enabled: w.Enabled,
		Kinds: mapAll(w.Kinds, func(k string) api.EventKind { return api.EventKind(k) }), LastAttemptAt: w.LastAttemptAt,
		LastStatus: w.LastStatus, LastError: w.LastError, CreatedAt: w.CreatedAt, ModifiedAt: w.ModifiedAt, CreatedBy: w.CreatedBy,
		ModifiedBy: w.ModifiedBy}
}

// webhookFrom applies an input to w, refusing a URL that is not http or
// https with a host.
func webhookFrom(in *api.WebhookInput, w *webhook.Webhook) error {
	if u, err := url.Parse(in.Url); err != nil || u.Host == "" || u.Scheme != "http" && u.Scheme != "https" {
		return invalid("url", "must be an http or https URL")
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
	return api.ListWebhooks200JSONResponse{Items: mapAll(rows, toWebhook), NextOffset: next}, nil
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
	return api.CreateWebhook201JSONResponse{Webhook: toWebhook(w), Secret: secret}, nil
}

// GetWebhook returns one webhook, without its secret.
func (s *Server) GetWebhook(_ context.Context, r api.GetWebhookRequestObject) (api.GetWebhookResponseObject, error) {
	w, err := s.svc.Webhooks.Repo().Get(r.WebhookId)
	if err != nil {
		return nil, err
	}
	return api.GetWebhook200JSONResponse(toWebhook(w)), nil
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
	return api.UpdateWebhook200JSONResponse(toWebhook(w)), nil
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
	return api.RotateWebhookSecret200JSONResponse{Webhook: toWebhook(w), Secret: secret}, nil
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
