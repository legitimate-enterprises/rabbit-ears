package httpapi

import (
	"context"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
)

// ListJoinCodes pages an account's codes, newest first.
func (s *Server) ListJoinCodes(_ context.Context, r api.ListJoinCodesRequestObject) (api.ListJoinCodesResponseObject, error) {
	all, err := s.svc.JoinCodes.Repo().ByAccount(r.Params.AccountId)
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	return api.ListJoinCodes200JSONResponse{Items: mapAll(rows, toJoinCode), NextOffset: next}, nil
}

// CreateJoinCode issues a code for an adult who has not signed in yet.
func (s *Server) CreateJoinCode(ctx context.Context, r api.CreateJoinCodeRequestObject) (api.CreateJoinCodeResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.Body.AccountId)
	if err != nil {
		return nil, err
	}
	j, err := s.svc.Auth.IssueJoinCode(a, int(or(r.Body.ExpiresInDays, api.JoinCodeInputExpiresInDaysN7)), r.Body.Id, actor(ctx))
	if err != nil {
		return nil, err
	}
	return api.CreateJoinCode201JSONResponse(toJoinCode(j)), nil
}

// GetJoinCode returns one code.
func (s *Server) GetJoinCode(_ context.Context, r api.GetJoinCodeRequestObject) (api.GetJoinCodeResponseObject, error) {
	j, err := s.svc.JoinCodes.Repo().Get(r.JoinCodeId)
	if err != nil {
		return nil, err
	}
	return api.GetJoinCode200JSONResponse(toJoinCode(j)), nil
}

// RevokeJoinCode stamps a code revoked; revoking twice is harmless.
func (s *Server) RevokeJoinCode(ctx context.Context, r api.RevokeJoinCodeRequestObject) (api.RevokeJoinCodeResponseObject, error) {
	j, err := s.svc.JoinCodes.Repo().Get(r.JoinCodeId)
	if err != nil {
		return nil, err
	}
	if j.RevokedAt == nil {
		now := time.Now().UTC()
		j.RevokedAt = &now
		if err := s.svc.JoinCodes.Repo().Update(j, actor(ctx)); err != nil {
			return nil, err
		}
	}
	return api.RevokeJoinCode204Response{}, nil
}
