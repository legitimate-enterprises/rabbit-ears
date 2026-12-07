package httpapi_test

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"strings"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
)

// Me names the server's id and TLS key, the same as health's id and the key
// the server keeps, and never the private key.
func TestMeCarriesTheServerKey(t *testing.T) {
	e := newEnv(t)
	var h api.Health
	e.expect(200, "GET", "/health", "", nil, &h)
	var me api.Me
	raw := e.expect(200, "GET", "/me", e.admin.token, nil, &me)
	k := me.ServerKey
	if k == nil || h.ServerId == nil || k.ServerId != *h.ServerId {
		t.Fatalf("serverKey %+v, health id %v", k, h.ServerId)
	}
	b, _ := pem.Decode([]byte(k.Certificate))
	if b == nil || b.Type != "CERTIFICATE" {
		t.Fatalf("certificate %q", k.Certificate)
	}
	c, err := x509.ParseCertificate(b.Bytes)
	must(t, err)
	sum := sha256.Sum256(c.RawSubjectPublicKeyInfo)
	kept, err := e.svc.Server.Key()
	must(t, err)
	if k.SpkiSha256 != hex.EncodeToString(sum[:]) || k.SpkiSha256 != kept.SPKISHA256() || string(b.Bytes) != string(kept.Certificate) {
		t.Fatalf("pin %s, kept %s", k.SpkiSha256, kept.SPKISHA256())
	}
	if strings.Contains(string(raw), "PRIVATE") {
		t.Fatal("a private key in /me")
	}
}
