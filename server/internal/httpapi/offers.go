package httpapi

import (
	"context"
	"errors"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/offer"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Profile offers: an adult offers a profile of their household to whoever
// holds an email, as a friend request is sent.

func (s *Server) toOutgoingOffer(o *offer.Offer) (api.OutgoingProfileOffer, error) {
	p, err := s.svc.Accounts.Repo().Get(o.ProfileID)
	if err != nil {
		return api.OutgoingProfileOffer{}, err
	}
	from, err := s.svc.Accounts.Repo().Get(o.FromID)
	if err != nil {
		return api.OutgoingProfileOffer{}, err
	}
	return api.OutgoingProfileOffer{Id: o.ID, ProfileId: p.ID, ProfileName: p.Name, ProfileKind: api.AccountKind(p.Kind),
		FromProfileId: from.ID, FromName: from.Name, Email: o.Email, CreatedAt: o.CreatedAt, ExpiresAt: o.ExpiresAt}, nil
}

func (s *Server) toIncomingOffer(ctx context.Context, o *offer.Offer) (api.IncomingProfileOffer, error) {
	p, err := s.svc.Accounts.Repo().Get(o.ProfileID)
	if err != nil {
		return api.IncomingProfileOffer{}, err
	}
	from, err := s.svc.Accounts.Repo().Get(o.FromID)
	if err != nil {
		return api.IncomingProfileOffer{}, err
	}
	h, err := s.svc.Households.Repo().Get(o.HouseholdID)
	if err != nil {
		return api.IncomingProfileOffer{}, err
	}
	return api.IncomingProfileOffer{Id: o.ID, ProfileId: p.ID, ProfileName: p.Name, ProfileKind: api.AccountKind(p.Kind),
		HouseholdId: h.ID, HouseholdName: h.Name, FromProfileId: from.ID, FromName: from.Name, FromColor: from.ShownColor(),
		FromAvatarUrl: s.avatarURL(ctx, from.ID, from.Kind, from.Email),
		CreatedAt:     o.CreatedAt, ExpiresAt: o.ExpiresAt}, nil
}

// householdChanged tells the devices of each household that its profiles
// or offers changed.
func (s *Server) householdChanged(householdIDs ...uid.ID) {
	for _, h := range householdIDs {
		s.svc.Events.Publish(live.Event{Kind: live.Household, HouseholdID: &h})
	}
}

// offerChanged tells the offering household, any household the offer put
// its profile in, and the adult who holds its email, that it changed.
func (s *Server) offerChanged(o *offer.Offer, households ...uid.ID) error {
	s.householdChanged(append(households, o.HouseholdID)...)
	to, err := s.svc.Accounts.Repo().ByEmail(o.Email)
	if errors.Is(err, db.ErrNotFound) {
		return nil
	}
	if err == nil && to.ID != o.FromID {
		s.svc.Events.Publish(live.Event{Kind: live.Household, AccountIDs: []uid.ID{to.ID}})
	}
	return err
}

// ListProfileOffers lists the offers made to the active adult and, to an
// adult who manages the device household, those of its profiles.
func (s *Server) ListProfileOffers(ctx context.Context, _ api.ListProfileOffersRequestObject) (api.ListProfileOffersResponseObject, error) {
	p, err := adultCaller(ctx)
	if err != nil {
		return nil, err
	}
	out := api.ListProfileOffers200JSONResponse{Incoming: []api.IncomingProfileOffer{}, Outgoing: []api.OutgoingProfileOffer{}}
	got, err := s.svc.Offers.Received(p.profile)
	if err != nil {
		return nil, err
	}
	for _, o := range got {
		v, err := s.toIncomingOffer(ctx, o)
		if err != nil {
			return nil, err
		}
		out.Incoming = append(out.Incoming, v)
	}
	if !p.manages() {
		return out, nil
	}
	sent, err := s.svc.Offers.Sent(p.device.HouseholdID)
	if err != nil {
		return nil, err
	}
	for _, o := range sent {
		v, err := s.toOutgoingOffer(o)
		if err != nil {
			return nil, err
		}
		out.Outgoing = append(out.Outgoing, v)
	}
	return out, nil
}

// SendProfileOffer offers a profile of the device household to whoever
// holds an email: a kid in it, or an adult whose own household it is. Its
// answer is made from the offer alone.
func (s *Server) SendProfileOffer(ctx context.Context, r api.SendProfileOfferRequestObject) (api.SendProfileOfferResponseObject, error) {
	p := caller(ctx)
	if !p.manages() {
		return nil, errForbidden
	}
	if r.Body.ProfileId != p.profile.ID {
		in, err := s.svc.Accounts.Repo().In(r.Body.ProfileId, p.device.HouseholdID)
		if err != nil || !in {
			return nil, orNotFound(err)
		}
		a, err := s.svc.Accounts.Repo().Get(r.Body.ProfileId)
		if err != nil {
			return nil, err
		}
		if a.Kind == account.Adult && (a.HouseholdID == nil || *a.HouseholdID != p.device.HouseholdID) {
			return nil, errForbidden
		}
	}
	o, err := s.svc.Offers.Send(p.profile, p.device.HouseholdID, r.Body.ProfileId, string(r.Body.Email), r.Body.Id, actor(ctx))
	if err != nil {
		return nil, err
	}
	if err := s.offerChanged(o); err != nil {
		return nil, err
	}
	out, err := s.toOutgoingOffer(o)
	return api.SendProfileOffer202JSONResponse(out), err
}

// DeleteProfileOffer withdraws or declines an offer. A decline tells the
// decliner's own devices alone.
func (s *Server) DeleteProfileOffer(ctx context.Context, r api.DeleteProfileOfferRequestObject) (api.DeleteProfileOfferResponseObject, error) {
	p, err := adultCaller(ctx)
	if err != nil {
		return nil, err
	}
	var manages *uid.ID
	if p.manages() {
		manages = &p.device.HouseholdID
	}
	o, withdrawn, err := s.svc.Offers.Delete(p.profile, manages, r.OfferId)
	if err != nil {
		return nil, err
	}
	if !withdrawn {
		s.svc.Events.Publish(live.Event{Kind: live.Household, AccountIDs: []uid.ID{p.profile.ID}})
		return api.DeleteProfileOffer204Response{}, nil
	}
	return api.DeleteProfileOffer204Response{}, s.offerChanged(o)
}

// AcceptProfileOffer puts an offer's profile into the own household of the
// active adult, whom it was made to.
func (s *Server) AcceptProfileOffer(ctx context.Context, r api.AcceptProfileOfferRequestObject) (api.AcceptProfileOfferResponseObject, error) {
	p, err := adultCaller(ctx)
	if err != nil {
		return nil, err
	}
	o, h, err := s.svc.Offers.Accept(p.profile, r.OfferId)
	if err != nil {
		return nil, err
	}
	return api.AcceptProfileOffer204Response{}, s.offerChanged(o, h)
}
