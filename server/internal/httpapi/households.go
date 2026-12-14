package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/household"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
)

// ListHouseholds pages households by name.
func (s *Server) ListHouseholds(ctx context.Context, r api.ListHouseholdsRequestObject) (api.ListHouseholdsResponseObject, error) {
	all, err := s.svc.Households.Repo().List()
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	items, err := mapErr(rows, func(h *household.Household) (api.Household, error) { return s.toHousehold(caller(ctx), h) })
	return api.ListHouseholds200JSONResponse{Items: items, NextOffset: next}, err
}

// CreateHousehold gives an adult without one a household.
func (s *Server) CreateHousehold(ctx context.Context, r api.CreateHouseholdRequestObject) (api.CreateHouseholdResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.Body.AdultId)
	if errors.Is(err, db.ErrNotFound) || (err == nil && a.Kind != account.Adult) {
		return nil, invalid("adultId", "no such adult")
	}
	if err != nil {
		return nil, err
	}
	if a.HouseholdID != nil {
		return nil, fail(http.StatusConflict, api.ErrorCodeConflict, "the adult already belongs to a household")
	}
	h, err := s.svc.Households.CreateFor(r.Body.Name, a, r.Body.Id, actor(ctx))
	if err != nil {
		return nil, err
	}
	v, err := s.toHousehold(caller(ctx), h)
	return api.CreateHousehold201JSONResponse(v), err
}

// GetHousehold returns one household.
func (s *Server) GetHousehold(ctx context.Context, r api.GetHouseholdRequestObject) (api.GetHouseholdResponseObject, error) {
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	v, err := s.toHousehold(caller(ctx), h)
	return api.GetHousehold200JSONResponse(v), err
}

// ReplaceHousehold renames a household.
func (s *Server) ReplaceHousehold(ctx context.Context, r api.ReplaceHouseholdRequestObject) (api.ReplaceHouseholdResponseObject, error) {
	if err := sameID(r.Body.Id, r.HouseholdId); err != nil {
		return nil, err
	}
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	if r.Body.AdultId != h.AdultID {
		return nil, invalid("adultId", "a household's adult is fixed")
	}
	h.Name = r.Body.Name
	if err := s.svc.Households.Repo().Update(h, actor(ctx)); err != nil {
		return nil, err
	}
	v, err := s.toHousehold(caller(ctx), h)
	return api.ReplaceHousehold200JSONResponse(v), err
}

// RenameHousehold renames the device household, as ReplaceHousehold does,
// for an adult whose own household it is.
func (s *Server) RenameHousehold(ctx context.Context, r api.RenameHouseholdRequestObject) (api.RenameHouseholdResponseObject, error) {
	p := caller(ctx)
	if !p.manages() {
		return nil, errForbidden
	}
	h, err := s.svc.Households.Repo().Get(p.device.HouseholdID)
	if err != nil {
		return nil, err
	}
	h.Name = r.Body.Name
	if err := s.svc.Households.Repo().Update(h, actor(ctx)); err != nil {
		return nil, err
	}
	v, err := s.toHousehold(p, h)
	return api.RenameHousehold200JSONResponse(v), err
}

// DeleteHousehold removes a household with its devices and everyone whose
// own household it is.
func (s *Server) DeleteHousehold(ctx context.Context, r api.DeleteHouseholdRequestObject) (api.DeleteHouseholdResponseObject, error) {
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	gone, err := s.svc.Accounts.Repo().DeletedWithHousehold(h.ID)
	if err != nil {
		return nil, err
	}
	if err := s.svc.Accounts.NotLastAdmin(gone...); err != nil {
		return nil, err
	}
	return api.DeleteHousehold204Response{}, s.removed(gone, func() (*service.SignedOut, error) {
		return s.svc.Households.Delete(r.HouseholdId, actor(ctx))
	})
}

// CreateHouseholdAdult invites an adult into any household.
func (s *Server) CreateHouseholdAdult(ctx context.Context, r api.CreateHouseholdAdultRequestObject) (api.CreateHouseholdAdultResponseObject, error) {
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	a, j, err := s.svc.Auth.InviteAdult(h.ID, r.Body.Name, string(r.Body.Email), int(or(r.Body.ExpiresInDays, api.HouseholdAdultInputExpiresInDaysN7)),
		r.Body.Id, r.Body.JoinCodeId, actor(ctx))
	if err != nil {
		return nil, err
	}
	audit(ctx, "Added adult ", logstore.Profile.Of(a.ID, a.Name), " to household ", logstore.Household.Of(h.ID, h.Name))
	v, err := s.toAccount(caller(ctx), a)
	return api.CreateHouseholdAdult201JSONResponse{Account: v, JoinCode: toJoinCode(j)}, err
}

// CreateHouseholdKid adds a kid to any household.
func (s *Server) CreateHouseholdKid(ctx context.Context, r api.CreateHouseholdKidRequestObject) (api.CreateHouseholdKidResponseObject, error) {
	h, err := s.svc.Households.Repo().Get(r.HouseholdId)
	if err != nil {
		return nil, err
	}
	a := account.Account{Kind: account.Kid, HouseholdID: &h.ID}
	if err := kidFrom(r.Body, &a); err != nil {
		return nil, err
	}
	if r.Body.Id != nil {
		a.ID = *r.Body.Id
	}
	if err := s.svc.Accounts.Repo().Create(&a, actor(ctx)); err != nil {
		return nil, err
	}
	s.householdChanged(h.ID)
	audit(ctx, "Added kid ", logstore.Profile.Of(a.ID, a.Name), " to household ", logstore.Household.Of(h.ID, h.Name))
	v, err := s.toAccount(caller(ctx), &a)
	return api.CreateHouseholdKid201JSONResponse(v), err
}

// PutHouseholdMember puts a profile into a household besides its others.
func (s *Server) PutHouseholdMember(ctx context.Context, r api.PutHouseholdMemberRequestObject) (api.PutHouseholdMemberResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	if err := s.svc.Households.Join(a, r.HouseholdId); err != nil {
		return nil, err
	}
	s.householdChanged(r.HouseholdId)
	audit(ctx, "Put ", logstore.Profile.Of(a.ID, a.Name), " into household ", s.householdRef(r.HouseholdId))
	return api.PutHouseholdMember204Response{}, nil
}

// DeleteHouseholdMember takes a profile out of one of its households.
func (s *Server) DeleteHouseholdMember(ctx context.Context, r api.DeleteHouseholdMemberRequestObject) (api.DeleteHouseholdMemberResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	if err := s.signedOut(s.svc.Households.Leave(a, r.HouseholdId, actor(ctx))); err != nil {
		return nil, err
	}
	s.householdChanged(r.HouseholdId)
	audit(ctx, "Took ", logstore.Profile.Of(a.ID, a.Name), " out of household ", s.householdRef(r.HouseholdId))
	return api.DeleteHouseholdMember204Response{}, nil
}

// MoveAccountHousehold makes a household a profile's own.
func (s *Server) MoveAccountHousehold(ctx context.Context, r api.MoveAccountHouseholdRequestObject) (api.MoveAccountHouseholdResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	from := a.HouseholdID
	if err := s.signedOut(s.svc.Households.Move(a, r.Body.HouseholdId, actor(ctx))); err != nil {
		return nil, err
	}
	if from != nil {
		s.householdChanged(*from)
	}
	s.householdChanged(r.Body.HouseholdId)
	audit(ctx, "Moved ", logstore.Profile.Of(a.ID, a.Name), " to household ", s.householdRef(r.Body.HouseholdId))
	return api.MoveAccountHousehold204Response{}, nil
}

// MakeAccountAdult makes a kid of any household a pending adult of their own.
func (s *Server) MakeAccountAdult(ctx context.Context, r api.MakeAccountAdultRequestObject) (api.MakeAccountAdultResponseObject, error) {
	a, err := s.svc.Accounts.Repo().Get(r.AccountId)
	if err != nil {
		return nil, err
	}
	if a.Kind != account.Kid {
		return nil, service.ErrSameKind
	}
	hs, err := s.svc.Accounts.Repo().Households(a)
	if err != nil {
		return nil, err
	}
	j, out, err := s.svc.Auth.MakeAdult(a, *a.HouseholdID, string(r.Body.Email),
		int(or(r.Body.ExpiresInDays, api.MakeAdultInputExpiresInDaysN7)), r.Body.JoinCodeId, actor(ctx))
	if err := s.signedOut(out, err); err != nil {
		return nil, err
	}
	for _, h := range hs {
		s.householdChanged(h)
	}
	audit(ctx, "Made ", logstore.Profile.Of(a.ID, a.Name), " an adult")
	v, err := s.toAccount(caller(ctx), a)
	return api.MakeAccountAdult201JSONResponse{Account: v, JoinCode: toJoinCode(j)}, err
}
