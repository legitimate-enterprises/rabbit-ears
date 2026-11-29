package httpapi_test

import "testing"

func TestSkipPreference(t *testing.T) {
	e := newEnv(t)
	tok := e.plain.token
	me := "/profiles/" + itoa(e.plain.account.ID)
	type skips struct{ SkipForwardSeconds, SkipBackSeconds int }
	var got skips
	e.expect(200, "GET", me, tok, nil, &got)
	if got != (skips{10, 10}) {
		t.Fatalf("a new profile skips 10 seconds each way: %+v", got)
	}
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"skipForwardSeconds": 30}, &got)
	if got != (skips{30, 10}) {
		t.Fatalf("forward alone: %+v", got)
	}
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"skipBackSeconds": 60, "autoplay": false}, &got)
	if got != (skips{30, 60}) {
		t.Fatalf("back keeps forward: %+v", got)
	}
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"autoplay": true}, &got)
	e.expect(200, "GET", me, tok, nil, &got)
	if got != (skips{30, 60}) {
		t.Fatalf("absent keeps both: %+v", got)
	}
	for _, field := range []string{"skipForwardSeconds", "skipBackSeconds"} {
		for _, bad := range []any{0, 15, 90, -10, "30"} {
			e.expect(400, "PUT", me+"/preferences", tok, map[string]any{field: bad}, nil)
		}
	}

	k := e.kid(e.plain, "Kid")
	kp := "/profiles/" + itoa(k.Id) + "/preferences"
	e.expect(200, "PUT", kp, tok, map[string]any{"skipForwardSeconds": 20}, &got)
	if got != (skips{20, 10}) {
		t.Fatalf("an adult sets a kid's: %+v", got)
	}
	kid := e.kidDevice(e.plain, k.Id)
	e.expect(200, "PUT", kp, kid, map[string]any{"skipBackSeconds": 30}, &got)
	if got != (skips{20, 30}) {
		t.Fatalf("a kid sets their own: %+v", got)
	}
	e.expect(403, "PUT", me+"/preferences", kid, map[string]any{"skipForwardSeconds": 10}, nil)
	e.expect(200, "GET", me, tok, nil, &got)
	if got != (skips{30, 60}) {
		t.Fatalf("the kid's change left the adult's: %+v", got)
	}
}
