package service

import (
	"context"
	"net/http"
	"time"

	"github.com/rabbitears-media/server/server/internal/extension"
	"github.com/rabbitears-media/server/server/internal/live"
	"github.com/rabbitears-media/server/server/internal/uid"
	"github.com/rabbitears-media/server/server/internal/webhook"
)

// WebhookPrefix starts every webhook's secret.
const WebhookPrefix = "whsec_"

// webhookTimeout bounds each delivery attempt.
const webhookTimeout = 10 * time.Second

// DirectTransport carries everything sent to webhooks and extensions. It
// never goes through an environment's proxy, which would see their secrets;
// the clients over it follow no redirect.
var DirectTransport = func() *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = nil
	return t
}()

// WebhookService manages webhooks and delivers events to them. Every change
// reaches the dispatcher at once.
type WebhookService struct {
	repo *webhook.Repo
	disp *webhook.Dispatcher
	ext  *extension.Repo
}

// NewWebhookService returns a service whose dispatcher follows events.
func NewWebhookService(repo *webhook.Repo, events *live.Hub, ext *extension.Repo) *WebhookService {
	return &WebhookService{repo, webhook.NewDispatcher(repo, events, &http.Client{Transport: DirectTransport, Timeout: webhookTimeout}), ext}
}

// Repo returns the webhook repository.
func (s *WebhookService) Repo() *webhook.Repo { return s.repo }

// Reload applies the stored webhooks to the dispatcher at once.
func (s *WebhookService) Reload() { s.disp.Reload() }

// Run delivers events until ctx ends.
func (s *WebhookService) Run(ctx context.Context) { s.disp.Run(ctx) }

func webhookSecret() (string, error) {
	t, err := randomToken()
	return WebhookPrefix + t, err
}

// Create stores w, made by admin, with a new secret, which it returns: it is
// shown only now.
func (s *WebhookService) Create(w *webhook.Webhook, admin uid.ID) (string, error) {
	secret, err := webhookSecret()
	if err != nil {
		return "", err
	}
	w.Secret, w.CreatedBy = secret, &admin
	if err := s.repo.Create(w); err != nil {
		return "", err
	}
	s.disp.Reload()
	return secret, nil
}

// Update replaces w's name, URL, enabled flag and kinds; an extension's
// webhook is ErrManaged.
func (s *WebhookService) Update(w *webhook.Webhook, by *uid.ID) error {
	if err := refuseManaged(s.ext.ByWebhook, w.ID); err != nil {
		return err
	}
	w.ModifiedBy = by
	if err := s.repo.Update(w); err != nil {
		return err
	}
	s.disp.Reload()
	return nil
}

// Rotate gives a webhook a new secret and returns it; the old one stops
// signing at once. An extension's webhook is ErrManaged.
func (s *WebhookService) Rotate(id uid.ID, by *uid.ID) (string, error) {
	if err := refuseManaged(s.ext.ByWebhook, id); err != nil {
		return "", err
	}
	secret, err := webhookSecret()
	if err != nil {
		return "", err
	}
	if err := s.repo.SetSecret(id, secret, by); err != nil {
		return "", err
	}
	s.disp.Reload()
	return secret, nil
}

// Delete removes a webhook; an extension's is ErrManaged.
func (s *WebhookService) Delete(id uid.ID) error {
	if err := refuseManaged(s.ext.ByWebhook, id); err != nil {
		return err
	}
	if err := s.repo.Delete(id); err != nil {
		return err
	}
	s.disp.Reload()
	return nil
}

// Test sends w one test delivery and reports the receiver's status, 0 when
// nothing answered, and why it was not delivered.
func (s *WebhookService) Test(ctx context.Context, w *webhook.Webhook) (int, error) {
	return s.disp.Test(ctx, w)
}
