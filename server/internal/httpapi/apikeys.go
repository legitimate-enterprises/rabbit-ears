package httpapi

import (
	"context"
	"errors"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/apikey"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func (s *Server) toAPIKey(k *apikey.Key) (api.ApiKey, error) {
	a, err := s.svc.Accounts.Repo().Get(k.AccountID)
	if err != nil {
		return api.ApiKey{}, err
	}
	return api.ApiKey{Id: k.ID, Name: k.Name, Access: api.ApiKeyAccess(k.Access), AccountId: k.AccountID, AccountName: a.Name,
		ExpiresAt: k.ExpiresAt, LastUsedAt: k.LastUsedAt, CreatedAt: k.CreatedAt, ModifiedAt: k.ModifiedAt, CreatedBy: k.CreatedBy,
		ModifiedBy: k.ModifiedBy}, nil
}

// ListApiKeys pages every admin's keys, newest first.
func (s *Server) ListApiKeys(_ context.Context, r api.ListApiKeysRequestObject) (api.ListApiKeysResponseObject, error) {
	all, err := s.svc.APIKeys.Repo().List()
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	out := api.ListApiKeys200JSONResponse{Items: make([]api.ApiKey, 0, len(rows)), NextOffset: next}
	for _, k := range rows {
		v, err := s.toAPIKey(k)
		if err != nil {
			return nil, err
		}
		out.Items = append(out.Items, v)
	}
	return out, nil
}

// CreateApiKey makes a key acting as the calling admin.
func (s *Server) CreateApiKey(ctx context.Context, r api.CreateApiKeyRequestObject) (api.CreateApiKeyResponseObject, error) {
	in := r.Body
	if in.ExpiresAt != nil && !in.ExpiresAt.After(time.Now()) {
		return nil, invalid("expiresAt", "must be in the future")
	}
	k := &apikey.Key{ID: or(in.Id, uid.ID{}), Name: in.Name, Access: string(in.Access), ExpiresAt: in.ExpiresAt}
	secret, err := s.svc.APIKeys.Create(k, caller(ctx).account.ID)
	if err != nil {
		return nil, err
	}
	audit(ctx, "Created API key ", logstore.APIKey.Of(k.ID, k.Name))
	v, err := s.toAPIKey(k)
	return api.CreateApiKey201JSONResponse{ApiKey: v, Secret: secret}, err
}

// GetApiKey returns one key, without its secret.
func (s *Server) GetApiKey(_ context.Context, r api.GetApiKeyRequestObject) (api.GetApiKeyResponseObject, error) {
	k, err := s.svc.APIKeys.Repo().Get(r.ApiKeyId)
	if err != nil {
		return nil, err
	}
	v, err := s.toAPIKey(k)
	return api.GetApiKey200JSONResponse(v), err
}

// RotateApiKey gives a key a new secret, which it answers once.
func (s *Server) RotateApiKey(ctx context.Context, r api.RotateApiKeyRequestObject) (api.RotateApiKeyResponseObject, error) {
	secret, k, err := s.svc.APIKeys.Rotate(r.ApiKeyId, actor(ctx))
	if errors.Is(err, service.ErrKeyExpired) {
		return nil, fail(409, api.ErrorCodeConflict, err.Error())
	}
	if err != nil {
		return nil, err
	}
	audit(ctx, "Rotated API key ", logstore.APIKey.Of(k.ID, k.Name))
	v, err := s.toAPIKey(k)
	return api.RotateApiKey200JSONResponse{ApiKey: v, Secret: secret}, err
}

// DeleteApiKey removes a key; its secret stops working at once.
func (s *Server) DeleteApiKey(ctx context.Context, r api.DeleteApiKeyRequestObject) (api.DeleteApiKeyResponseObject, error) {
	k, err := s.svc.APIKeys.Repo().Get(r.ApiKeyId)
	if err != nil {
		return nil, err
	}
	if err := s.svc.APIKeys.Repo().Delete(k.ID); err != nil {
		return nil, err
	}
	audit(ctx, "Revoked API key ", logstore.APIKey.Of(k.ID, k.Name))
	return api.DeleteApiKey204Response{}, nil
}
