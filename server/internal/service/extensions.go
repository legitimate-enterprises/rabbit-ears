package service

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/apikey"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/extension"
	"github.com/rabbitears-media/server/server/internal/logstore"
	"github.com/rabbitears-media/server/server/internal/uid"
	"github.com/rabbitears-media/server/server/internal/webhook"
)

// ProxyPrefix starts every extension's proxy secret.
const ProxyPrefix = "rexp_"

// extensionTimeout bounds each manifest read and registration call.
const extensionTimeout = 10 * time.Second

var (
	// ErrManaged refuses a change to an API key or webhook through its own
	// operations when an extension owns it.
	ErrManaged = errors.New("managed by an extension; change it there")
	// ErrManifestChanged refuses an approval of a manifest that is no longer
	// the one that was previewed.
	ErrManifestChanged = errors.New("the manifest changed since it was previewed")
	// ErrExtensionRefused is an extension answering its registration with
	// anything but 2xx.
	ErrExtensionRefused = errors.New("the extension refused the registration")
	// ErrExtensionUnreachable is an extension that did not answer, or whose
	// manifest could not be read.
	ErrExtensionUnreachable = errors.New("the extension did not answer")
	// ErrExtensionIDChanged refuses an update whose manifest names another
	// extension.
	ErrExtensionIDChanged = errors.New("the manifest's id differs from the extension's")
)

// Preview is what an admin approves: the manifest, its digest, and the
// operations it asks for that the server cannot grant.
type Preview struct {
	Manifest *extension.Manifest
	Digest   string
	Unknown  []string
}

// ExtensionService registers extensions and keeps the API key and webhook it
// makes for each in step with the extension's manifest.
type ExtensionService struct {
	d      *sql.DB
	repo   *extension.Repo
	hooks  *WebhookService
	client *http.Client
	// Grantable reports whether a scoped key may be granted an operation;
	// with none set, nothing is grantable.
	Grantable func(operationID string) bool
	// Kinds are the event kinds a manifest may ask for; with none set, none
	// may be asked for.
	Kinds []string
}

// NewExtensionService returns a service over d; its webhooks reach hooks'
// dispatcher.
func NewExtensionService(d *sql.DB, hooks *WebhookService) *ExtensionService {
	return &ExtensionService{d: d, repo: extension.New(d), hooks: hooks, client: &http.Client{
		Transport:     DirectTransport,
		Timeout:       extensionTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// refuseManaged is ErrManaged when owner finds an extension that owns id.
func refuseManaged(owner func(uid.ID) (*extension.Extension, error), id uid.ID) error {
	_, err := owner(id)
	switch {
	case errors.Is(err, db.ErrNotFound):
		return nil
	case err != nil:
		return err
	}
	return ErrManaged
}

// ManagingKey returns the extension that owns the API key id, or
// db.ErrNotFound.
func (s *ExtensionService) ManagingKey(id uid.ID) (*extension.Extension, error) {
	return s.repo.ByAPIKey(id)
}

// ManagingWebhook returns the extension that owns the webhook id, or
// db.ErrNotFound.
func (s *ExtensionService) ManagingWebhook(id uid.ID) (*extension.Extension, error) {
	return s.repo.ByWebhook(id)
}

// Get returns one extension or db.ErrNotFound.
func (s *ExtensionService) Get(id uid.ID) (*extension.Extension, error) { return s.repo.Get(id) }

// BySlug returns the extension with a slug or db.ErrNotFound.
func (s *ExtensionService) BySlug(slug string) (*extension.Extension, error) {
	return s.repo.BySlug(slug)
}

// List returns every extension, by slug.
func (s *ExtensionService) List() ([]*extension.Extension, error) { return s.repo.List() }

// numericSegment matches an array index in a dotted path, as in admin.nav.0.title.
var numericSegment = regexp.MustCompile(`\.(\d+)`)

// read fetches and validates the manifest at baseURL. It answers
// *extension.Invalid for a manifest that breaks a rule and
// ErrExtensionUnreachable when none could be read.
func (s *ExtensionService) read(ctx context.Context, baseURL string) (*Preview, error) {
	m, digest, err := extension.Fetch(ctx, s.client, baseURL)
	var syntax *json.SyntaxError
	var typed *json.UnmarshalTypeError
	switch {
	case errors.As(err, &typed) && typed.Field != "":
		return nil, &extension.Invalid{Field: numericSegment.ReplaceAllString(typed.Field, "[$1]")}
	case errors.As(err, &typed), errors.As(err, &syntax):
		return nil, &extension.Invalid{Field: "body"}
	case err != nil:
		return nil, fmt.Errorf("%w: %w", ErrExtensionUnreachable, err)
	}
	if err := m.Validate(s.Kinds); err != nil {
		return nil, err
	}
	p := &Preview{Manifest: m, Digest: digest}
	for _, op := range m.Operations {
		if s.Grantable == nil || !s.Grantable(op) {
			p.Unknown = append(p.Unknown, op)
		}
	}
	return p, nil
}

// Preview reads the manifest at baseURL for an admin to approve.
func (s *ExtensionService) Preview(ctx context.Context, baseURL string) (*Preview, error) {
	return s.read(ctx, strings.TrimRight(baseURL, "/"))
}

// approve reads the manifest again and refuses it unless it is the one with
// digest and asks for nothing the server cannot grant.
func (s *ExtensionService) approve(ctx context.Context, baseURL, digest string) (*extension.Manifest, error) {
	p, err := s.read(ctx, baseURL)
	if err != nil {
		return nil, err
	}
	if p.Digest != digest {
		return nil, ErrManifestChanged
	}
	if len(p.Unknown) > 0 {
		return nil, &extension.Invalid{Field: fmt.Sprintf("operations[%d]", slices.Index(p.Manifest.Operations, p.Unknown[0]))}
	}
	return p.Manifest, nil
}

func adminPage(m *extension.Manifest) (entry string, nav []extension.Nav) {
	if m.Admin == nil {
		return "", nil
	}
	return m.Admin.Entry, m.Admin.Nav
}

// Create registers the extension at baseURL, whose manifest must still have
// digest. It makes the extension's scoped key, webhook and proxy secret, then
// sends them with the pairing code to the extension, which tells serverURL
// where to reach this server; if the extension does not accept them, it
// leaves nothing behind. A slug already registered is db.ErrConflict.
func (s *ExtensionService) Create(ctx context.Context, admin uid.ID, baseURL, serverURL, pairingCode, digest string) (*extension.Extension, error) {
	baseURL = strings.TrimRight(baseURL, "/")
	m, err := s.approve(ctx, baseURL, digest)
	if err != nil {
		return nil, err
	}
	keySecret, err := keySecret()
	if err != nil {
		return nil, err
	}
	hookSecret, err := webhookSecret()
	if err != nil {
		return nil, err
	}
	proxy, err := randomToken()
	if err != nil {
		return nil, err
	}
	entry, nav := adminPage(m)
	k := &apikey.Key{Name: m.Name, Access: apikey.Scoped, TokenHash: HashToken(keySecret), AccountID: admin,
		Operations: slices.Sorted(slices.Values(m.Operations))}
	// The webhook starts disabled so that nothing is delivered before the
	// extension holds its secret.
	w := &webhook.Webhook{Name: m.Name, URL: baseURL + m.Webhook, Secret: hookSecret, Kinds: m.Events, CreatedBy: &admin}
	e := &extension.Extension{Slug: m.ID, Name: m.Name, Version: m.Version, BaseURL: baseURL, ServerURL: serverURL, ProxySecret: ProxyPrefix + proxy,
		Entry: entry, Nav: nav, CreatedBy: &admin}
	// The rows are committed before the call, which can take its whole
	// timeout, so the database is not held for it.
	err = db.InTx(s.d, func(tx db.DBTX) error {
		if err := apikey.New(tx).Create(k, &admin); err != nil {
			return err
		}
		if err := webhook.New(tx).Create(w); err != nil {
			return err
		}
		e.APIKeyID, e.WebhookID = k.ID, w.ID
		return extension.New(tx).Create(e)
	})
	if err != nil {
		return nil, err
	}
	err = s.register(ctx, baseURL+m.Register, map[string]string{"pairingCode": pairingCode, "extensionId": m.ID, "serverUrl": serverURL,
		"apiKey": keySecret, "webhookSecret": hookSecret, "proxySecret": e.ProxySecret})
	if err == nil {
		err = s.hooks.Repo().Enable(w.ID, &admin)
	}
	if err != nil {
		if rmErr := s.remove(e); rmErr != nil {
			logstore.Log("extension").Error("Could not undo a refused registration", "extension", e.Slug, "err", rmErr)
		}
		return nil, err
	}
	s.hooks.Reload()
	return s.repo.Get(e.ID)
}

// register POSTs body to url: 2xx is acceptance.
func (s *ExtensionService) register(ctx context.Context, url string, body map[string]string) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrExtensionUnreachable, err)
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return fmt.Errorf("%w: status %d", ErrExtensionRefused, resp.StatusCode)
	}
	return nil
}

// remove deletes an extension with its key and webhook, and stops the
// webhook's deliveries once that commits.
func (s *ExtensionService) remove(e *extension.Extension) error {
	err := db.InTx(s.d, func(tx db.DBTX) error {
		if err := extension.New(tx).Delete(e.ID); err != nil {
			return err
		}
		if err := apikey.New(tx).Delete(e.APIKeyID); err != nil {
			return err
		}
		return webhook.New(tx).Delete(e.WebhookID)
	})
	if err == nil {
		s.hooks.Reload()
	}
	return err
}

// Update reads the manifest at the extension's base URL, which must still
// have digest, and replaces its key's operations, its webhook's kinds and
// URL, its sidebar entries, entry, name and version. No credential changes.
func (s *ExtensionService) Update(ctx context.Context, id, by uid.ID, digest string) (*extension.Extension, error) {
	e, err := s.repo.Get(id)
	if err != nil {
		return nil, err
	}
	m, err := s.approve(ctx, e.BaseURL, digest)
	if err != nil {
		return nil, err
	}
	if m.ID != e.Slug {
		return nil, ErrExtensionIDChanged
	}
	e.Name, e.Version, e.ModifiedBy = m.Name, m.Version, &by
	e.Entry, e.Nav = adminPage(m)
	err = db.InTx(s.d, func(tx db.DBTX) error {
		w, err := webhook.New(tx).Get(e.WebhookID)
		if err != nil {
			return err
		}
		w.Name, w.URL, w.Kinds, w.ModifiedBy = m.Name, e.BaseURL+m.Webhook, m.Events, &by
		keys := apikey.New(tx)
		if err := keys.Rename(e.APIKeyID, m.Name, &by); err != nil {
			return err
		}
		if err := keys.SetOperations(e.APIKeyID, slices.Sorted(slices.Values(m.Operations)), &by); err != nil {
			return err
		}
		if err := webhook.New(tx).Update(w); err != nil {
			return err
		}
		return extension.New(tx).Update(e)
	})
	if err != nil {
		return nil, err
	}
	s.hooks.Reload()
	return s.repo.Get(id)
}

// Delete removes an extension, its key and its webhook.
func (s *ExtensionService) Delete(id uid.ID) error {
	e, err := s.repo.Get(id)
	if err != nil {
		return err
	}
	return s.remove(e)
}

// ExtensionsActError refuses deleting accounts that extensions' keys act as,
// or changing one so a key can no longer act as it: the extension would lose
// its key for good, since it drops its credentials on the first 401. Whose
// says whose accounts they are, such as "this account".
type ExtensionsActError struct {
	Names []string
	Whose string
}

func (e *ExtensionsActError) Error() string {
	if len(e.Names) == 1 {
		return "an extension acts as " + e.Whose + "; remove extension " + e.Names[0] + " first"
	}
	return "extensions act as " + e.Whose + "; remove extensions " + strings.Join(e.Names, ", ") + " first"
}

// actingExtensions names the extensions whose keys act as one of gone.
func actingExtensions(d db.DBTX, gone []*account.Account) ([]string, error) {
	ids := make([]uid.ID, len(gone))
	for i, a := range gone {
		ids[i] = a.ID
	}
	es, err := extension.New(d).ActingAs(ids)
	names := make([]string, len(es))
	for i, e := range es {
		names[i] = e.Name
	}
	return names, err
}

// refuseActingExtensions is *ExtensionsActError when an extension's key acts
// as one of gone, to be checked in the transaction that deletes them.
func refuseActingExtensions(d db.DBTX, gone []*account.Account, whose string) error {
	names, err := actingExtensions(d, gone)
	if err == nil && len(names) > 0 {
		return &ExtensionsActError{names, whose}
	}
	return err
}

// keepingKeys is *ExtensionsActError when saving a would stop the keys that
// act as it from working, to be checked in the transaction that saves it.
func keepingKeys(d db.DBTX, a *account.Account) error {
	was, err := account.New(d).Get(a.ID)
	if err != nil || !keyMayActAs(was) || keyMayActAs(a) {
		return err
	}
	return refuseActingExtensions(d, []*account.Account{a}, "this account")
}
