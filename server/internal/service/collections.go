package service

import (
	"context"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
)

// CollectionService manages movie collections.
type CollectionService struct {
	repo  *collection.Repo
	items *ItemService
}

// NewCollectionService returns a CollectionService over repo, drawing
// artwork through items.
func NewCollectionService(repo *collection.Repo, items *ItemService) *CollectionService {
	return &CollectionService{repo, items}
}

// Repo exposes the repository.
func (s *CollectionService) Repo() *collection.Repo { return s.repo }

// Artwork returns the local file of a collection's poster or backdrop: its
// own TMDB image, else its first movie the audience may see. db.ErrNotFound
// when neither has one.
func (s *CollectionService) Artwork(ctx context.Context, c *collection.Collection, a item.Audience, backdrop bool) (string, error) {
	size, path := "w500", c.PosterPath
	if backdrop {
		size, path = "w1280", c.BackdropPath
	}
	if path != "" && s.items.Images != nil {
		return s.items.Images.CacheImage(ctx, s.items.ImageDir, size, path)
	}
	first, err := s.repo.Movies(c.ID, a, 1, 0)
	if err != nil {
		return "", err
	}
	if len(first) == 0 {
		return "", db.ErrNotFound
	}
	it, err := s.items.repo.Get(first[0])
	if err != nil {
		return "", err
	}
	return s.items.Artwork(ctx, it, a, backdrop)
}
