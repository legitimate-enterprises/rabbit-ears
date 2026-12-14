package service

import (
	"bytes"
	"crypto/hkdf"
	"crypto/sha256"
	"io/fs"
	"os"
	"regexp"
	"strings"
	"testing"
)

// The media cookie key is the TLS key put through HKDF under a label of its
// own: it is neither the TLS key's bytes nor what any other label derives.
func TestMediaCookieKeyIsItsOwnDerivation(t *testing.T) {
	tls := bytes.Repeat([]byte{0x5a}, 185)
	key, err := deriveMediaCookieKey(tls)
	if err != nil {
		t.Fatal(err)
	}
	if len(key) != sha256.Size || bytes.Contains(tls, key) {
		t.Fatalf("key %x is not a 32-byte derivation apart from the TLS key", key)
	}
	for _, info := range []string{"", "rabbit-ears", "rabbit-ears media cookie ", "tls"} {
		other, err := hkdf.Key(sha256.New, tls, nil, info, sha256.Size)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Equal(key, other) {
			t.Fatalf("label %q derives the media cookie key", info)
		}
	}
	again, _ := deriveMediaCookieKey(tls)
	if !bytes.Equal(key, again) {
		t.Fatal("derivation is not stable")
	}
}

// No other HKDF derivation in the server uses the media cookie's label.
func TestMediaCookieLabelIsUsedOnlyOnce(t *testing.T) {
	call := regexp.MustCompile(`hkdf\.Key\(`)
	uses := 0
	root := os.DirFS("../..")
	err := fs.WalkDir(root, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return err
		}
		src, err := fs.ReadFile(root, p)
		if err != nil {
			return err
		}
		uses += strings.Count(string(src), `"`+mediaCookieKeyInfo+`"`)
		if call.Match(src) && !strings.Contains(string(src), "mediaCookieKeyInfo") {
			t.Errorf("%s derives a key with HKDF; give it a label of its own and add it here", p)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if uses != 1 {
		t.Fatalf("label %q appears %d times in server code, want once", mediaCookieKeyInfo, uses)
	}
}
