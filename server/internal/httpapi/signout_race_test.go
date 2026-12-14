package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"sync"
	"testing"
)

// A sign-out racing plays from its own device leaves no session open on it:
// a play already starting is ended, and a later one is refused.
func TestSignOutRacingPlaysLeavesNoSessionOpen(t *testing.T) {
	e := newEnv(t)
	gentle := e.film(e.library("movies"), "Gentle", "2001-01-01", "G")
	e.file(gentle, 60000)
	e.tracks(gentle)
	play, err := json.Marshal(map[string]any{"profileId": e.plain.account.ID, "itemId": gentle, "snapshot": snapshot()})
	must(t, err)
	for round := range 20 {
		token, d, err := e.svc.Devices.Register(e.plain.account.ID, e.plain.household.ID, "Phone", "web")
		must(t, err)
		codes := make([]int, 6)
		var wg sync.WaitGroup
		for i := range codes {
			wg.Go(func() {
				path, body := "/playback/sessions", play
				if i == len(codes)/2 {
					path, body = "/auth/sign-out", nil
				}
				req, err := http.NewRequest("POST", e.url+path, bytes.NewReader(body))
				must(t, err)
				req.Header.Set("Content-Type", "application/json")
				e.authorize(req, token)
				res, err := http.DefaultClient.Do(req)
				must(t, err)
				codes[i] = res.StatusCode
				_ = res.Body.Close()
			})
		}
		wg.Wait()
		if codes[len(codes)/2] != 204 {
			t.Fatalf("round %d: sign-out answered %d", round, codes[len(codes)/2])
		}
		for i, c := range codes {
			if i != len(codes)/2 && c != 201 && c != 401 {
				t.Fatalf("round %d: play answered %d", round, c)
			}
		}
		open, err := e.svc.Sessions.Repo().ActiveByDevice(d.ID)
		must(t, err)
		if len(open) != 0 {
			t.Fatalf("round %d: %d sessions left open on a signed-out device (%v)", round, len(open), codes)
		}
	}
}
