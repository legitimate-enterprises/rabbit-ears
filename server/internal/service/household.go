package service

import (
	"errors"
	"slices"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/device"
	"github.com/rabbitears-media/server/server/internal/household"
	"github.com/rabbitears-media/server/server/internal/offer"
	"github.com/rabbitears-media/server/server/internal/playlist"
	"github.com/rabbitears-media/server/server/internal/station"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// Membership errors.
var (
	ErrNotJoined     = errors.New("only a kid or an adult who has joined and is not revoked joins a household")
	ErrLastHousehold = errors.New("a profile never leaves its only household; delete it instead")
	ErrOwnerStays    = errors.New("a household's owner never leaves it")
)

// Join puts a, a kid or a joined adult who is not revoked, into a household:
// a kid stands in it as in any other, an adult is only present there. One in
// it already stays as it is.
func (s *HouseholdService) Join(a *account.Account, householdID uid.ID) error {
	return db.InTx(s.d, func(d db.DBTX) error {
		if _, err := household.New(d).Get(householdID); err != nil {
			return err
		}
		if a.Pending() || a.RevokedAt != nil {
			return ErrNotJoined
		}
		return join(d, a, householdID)
	})
}

func join(d db.DBTX, a *account.Account, householdID uid.ID) error {
	accounts := account.New(d)
	if in, err := accounts.In(a.ID, householdID); err != nil || in {
		return err
	}
	return accounts.AddMember(householdID, a.ID)
}

// Leave takes a out of a household that is not its only one. An adult an
// extension's key acts as keeps its own household (*ExtensionsActError).
func (s *HouseholdService) Leave(a *account.Account, householdID uid.ID, by *uid.ID) (*SignedOut, error) {
	out := &SignedOut{}
	return out, db.InTx(s.d, func(d db.DBTX) error { return leave(d, a, householdID, out, by) })
}

// leave takes a out of a household. Devices there acting as a go back to
// Who's watching, a's own devices there sign out, and a's stations playing
// what only that household shared with it go. A kid stands equally
// in each household, so leaving the one account.household_id names puts
// another there; an adult's is their own household, which no other becomes.
func leave(d db.DBTX, a *account.Account, householdID uid.ID, out *SignedOut, by *uid.ID) error {
	accounts := account.New(d)
	hs, err := accounts.Households(a)
	switch {
	case err != nil:
		return err
	case !slices.Contains(hs, householdID):
		return db.ErrNotFound
	case len(hs) == 1:
		return ErrLastHousehold
	}
	if err := rehomeOut(d, a, householdID, hs, by); err != nil {
		return err
	}
	return departed(d, a, householdID, out)
}

// Move makes householdID a's own household in place of the one it had,
// which a leaves as leave does; its other households stay. A household's
// owner never moves.
func (s *HouseholdService) Move(a *account.Account, householdID uid.ID, by *uid.ID) (*SignedOut, error) {
	out := &SignedOut{}
	return out, db.InTx(s.d, func(d db.DBTX) error {
		if _, err := household.New(d).Get(householdID); err != nil {
			return err
		}
		if a.Pending() || a.RevokedAt != nil {
			return ErrNotJoined
		}
		from := a.HouseholdID
		if from != nil && *from == householdID {
			return nil
		}
		if from != nil {
			if _, err := household.New(d).OwnedBy(a.ID); err == nil {
				return ErrOwnerStays
			} else if !errors.Is(err, db.ErrNotFound) {
				return err
			}
		}
		if err := join(d, a, householdID); err != nil {
			return err
		}
		if err := account.New(d).Rehome(a, &householdID, by); err != nil || from == nil {
			return err
		}
		return departed(d, a, *from, out)
	})
}

// departed finishes a's leaving a household: devices there acting as a go
// back to Who's watching, a's own devices there sign out, and what only
// that household gave a goes.
func departed(d db.DBTX, a *account.Account, householdID uid.ID, out *SignedOut) error {
	if err := unshareUnrelated(d, a.ID); err != nil {
		return err
	}
	if err := station.New(d).DeleteUnseen(nil, &a.ID); err != nil {
		return err
	}
	if err := offer.New(d).DeleteOf(a.ID, &householdID); err != nil {
		return err
	}
	devs, err := device.New(d).ReachingIn(a.ID, householdID)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	var theirs []*device.Device
	for _, v := range devs {
		if v.AccountID == a.ID {
			theirs = append(theirs, v)
			continue
		}
		if err := device.New(d).Reset(v.ID, now); err != nil {
			return err
		}
		out.Reset = append(out.Reset, v.ID)
		if err := endSessions(d, v.ID, now, out); err != nil {
			return err
		}
	}
	return signOutDevices(d, theirs, out)
}

// unshareUnrelated deletes the playlist shares to and from each profile
// that their owner, no longer related to whom they reach, no longer gives,
// and the stations that played them of those they no longer reach.
func unshareUnrelated(d db.DBTX, ids ...uid.ID) error {
	for _, id := range ids {
		ps, err := playlist.New(d).DeleteUnrelatedShares(id)
		if err != nil {
			return err
		}
		for _, p := range ps {
			if err := station.New(d).DeleteUnseen(&p, nil); err != nil {
				return err
			}
		}
	}
	return nil
}

// rehomeOut takes a's membership of a household away, hs being every
// household a is in, own first.
func rehomeOut(d db.DBTX, a *account.Account, householdID uid.ID, hs []uid.ID, by *uid.ID) error {
	accounts := account.New(d)
	if a.HouseholdID == nil || *a.HouseholdID != householdID {
		return accounts.RemoveMember(householdID, a.ID)
	}
	h, err := household.New(d).Get(householdID)
	switch {
	case err != nil:
		return err
	case h.AdultID == a.ID:
		return ErrOwnerStays
	case a.Kind == account.Kid:
		return accounts.Rehome(a, &hs[1], by)
	}
	homeless := *a
	homeless.HouseholdID = nil
	if err := keepingKeys(d, &homeless); err != nil {
		return err
	}
	return accounts.Rehome(a, nil, by)
}

// CreateFor makes a household owned by adult, under id when given, and
// moves the adult into it.
func (s *HouseholdService) CreateFor(name string, adult *account.Account, id, by *uid.ID) (*household.Household, error) {
	var h *household.Household
	err := db.InTx(s.d, func(d db.DBTX) (err error) {
		h, err = newHousehold(d, name, adult, id, by)
		return err
	})
	return h, err
}

func newHousehold(d db.DBTX, name string, adult *account.Account, id, by *uid.ID) (*household.Household, error) {
	h := &household.Household{Name: name, AdultID: adult.ID}
	if id != nil {
		h.ID = *id
	}
	if err := household.New(d).Create(h, by); err != nil {
		return nil, err
	}
	adult.HouseholdID = &h.ID
	return h, account.New(d).Update(adult, by)
}

// Delete removes a household with its devices and everyone whose own
// household it is, signing out the devices acting as them; those it holds
// whose own household is another only leave it. Deleting the last active
// admin with it is ErrLastAdmin, and one an extension's key acts as is
// *ExtensionsActError.
func (s *HouseholdService) Delete(id uid.ID, by *uid.ID) (*SignedOut, error) {
	out := &SignedOut{}
	return out, db.InTx(s.d, func(d db.DBTX) error {
		if _, err := household.New(d).Get(id); err != nil {
			return err
		}
		gone, err := account.New(d).DeletedWithHousehold(id)
		if err != nil {
			return err
		}
		staying, err := stayers(d, id, gone)
		if err != nil {
			return err
		}
		if err := refuseActingExtensions(d, gone, "an account in this household"); err != nil {
			return err
		}
		if err := removing(d, gone, out); err != nil {
			return err
		}
		if err := vacate(d, id, out); err != nil {
			return err
		}
		return keepingAnAdmin(d, func() error {
			if err := household.New(d).Delete(id); err != nil {
				return err
			}
			if err := unshareUnrelated(d, staying...); err != nil {
				return err
			}
			return station.New(d).DeleteUnseen(nil, nil)
		})
	})
}

// stayers lists who is in a household but not gone with it: those it holds
// whose own household is another.
func stayers(d db.DBTX, householdID uid.ID, gone []*account.Account) ([]uid.ID, error) {
	in, err := account.New(d).ByHousehold(householdID)
	var out []uid.ID
	for _, a := range in {
		if !slices.ContainsFunc(gone, func(g *account.Account) bool { return g.ID == a.ID }) {
			out = append(out, a.ID)
		}
	}
	return out, err
}

// vacate signs out a household's devices before it is deleted in the same
// transaction.
func vacate(d db.DBTX, householdID uid.ID, out *SignedOut) error {
	devs, err := device.New(d).InHousehold(householdID)
	if err != nil {
		return err
	}
	return signOutDevices(d, devs, out)
}
