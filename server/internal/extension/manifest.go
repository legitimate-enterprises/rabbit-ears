// Package extension reads and validates the manifests that extensions serve.
package extension

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

// maxBody is the largest manifest Fetch accepts, in bytes.
const maxBody = 1 << 20

var (
	idPattern      = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	navPathPattern = regexp.MustCompile(`^[a-z0-9-]+(/[a-z0-9-]+)*$`)
	entrySegment   = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
)

// Manifest is version 1 of what an extension serves at /manifest.json.
// Unknown fields are ignored.
type Manifest struct {
	Manifest    int      `json:"manifest"`
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Version     string   `json:"version"`
	Description string   `json:"description"`
	Register    string   `json:"register"`
	Webhook     string   `json:"webhook"`
	Operations  []string `json:"operations"`
	Events      []string `json:"events"`
	Admin       *Admin   `json:"admin"`
}

// Admin is an extension's page in the admin app.
type Admin struct {
	Entry string `json:"entry"`
	Nav   []Nav  `json:"nav"`
}

// Nav is a sidebar entry that opens Path under the extension's page.
type Nav struct {
	Title string `json:"title"`
	Path  string `json:"path"`
}

// Invalid names the manifest field that failed validation, as a JSON path
// such as "admin.nav[0].path".
type Invalid struct{ Field string }

func (e *Invalid) Error() string { return "invalid manifest: " + e.Field }

// Fetch reads {baseURL}/manifest.json and returns the manifest with the hex
// SHA-256 of the body it was parsed from. It does not validate.
func Fetch(ctx context.Context, client *http.Client, baseURL string) (*Manifest, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(baseURL, "/")+"/manifest.json", nil)
	if err != nil {
		return nil, "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, "", fmt.Errorf("manifest: status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil {
		return nil, "", err
	}
	if len(body) > maxBody {
		return nil, "", fmt.Errorf("manifest: larger than %d bytes", maxBody)
	}
	var m Manifest
	if err := json.Unmarshal(body, &m); err != nil {
		return nil, "", fmt.Errorf("manifest: %w", err)
	}
	sum := sha256.Sum256(body)
	return &m, hex.EncodeToString(sum[:]), nil
}

// Validate checks the manifest against version 1's rules. kinds are the
// live event kinds an extension may ask for. Whether the operations exist is
// for the caller to report.
func (m *Manifest) Validate(kinds []string) error {
	switch {
	case m.Manifest != 1:
		return &Invalid{"manifest"}
	case !idPattern.MatchString(m.ID):
		return &Invalid{"id"}
	case !within(m.Name, 1, 100):
		return &Invalid{"name"}
	case !within(m.Version, 1, 50):
		return &Invalid{"version"}
	case !within(m.Description, 0, 500):
		return &Invalid{"description"}
	case !isPath(m.Register):
		return &Invalid{"register"}
	case !isPath(m.Webhook):
		return &Invalid{"webhook"}
	}
	if i := firstDuplicate(m.Operations); i >= 0 {
		return &Invalid{"operations[" + strconv.Itoa(i) + "]"}
	}
	if i := firstDuplicate(m.Events); i >= 0 {
		return &Invalid{"events[" + strconv.Itoa(i) + "]"}
	}
	for i, k := range m.Events {
		if !slices.Contains(kinds, k) {
			return &Invalid{"events[" + strconv.Itoa(i) + "]"}
		}
	}
	return m.Admin.validate()
}

func (a *Admin) validate() error {
	if a == nil {
		return nil
	}
	if !isEntry(a.Entry) {
		return &Invalid{"admin.entry"}
	}
	if len(a.Nav) < 1 || len(a.Nav) > 10 {
		return &Invalid{"admin.nav"}
	}
	for i, n := range a.Nav {
		at := "admin.nav[" + strconv.Itoa(i) + "]."
		switch {
		case !within(n.Title, 1, 40):
			return &Invalid{at + "title"}
		case !navPathPattern.MatchString(n.Path):
			return &Invalid{at + "path"}
		}
	}
	return nil
}

func within(s string, min, max int) bool {
	n := utf8.RuneCountInString(s)
	return n >= min && n <= max
}

// isEntry reports a relative path of plain segments, none of them "." or
// "..", which the admin imports under the proxy's /ui/ as it is written.
func isEntry(s string) bool {
	if strings.Contains(s, "..") {
		return false
	}
	for seg := range strings.SplitSeq(s, "/") {
		if seg == "." || !entrySegment.MatchString(seg) {
			return false
		}
	}
	return true
}

func isPath(s string) bool { return strings.HasPrefix(s, "/") && !strings.Contains(s, "..") }

// firstDuplicate returns the index of the first entry that repeats an
// earlier one, or -1.
func firstDuplicate(list []string) int {
	seen := make(map[string]bool, len(list))
	for i, s := range list {
		if seen[s] {
			return i
		}
		seen[s] = true
	}
	return -1
}
