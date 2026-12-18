package httpapi

import (
	"context"
	"slices"
	"strings"

	"github.com/getkin/kin-openapi/openapi3"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/extension"
)

// eventKinds are the kinds of the spec's EventKind enum: what a webhook, and
// so an extension, may ask for.
func eventKinds(doc *openapi3.T) []string {
	var out []string
	for _, v := range doc.Components.Schemas["EventKind"].Value.Enum {
		out = append(out, v.(string))
	}
	return out
}

func toManifest(m *extension.Manifest) api.ExtensionManifest {
	out := api.ExtensionManifest{Manifest: api.ExtensionManifestManifestN1, Id: m.ID, Name: m.Name, Version: m.Version, Description: optStr(m.Description),
		Register: m.Register, Webhook: m.Webhook, Operations: mapAll(m.Operations, func(o string) string { return o }),
		Events: mapAll(m.Events, func(k string) api.EventKind { return api.EventKind(k) })}
	if m.Admin != nil {
		out.Admin = &struct {
			Entry string             `json:"entry"`
			Nav   []api.ExtensionNav `json:"nav"`
		}{m.Admin.Entry, toNav(m.Admin.Nav)}
	}
	return out
}

func toNav(nav []extension.Nav) []api.ExtensionNav {
	return mapAll(nav, func(n extension.Nav) api.ExtensionNav { return api.ExtensionNav{Title: n.Title, Path: n.Path} })
}

// toExtension adds the operations of the extension's key and the kinds of
// its webhook, which the extension alone changes.
func (s *Server) toExtension(e *extension.Extension) (api.Extension, error) {
	k, err := s.svc.APIKeys.Repo().Get(e.APIKeyID)
	if err != nil {
		return api.Extension{}, err
	}
	w, err := s.svc.Webhooks.Repo().Get(e.WebhookID)
	if err != nil {
		return api.Extension{}, err
	}
	return api.Extension{Id: e.ID, Slug: e.Slug, Name: e.Name, Version: e.Version, BaseUrl: e.BaseURL, ServerUrl: e.ServerURL, Entry: optStr(e.Entry),
		Nav: toNav(e.Nav), ApiKeyId: e.APIKeyID, WebhookId: e.WebhookID, Operations: mapAll(k.Operations, func(o string) string { return o }),
		Events:    mapAll(w.Kinds, func(k string) api.EventKind { return api.EventKind(k) }),
		CreatedAt: e.CreatedAt, ModifiedAt: e.ModifiedAt, CreatedBy: e.CreatedBy, ModifiedBy: e.ModifiedBy}, nil
}

// PreviewExtension reads an extension's manifest for the admin to approve.
func (s *Server) PreviewExtension(ctx context.Context, r api.PreviewExtensionRequestObject) (api.PreviewExtensionResponseObject, error) {
	if err := checkHTTPURL("url", r.Body.Url, false); err != nil {
		return nil, err
	}
	p, err := s.svc.Extensions.Preview(ctx, r.Body.Url)
	if err != nil {
		return nil, err
	}
	known := grantable(s.guard.doc)
	out := api.ExtensionPreview{Manifest: toManifest(p.Manifest), Digest: p.Digest, Operations: []api.Operation{},
		UnknownOperations: mapAll(p.Unknown, func(o string) string { return o })}
	for _, id := range p.Manifest.Operations {
		if op, ok := known[id]; ok && !slices.Contains(p.Unknown, id) {
			out.Operations = append(out.Operations, op)
		}
	}
	return api.PreviewExtension200JSONResponse(out), nil
}

// ListExtensions pages every extension, by slug.
func (s *Server) ListExtensions(_ context.Context, r api.ListExtensionsRequestObject) (api.ListExtensionsResponseObject, error) {
	all, err := s.svc.Extensions.List()
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	items, err := mapErr(rows, s.toExtension)
	return api.ListExtensions200JSONResponse{Items: items, NextOffset: next}, err
}

// CreateExtension registers an extension whose manifest the admin approved.
func (s *Server) CreateExtension(ctx context.Context, r api.CreateExtensionRequestObject) (api.CreateExtensionResponseObject, error) {
	in := r.Body
	if err := checkHTTPURL("url", in.Url, false); err != nil {
		return nil, err
	}
	if err := checkHTTPURL("serverUrl", in.ServerUrl, false); err != nil {
		return nil, err
	}
	e, err := s.svc.Extensions.Create(ctx, caller(ctx).account.ID, in.Url, strings.TrimRight(in.ServerUrl, "/"), in.PairingCode, in.Digest)
	if err != nil {
		return nil, err
	}
	audit(ctx, "Registered extension ", e.Name)
	v, err := s.toExtension(e)
	return api.CreateExtension201JSONResponse(v), err
}

// GetExtension returns one extension.
func (s *Server) GetExtension(_ context.Context, r api.GetExtensionRequestObject) (api.GetExtensionResponseObject, error) {
	e, err := s.svc.Extensions.Get(r.ExtensionId)
	if err != nil {
		return nil, err
	}
	v, err := s.toExtension(e)
	return api.GetExtension200JSONResponse(v), err
}

// UpdateExtension applies the extension's manifest as it is now.
func (s *Server) UpdateExtension(ctx context.Context, r api.UpdateExtensionRequestObject) (api.UpdateExtensionResponseObject, error) {
	e, err := s.svc.Extensions.Update(ctx, r.ExtensionId, caller(ctx).account.ID, r.Body.Digest)
	if err != nil {
		return nil, err
	}
	audit(ctx, "Updated extension ", e.Name)
	v, err := s.toExtension(e)
	return api.UpdateExtension200JSONResponse(v), err
}

// DeleteExtension removes an extension, its key and its webhook.
func (s *Server) DeleteExtension(ctx context.Context, r api.DeleteExtensionRequestObject) (api.DeleteExtensionResponseObject, error) {
	e, err := s.svc.Extensions.Get(r.ExtensionId)
	if err != nil {
		return nil, err
	}
	if err := s.svc.Extensions.Delete(e.ID); err != nil {
		return nil, err
	}
	audit(ctx, "Removed extension ", e.Name)
	return api.DeleteExtension204Response{}, nil
}
