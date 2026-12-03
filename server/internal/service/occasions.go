package service

import (
	"cmp"
	"hash/fnv"
	"slices"
	"strconv"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/occasion"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// OccasionService manages occasions and finds those in season.
type OccasionService struct {
	repo  *occasion.Repo
	items *item.Repo
	// Now is the clock that picks headlines; tests replace it.
	Now func() time.Time
}

// NewOccasionService returns an OccasionService over its repositories.
func NewOccasionService(repo *occasion.Repo, items *item.Repo) *OccasionService {
	return &OccasionService{repo, items, time.Now}
}

// headlineWindow is how long a profile sees the same headline of an
// occasion.
const headlineWindow = 6 * time.Hour

// headline is the one of phrases the profile sees at at: the same through
// each headlineWindow of UTC from midnight, on every device, and picked
// again for the next, apart for each occasion and profile.
func headline(occasionID, profileID uid.ID, phrases []string, at time.Time) string {
	h := fnv.New64a()
	_, _ = h.Write(strconv.AppendInt(append(occasionID[:], profileID[:]...), at.UTC().Truncate(headlineWindow).Unix(), 10)) // a hash.Hash never fails to write
	return phrases[h.Sum64()%uint64(len(phrases))]
}

// Repo exposes the repository.
func (s *OccasionService) Repo() *occasion.Repo { return s.repo }

// ActiveOccasion is an occasion in season, the window it is in, and one of
// its phrases, empty when it has none.
type ActiveOccasion struct {
	*occasion.Occasion
	occasion.Activation
	Headline string
}

// Active lists the active occasions in season on the calendar day d, given at
// midnight UTC, that have a member the audience sees, nearest their
// anchor first, then by name, each with the headline profileID sees. An
// itemID keeps those with that item among the members the audience sees.
func (s *OccasionService) Active(d time.Time, profileID uid.ID, a item.Audience, itemID *uid.ID) ([]ActiveOccasion, error) {
	all, err := s.repo.List(-1, 0, true)
	if err != nil {
		return nil, err
	}
	out := []ActiveOccasion{}
	for _, o := range all {
		w, ok := o.On(d)
		if !ok {
			continue
		}
		seen, err := s.items.List(item.Filter{OccasionID: &o.ID, ID: itemID, Audience: a, Catalog: true, Limit: 1})
		if err != nil {
			return nil, err
		}
		if len(seen) == 0 {
			continue
		}
		v := ActiveOccasion{o, w, ""}
		if len(o.Phrases) > 0 {
			v.Headline = headline(o.ID, profileID, o.Phrases, s.Now())
		}
		out = append(out, v)
	}
	// List orders by name, which a stable sort keeps among equal distances.
	slices.SortStableFunc(out, func(x, y ActiveOccasion) int { return cmp.Compare(x.Distance, y.Distance) })
	return out, nil
}
