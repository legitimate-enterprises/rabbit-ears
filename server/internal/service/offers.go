package service

import (
	"cmp"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/offer"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// ErrNotOfferable refuses accepting an offer whose profile the receiver's
// own household holds already, or who has none.
var ErrNotOfferable = errors.New("the profile is in your household already, or you have none")

// OfferService runs the offers of a household's profiles. An offer is to
// an email and its sending reads nothing of who holds it, so that its
// household learns of them only by their accepting. Offers live and are
// limited as friend requests are.
type OfferService struct {
	repo *offer.Repo
	d    *sql.DB
	// Now is the clock for expiry and the sending limit; tests replace it.
	Now  func() time.Time
	sent sendLimit
	// Mail tells the adult who holds a new offer's email of it.
	Mail *MailService
}

// NewOfferService returns an OfferService over d.
func NewOfferService(d *sql.DB) *OfferService {
	return &OfferService{repo: offer.New(d), d: d, Now: time.Now}
}

// Repo exposes the repository.
func (s *OfferService) Repo() *offer.Repo { return s.repo }

func (s *OfferService) now() time.Time { return s.Now().UTC().Truncate(time.Millisecond) }

// Send offers a profile of householdID, from an adult on a device there, to
// whoever holds email, under id when given, and returns the offer as the
// household may read it. A profile not in the household is db.ErrNotFound.
// A new offer is mailed to the adult who holds the email, a repeat is not.
func (s *OfferService) Send(from *account.Account, householdID, profileID uid.ID, email string, id, by *uid.ID) (*offer.Offer, error) {
	now := s.now()
	if err := s.sent.count(from.ID, now); err != nil {
		return nil, err
	}
	o := &offer.Offer{ProfileID: profileID, HouseholdID: householdID, FromID: from.ID, Email: strings.TrimSpace(email),
		ExpiresAt: now.Add(FriendRequestLife)}
	if id != nil {
		o.ID = *id
	}
	var out *offer.Offer
	var p *account.Account
	err := db.InTx(s.d, func(d db.DBTX) (err error) {
		accounts := account.New(d)
		if in, err := accounts.In(profileID, householdID); err != nil || !in {
			return cmp.Or(err, db.ErrNotFound)
		}
		if p, err = accounts.Get(profileID); err != nil {
			return err
		}
		if p.Pending() || p.RevokedAt != nil {
			return ErrNotJoined
		}
		out, err = offer.New(d).Send(o, now, by)
		return err
	})
	if err == nil && out == o {
		s.Mail.ProfileOffer(from, p.Name, o.Email, o.ExpiresAt)
	}
	return out, err
}

// Sent lists the offers of a household's profiles that have not expired.
func (s *OfferService) Sent(householdID uid.ID) ([]*offer.Offer, error) {
	return s.repo.From(householdID, s.now())
}

// Received lists the offers to a that have not expired or been declined.
func (s *OfferService) Received(a *account.Account) ([]*offer.Offer, error) {
	return receivedOffers(s.repo, a, s.now())
}

func receivedOffers(repo *offer.Repo, a *account.Account, now time.Time) ([]*offer.Offer, error) {
	if a.Kind != account.Adult || a.Email == "" {
		return nil, nil
	}
	return repo.Received(a.ID, a.Email, now)
}

// receivedOffer finds one of the offers a lists as received, else
// db.ErrNotFound.
func receivedOffer(repo *offer.Repo, a *account.Account, id uid.ID, now time.Time) (*offer.Offer, error) {
	os, err := receivedOffers(repo, a, now)
	if err != nil {
		return nil, err
	}
	if i := slices.IndexFunc(os, func(o *offer.Offer) bool { return o.ID == id }); i >= 0 {
		return os[i], nil
	}
	return nil, db.ErrNotFound
}

// Delete withdraws an offer of the household by manages, nil for an adult
// who manages none here, or declines one by received it; it returns the
// offer and whether it was withdrawn.
func (s *OfferService) Delete(by *account.Account, manages *uid.ID, id uid.ID) (*offer.Offer, bool, error) {
	now := s.now()
	var o *offer.Offer
	var withdrawn bool
	return o, withdrawn, db.InTx(s.d, func(d db.DBTX) (err error) {
		repo := offer.New(d)
		if o, err = repo.Get(id); err == nil && manages != nil && o.HouseholdID == *manages {
			withdrawn = true
			return repo.Delete(id)
		} else if err != nil && !errors.Is(err, db.ErrNotFound) {
			return err
		}
		if o, err = receivedOffer(repo, by, id, now); err != nil {
			return err
		}
		return repo.Decline(by.ID, id, now)
	})
}

// Accept puts the profile of an offer to received into their own household
// and deletes the offer. It returns the offer and that household.
func (s *OfferService) Accept(to *account.Account, id uid.ID) (*offer.Offer, uid.ID, error) {
	now := s.now()
	var o *offer.Offer
	var into uid.ID
	return o, into, db.InTx(s.d, func(d db.DBTX) (err error) {
		repo := offer.New(d)
		if o, err = receivedOffer(repo, to, id, now); err != nil {
			return err
		}
		accounts := account.New(d)
		p, err := accounts.Get(o.ProfileID)
		if err != nil {
			return err
		}
		if p.Pending() || p.RevokedAt != nil {
			return ErrNotJoined
		}
		if to.HouseholdID == nil {
			return ErrNotOfferable
		}
		into = *to.HouseholdID
		if in, err := accounts.In(p.ID, into); err != nil || in {
			return cmp.Or(err, ErrNotOfferable)
		}
		if err := join(d, p, into); err != nil {
			return err
		}
		return repo.Delete(o.ID)
	})
}

// Expire deletes the offers that expired.
func (s *OfferService) Expire() (int64, error) { return s.repo.Expire(s.now()) }
