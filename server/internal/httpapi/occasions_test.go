package httpapi_test

import (
	"reflect"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// christmasID is the seeded Christmas occasion's id.
const christmasID = "00000000-0000-7000-9000-000000000001"

func TestOccasionsCRUDAndValidation(t *testing.T) {
	e := newEnv(t)
	var page api.OccasionPage
	e.expect(200, "GET", "/occasions", e.plain.token, nil, &page)
	if len(page.Items) != 16 || page.Items[0].Name != "Christmas" || *page.Items[0].Month != 12 || *page.Items[0].Day != 25 ||
		page.Items[0].Dates != nil || !page.Items[0].Active || page.Items[0].KeywordIds[0] != 207317 ||
		page.Items[1].Name != "Easter" || page.Items[1].Month != nil || len(*page.Items[1].Dates) != 11 ||
		(*page.Items[1].Dates)[1].Format(time.DateOnly) != "2027-03-28" {
		t.Fatalf("seeded: %+v", page)
	}
	if page.Items[0].Id.String() != christmasID || page.Items[0].CreatedBy != nil {
		t.Fatalf("Christmas is seeded with its fixed id and no author: %+v", page.Items[0])
	}
	oid := uid.New()
	body := map[string]any{"id": oid, "name": "Leap Day", "month": 2, "day": 29, "daysBefore": 0, "daysAfter": 0, "keywordIds": []int64{}}
	var leap api.Occasion
	e.expect(403, "POST", "/occasions", e.plain.token, body, nil)
	e.expect(201, "POST", "/occasions", e.admin.token, body, &leap)
	if leap.Id != oid || leap.Month == nil || *leap.Day != 29 || leap.Dates != nil || !leap.Active || leap.KeywordIds == nil ||
		leap.CreatedBy == nil || *leap.CreatedBy != e.admin.account.ID {
		t.Fatalf("%+v", leap)
	}
	if bolder := (api.OccasionWash{Strength: 200, Brightness: 15, Sharpness: 0, Reach: 100}); leap.Wash != bolder || page.Items[0].Wash != bolder {
		t.Fatalf("a create without a wash, and a seeded occasion, have the defaults: %+v %+v", leap.Wash, page.Items[0].Wash)
	}
	e.expect(409, "POST", "/occasions", e.admin.token, map[string]any{"id": oid, "name": "Another", "month": 3, "day": 1, "daysBefore": 0,
		"daysAfter": 0, "keywordIds": []int64{}}, nil)
	e.expect(409, "POST", "/occasions", e.admin.token, map[string]any{"name": "leap day", "dates": []string{"2027-03-28"}, "daysBefore": 0,
		"daysAfter": 0, "keywordIds": []int64{}}, nil)
	eggs := []string{"2027-03-28"}
	for _, bad := range []map[string]any{
		{"name": "Both", "dates": eggs, "month": 1, "day": 1},
		{"name": "Neither"},
		{"name": "No day", "month": 4},
		{"name": "No such day", "month": 4, "day": 31},
		{"name": "Month 13", "month": 13, "day": 1},
		{"name": "No dates", "dates": []string{}},
		{"name": "Two in a year", "dates": []string{"2027-03-28", "2027-04-02"}},
		{"name": "Not a date", "dates": []string{"2027-02-30"}},
		{"name": "Negative", "dates": eggs, "daysBefore": -1},
		{"name": "Too long", "dates": eggs, "daysAfter": 91},
		{"name": "Faint", "dates": eggs, "wash": map[string]int{"strength": 99, "brightness": 0, "sharpness": 0, "reach": 100}},
		{"name": "Glaring", "dates": eggs, "wash": map[string]int{"strength": 400, "brightness": 61, "sharpness": 0, "reach": 100}},
		{"name": "Hard", "dates": eggs, "wash": map[string]int{"strength": 400, "brightness": 0, "sharpness": 71, "reach": 100}},
		{"name": "Near", "dates": eggs, "wash": map[string]int{"strength": 400, "brightness": 0, "sharpness": 0, "reach": 59}},
		{"name": "Far", "dates": eggs, "wash": map[string]int{"strength": 400, "brightness": 0, "sharpness": 0, "reach": 161}},
		{"name": "Partial", "dates": eggs, "wash": map[string]int{"strength": 200}},
	} {
		in := map[string]any{"daysBefore": 0, "daysAfter": 0, "keywordIds": []int64{}}
		for k, v := range bad {
			in[k] = v
		}
		e.expect(400, "POST", "/occasions", e.admin.token, in, nil)
	}

	path := "/occasions/" + itoa(leap.Id)
	body = map[string]any{"name": "Eggs", "dates": []string{"2028-04-16", "2027-03-28"}, "daysBefore": 7, "daysAfter": 1,
		"keywordIds": []int64{12, 4}, "phrases": []string{}, "colors": []string{}}
	e.expect(403, "PUT", path, e.plain.token, body, nil)
	body["id"] = uid.N(1)
	e.expect(400, "PUT", path, e.admin.token, body, nil)
	delete(body, "id")
	mine := api.OccasionWash{Strength: 400, Brightness: 60, Sharpness: 70, Reach: 60}
	body["wash"] = mine
	e.expect(200, "PUT", path, e.admin.token, body, &leap)
	delete(body, "wash")
	e.expect(200, "PUT", path, e.admin.token, body, &leap)
	var got api.Occasion
	e.expect(200, "GET", path, e.plain.token, nil, &got)
	if got.Name != "Eggs" || got.Month != nil || got.Day != nil || got.Dates == nil || len(*got.Dates) != 2 ||
		(*got.Dates)[0].Format(time.DateOnly) != "2027-03-28" || len(got.KeywordIds) != 2 || got.KeywordIds[0] != 4 {
		t.Fatalf("dates oldest first: %+v", got)
	}
	if got.Wash != mine || leap.Wash != mine {
		t.Fatalf("a replace writes the wash, and one without it keeps it: %+v %+v", got.Wash, leap.Wash)
	}
	e.expect(404, "PUT", "/occasions/"+itoa(uid.N(999)), e.admin.token, body, nil)
	e.expect(403, "DELETE", path, e.plain.token, nil, nil)
	e.expect(204, "DELETE", path, e.admin.token, nil, nil)
	e.expect(404, "GET", path, e.plain.token, nil, nil)
}

// An occasion turned off is gone from every viewer's reads and stays whole
// in the admin's, and turned on again it is back as it was.
func TestInactiveOccasion(t *testing.T) {
	e := newEnv(t)
	c := e.catalog()
	must(t, e.svc.Items.Repo().SetKeywords(c.r, []int64{207317}))
	christmas := "/occasions/" + christmasID
	var before api.Occasion
	e.expect(200, "GET", christmas, e.admin.token, nil, &before)
	body := map[string]any{"name": before.Name, "month": 12, "day": 25, "daysBefore": before.DaysBefore, "daysAfter": before.DaysAfter,
		"keywordIds": before.KeywordIds, "active": false}
	var off api.Occasion
	e.expect(200, "PUT", christmas, e.admin.token, body, &off)
	if off.Active || len(off.Phrases) != 50 || off.Colors == nil {
		t.Fatalf("turned off, the rest kept: %+v", off)
	}
	season := "/profiles/" + itoa(e.plain.account.ID) + "/occasions?date=2026-12-20"
	seen := func(token string) (inList, inSeason bool, items int) {
		t.Helper()
		var page api.OccasionPage
		e.expect(200, "GET", "/occasions?limit=100", token, nil, &page)
		for _, o := range page.Items {
			inList = inList || o.Id.String() == christmasID
		}
		var active api.ActiveOccasionList
		e.expect(200, "GET", season, e.plain.token, nil, &active)
		inSeason = len(active.Items) > 0
		var ip api.ItemPage
		e.expect(200, "GET", "/items?occasionId="+christmasID, token, nil, &ip)
		e.expect(200, "GET", "/items?sort=daily&occasionId="+christmasID, token, nil, &ip)
		return inList, inSeason, len(ip.Items)
	}
	if inList, inSeason, items := seen(e.plain.token); inList || inSeason || items != 0 {
		t.Fatalf("a viewer sees it: %v %v %d", inList, inSeason, items)
	}
	e.expect(404, "GET", christmas, e.plain.token, nil, nil)
	var got api.Occasion
	e.expect(200, "GET", christmas, e.admin.token, nil, &got)
	if inList, _, _ := seen(e.admin.token); !inList || got.Active {
		t.Fatalf("the admin lists it, off: %+v", got)
	}
	var mp api.OccasionMemberPage
	e.expect(200, "GET", christmas+"/members", e.admin.token, nil, &mp)
	if len(mp.Items) != 1 {
		t.Fatalf("its members are the admin's to edit: %+v", mp)
	}
	delete(body, "active")
	e.expect(200, "PUT", christmas, e.admin.token, body, &got)
	if got.Active {
		t.Fatal("a replace without active keeps it")
	}
	body["active"] = true
	e.expect(200, "PUT", christmas, e.admin.token, body, &got)
	got.ModifiedAt, got.ModifiedBy = before.ModifiedAt, before.ModifiedBy
	if !reflect.DeepEqual(got, before) {
		t.Fatalf("back as it was\n%+v\nwas\n%+v", got, before)
	}
	if inList, inSeason, items := seen(e.plain.token); !inList || !inSeason || items != 1 {
		t.Fatalf("a viewer sees it again: %v %v %d", inList, inSeason, items)
	}
}

func TestOccasionMembersAndSeason(t *testing.T) {
	e := newEnv(t)
	c := e.catalog()
	must(t, e.svc.Items.Repo().SetKeywords(c.r, []int64{207317}))
	must(t, e.svc.Items.Repo().SetKeywords(c.adultShow, []int64{207317}))
	must(t, e.svc.Items.Repo().SetKeywords(c.adultEp, []int64{207317}))
	christmas := "/occasions/" + christmasID
	members := christmas + "/members"

	e.expect(403, "GET", members, e.plain.token, nil, nil)
	e.expect(403, "PUT", members+"/"+itoa(c.g), e.plain.token, nil, nil)
	e.expect(403, "DELETE", members+"/"+itoa(c.r), e.plain.token, nil, nil)
	e.expect(204, "PUT", members+"/"+itoa(c.g), e.admin.token, nil, nil)
	e.expect(400, "PUT", members+"/"+itoa(c.kidEp), e.admin.token, nil, nil)
	e.expect(404, "PUT", members+"/"+itoa(uid.N(999)), e.admin.token, nil, nil)
	e.expect(404, "PUT", "/occasions/"+itoa(uid.N(999))+"/members/"+itoa(c.g), e.admin.token, nil, nil)
	var mp api.OccasionMemberPage
	e.expect(200, "GET", members, e.admin.token, nil, &mp)
	via := map[uid.ID]api.OccasionMemberVia{}
	for _, m := range mp.Items {
		via[m.Item.Id] = m.Via
	}
	if len(via) != 3 || via[c.g] != api.OccasionMemberViaAdded || via[c.r] != api.OccasionMemberViaKeyword || via[c.adultShow] != api.OccasionMemberViaKeyword {
		t.Fatalf("every member, with how it got there: %+v", via)
	}
	e.expect(200, "GET", members+"?limit=1", e.admin.token, nil, &mp)
	if len(mp.Items) != 1 || mp.NextOffset == nil {
		t.Fatalf("paged: %+v", mp)
	}
	e.expect(204, "DELETE", members+"/"+itoa(c.adultShow), e.admin.token, nil, nil)

	var items api.ItemPage
	e.expect(200, "GET", "/items?occasionId="+christmasID, e.plain.token, nil, &items)
	if got := ids(items.Items); len(got) != 2 || !got[c.g] || !got[c.r] {
		t.Fatalf("listItems by occasion: %v", got)
	}
	cid, err := uid.Parse(christmasID)
	must(t, err)
	want, err := e.svc.Items.Repo().List(item.Filter{OccasionID: &cid, Catalog: true, Daily: time.Now().UTC(), Limit: 1})
	must(t, err)
	e.expect(200, "GET", "/items?sort=daily&limit=1&occasionId="+christmasID, e.plain.token, nil, &items)
	if len(items.Items) != 1 || items.Items[0].Id != want[0].ID || items.NextOffset == nil {
		t.Fatalf("today's order, before the page: %+v", items)
	}
	e.expect(400, "GET", "/items?sort=daily", e.plain.token, nil, nil)
	inSeason := "/profiles/" + itoa(e.plain.account.ID) + "/occasions?date=2026-12-20"
	var active api.ActiveOccasionList
	e.expect(200, "GET", inSeason, e.plain.token, nil, &active)
	if len(active.Items) != 1 || active.Items[0].Name != "Christmas" || active.Items[0].AnchorDate.Format("2006-01-02") != "2026-12-25" ||
		active.Items[0].FirstDate.Format("2006-01-02") != "2026-11-25" || active.Items[0].LastDate.Format("2006-01-02") != "2026-12-30" ||
		active.Items[0].Wash != (api.OccasionWash{Strength: 200, Brightness: 15, Sharpness: 0, Reach: 100}) {
		t.Fatalf("%+v", active)
	}
	e.expect(400, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/occasions", e.plain.token, nil, nil)
	e.expect(400, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/occasions?date=2026-13-01", e.plain.token, nil, nil)
	e.expect(200, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/occasions?date=2026-07-04", e.plain.token, nil, &active)
	if len(active.Items) != 0 {
		t.Fatalf("out of season: %+v", active)
	}

	me := "/profiles/" + itoa(e.plain.account.ID)
	e.expect(200, "PUT", me+"/preferences", e.plain.token, map[string]any{"hideKidsContent": true}, nil)
	e.expect(200, "GET", "/items?occasionId="+christmasID, e.plain.token, nil, &items)
	if got := ids(items.Items); len(got) != 1 || !got[c.r] {
		t.Fatalf("an adult hiding kids' content lists no G film: %v", got)
	}
	e.expect(200, "PUT", me+"/preferences", e.plain.token, map[string]any{"hideKidsContent": false}, nil)

	k := e.kid(e.plain, "Kid") // PG and TV-Y7
	if st, raw := e.unlock(e.plain, k.Id, ""); st != 204 {
		t.Fatalf("%d %s", st, raw)
	}
	kidSeason := "/profiles/" + itoa(k.Id) + "/occasions?date=2026-12-20"
	e.expect(200, "GET", "/items?occasionId="+christmasID, e.plain.token, nil, &items)
	if got := ids(items.Items); len(got) != 1 || !got[c.g] {
		t.Fatalf("a kid lists only the members they see: %v", got)
	}
	e.expect(200, "GET", kidSeason, e.plain.token, nil, &active)
	if len(active.Items) != 1 {
		t.Fatalf("%+v", active)
	}
	e.expect(403, "PUT", members+"/"+itoa(c.g), e.plain.token, nil, nil)
	// Without the G film the kid sees no member, and no occasion.
	must(t, e.svc.Occasions.Repo().RemoveMember(cid, c.g))
	e.expect(200, "GET", kidSeason, e.plain.token, nil, &active)
	if len(active.Items) != 0 {
		t.Fatalf("a kid sees an occasion only with a member they see: %+v", active)
	}
}
