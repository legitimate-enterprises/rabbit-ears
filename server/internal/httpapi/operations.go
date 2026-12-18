package httpapi

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"strings"

	"github.com/getkin/kin-openapi/openapi3"

	"github.com/rabbitears-media/server/server/api"
)

// grantable maps operationId to every operation a scoped key may be granted:
// one that takes a token as a device and is not marked noAPIKey.
func grantable(doc *openapi3.T) map[string]api.Operation {
	out := map[string]api.Operation{}
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			security := doc.Security
			if op.Security != nil {
				security = *op.Security
			}
			i := slices.IndexFunc(security, func(req openapi3.SecurityRequirement) bool { _, ok := req["device"]; return ok })
			id := op.OperationID
			if i < 0 || op.Extensions[noAPIKey] == true || id == "" {
				continue
			}
			out[id] = api.Operation{OperationId: id, Method: method, Path: path, Summary: op.Summary,
				Admin: slices.Contains(security[i]["device"], adminScope)}
		}
	}
	return out
}

// ListOperations lists what a scoped key may be granted, by path then method.
func (s *Server) ListOperations(context.Context, api.ListOperationsRequestObject) (api.ListOperationsResponseObject, error) {
	ops := slices.SortedFunc(maps.Values(grantable(s.guard.doc)), func(a, b api.Operation) int {
		return cmp.Or(strings.Compare(a.Path, b.Path), strings.Compare(a.Method, b.Method))
	})
	return api.ListOperations200JSONResponse(ops), nil
}
