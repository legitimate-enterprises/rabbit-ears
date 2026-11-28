package occasion_test

import (
	"reflect"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/occasion"
)

func TestPhrases(t *testing.T) {
	r := occasion.New(dbtest.Open(t))
	o := &occasion.Occasion{Name: "Sevens", Month: 7, Day: 7, Phrases: []string{"Lucky", "Seven Up", "lucky"}}
	must(t, r.Create(o, nil))
	if got, err := r.Get(o.ID); err != nil || !reflect.DeepEqual(got.Phrases, []string{"Lucky", "Seven Up"}) {
		t.Fatalf("in the order given, once each ignoring case: %+v %v", got, err)
	}
	o.Phrases = []string{"Jackpot", "Lucky"}
	must(t, r.Update(o, nil))
	all, err := r.List(-1, 0, false)
	must(t, err)
	for _, x := range all {
		if x.ID == o.ID && !reflect.DeepEqual(x.Phrases, []string{"Jackpot", "Lucky"}) {
			t.Fatalf("an update replaces the phrases: %+v", x)
		}
	}
	o.Phrases = nil
	must(t, r.Update(o, nil))
	if got, _ := r.Get(o.ID); got.Phrases != nil {
		t.Fatalf("%+v", got)
	}
}

func TestColors(t *testing.T) {
	r := occasion.New(dbtest.Open(t))
	o := &occasion.Occasion{Name: "Sevens", Month: 7, Day: 7, Colors: []string{"#000000", "#ABCDEF", "#123456"}}
	must(t, r.Create(o, nil))
	if got, err := r.Get(o.ID); err != nil || !reflect.DeepEqual(got.Colors, o.Colors) {
		t.Fatalf("%+v %v", got, err)
	}
	o.Colors = nil
	must(t, r.Update(o, nil))
	if got, _ := r.Get(o.ID); got.Colors != nil {
		t.Fatalf("an update clears the colors: %+v", got)
	}
}
