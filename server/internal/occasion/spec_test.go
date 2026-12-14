package occasion_test

import (
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/occasion"
)

// The spec bounds daysBefore and daysAfter by MaxDays, which On relies on.
func TestTheSpecBoundsDaysByMaxDays(t *testing.T) {
	spec, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	for _, schema := range []string{"Occasion", "OccasionInput"} {
		for _, field := range []string{"daysBefore", "daysAfter"} {
			if max := spec.Components.Schemas[schema].Value.Properties[field].Value.Max; max == nil || *max != occasion.MaxDays {
				t.Fatalf("%s.%s maximum %v, want %d", schema, field, max, occasion.MaxDays)
			}
		}
	}
}
