package httpapi_test

import (
	"cmp"
	"slices"
	"testing"

	"github.com/rabbitears-media/server/server/api"
)

func TestListOperationsListsWhatAKeyMayBeGranted(t *testing.T) {
	e := newEnv(t)
	var ops []api.Operation
	e.expect(200, "GET", "/operations", e.admin.token, nil, &ops)
	by := map[string]api.Operation{}
	for _, o := range ops {
		by[o.OperationId] = o
	}
	for _, id := range []string{"listItems", "listLibraryFolders", "createPlaylist"} {
		if _, ok := by[id]; !ok {
			t.Errorf("%s missing", id)
		}
	}
	for _, id := range []string{"createApiKey", "listApiKeys", "listOperations", "getHealth"} {
		if _, ok := by[id]; ok {
			t.Errorf("%s listed", id)
		}
	}
	if o := by["listItems"]; o.Method != "GET" || o.Path != "/items" || o.Admin {
		t.Errorf("listItems: %+v", o)
	}
	if o := by["listLibraryFolders"]; !o.Admin || o.Method != "GET" {
		t.Errorf("listLibraryFolders: %+v", o)
	}
	if !slices.IsSortedFunc(ops, func(a, b api.Operation) int {
		return cmp.Or(cmp.Compare(a.Path, b.Path), cmp.Compare(a.Method, b.Method))
	}) {
		t.Error("not sorted by path then method")
	}
	e.expect(403, "GET", "/operations", e.plain.token, nil, nil)
	e.expect(403, "GET", "/operations", e.key("admin", nil).Secret, nil, nil)
}
