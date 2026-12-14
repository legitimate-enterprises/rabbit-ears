package httpapi

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// A turn waits for the device's turn before it, and one whose request ends
// while it waits gives up without taking it; another device's turn never
// waits.
func TestTurnsPerDevice(t *testing.T) {
	s := &Server{}
	one, two := uid.N(1), uid.N(2)
	done, err := s.turnOn(context.Background(), one)
	if err != nil {
		t.Fatal(err)
	}
	if other, err := s.turnOn(context.Background(), two); err != nil {
		t.Fatal(err)
	} else {
		other()
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := s.turnOn(ctx, one); !errors.Is(err, context.Canceled) {
		t.Fatalf("a start whose request ended took a turn: %v", err)
	}
	ctx, cancel = context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := s.turnOn(ctx, one); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a start went while the one before held its turn: %v", err)
	}
	done()
	if again, err := s.turnOn(context.Background(), one); err != nil {
		t.Fatal(err)
	} else {
		again()
	}
}
