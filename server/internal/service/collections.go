package service

import (
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
)

// CollectionService manages movie collections.
type CollectionService struct {
	repo *collection.Repo
}

// NewCollectionService returns a CollectionService over repo.
func NewCollectionService(repo *collection.Repo) *CollectionService {
	return &CollectionService{repo}
}

// Repo exposes the repository.
func (s *CollectionService) Repo() *collection.Repo { return s.repo }
