package httpapi

import (
	"context"
	"regexp"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playback"
)

// languageCode is the spec's LanguageCode, which a profile's languages hold.
var languageCode = regexp.MustCompile(`^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$`)

// ListTrackLanguages lists the languages of the library's audio and
// subtitle tracks that a profile may take as its own.
func (s *Server) ListTrackLanguages(_ context.Context, _ api.ListTrackLanguagesRequestObject) (api.ListTrackLanguagesResponseObject, error) {
	out := api.ListTrackLanguages200JSONResponse{Audio: []string{}, Subtitle: []string{}}
	for _, k := range []struct {
		kind string
		into *[]string
	}{{mediafile.Audio, &out.Audio}, {mediafile.Subtitle, &out.Subtitle}} {
		langs, err := s.svc.MediaFiles.Repo().Languages(k.kind)
		if err != nil {
			return nil, err
		}
		for _, l := range langs {
			if len(l) <= 35 && languageCode.MatchString(l) {
				*k.into = append(*k.into, l)
			}
		}
	}
	return out, nil
}

// languages is sel with the track languages of profile a, which pick what
// sel leaves out.
func languages(sel playback.Selection, a *account.Account) playback.Selection {
	if a != nil {
		sel.AudioLanguage, sel.SubtitleLanguage = a.AudioLanguage, a.SubtitleLanguage
	}
	return sel
}
