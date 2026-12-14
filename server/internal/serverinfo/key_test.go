package serverinfo

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"path/filepath"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
)

func TestKeyCertificateIsItsOwnLongLivedCA(t *testing.T) {
	r := New(dbtest.Open(t))
	if err := r.Save("Den"); err != nil {
		t.Fatal(err)
	}
	k, err := r.Key()
	if err != nil {
		t.Fatal(err)
	}
	c, err := x509.ParseCertificate(k.Certificate)
	if err != nil {
		t.Fatal(err)
	}
	if c.Subject.CommonName != "Rabbit Ears" || !c.IsCA || !c.BasicConstraintsValid ||
		c.KeyUsage != x509.KeyUsageCertSign|x509.KeyUsageDigitalSignature {
		t.Fatalf("subject %q, CA %v/%v, usage %v", c.Subject.CommonName, c.IsCA, c.BasicConstraintsValid, c.KeyUsage)
	}
	if !c.NotBefore.Equal(notBefore) || !c.NotAfter.Equal(notAfter) {
		t.Fatalf("valid %v to %v", c.NotBefore, c.NotAfter)
	}
	if len(c.DNSNames)+len(c.IPAddresses)+len(c.URIs)+len(c.EmailAddresses) > 0 {
		t.Fatalf("names %v %v %v %v", c.DNSNames, c.IPAddresses, c.URIs, c.EmailAddresses)
	}
	if err := c.CheckSignatureFrom(c); err != nil {
		t.Fatal("not self-signed:", err)
	}
	sum := sha256.Sum256(c.RawSubjectPublicKeyInfo)
	if k.SPKISHA256() != hex.EncodeToString(sum[:]) {
		t.Fatal("pin is not the SubjectPublicKeyInfo's SHA-256")
	}
	b, rest := pem.Decode([]byte(k.PEM()))
	if b == nil || b.Type != "CERTIFICATE" || string(b.Bytes) != string(k.Certificate) || len(rest) != 0 {
		t.Fatal("PEM is not the certificate alone")
	}
	pair, err := k.TLS()
	if err != nil {
		t.Fatal(err)
	}
	if pair.Leaf == nil || !pair.Leaf.Equal(c) {
		t.Fatal("TLS pair serves another certificate")
	}
}

// open migrates path's database to the newest schema, as a server start does.
func open(t *testing.T, path string) *Repo {
	t.Helper()
	d, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	return New(d)
}

func TestKeyIsMadeOnceAndKeptAcrossUpgradeAndRestarts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	old, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateTo(old, 24); err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(`INSERT INTO server_info (id, name, created_at, modified_at) VALUES (1, 'Den', 0, 0)`); err != nil {
		t.Fatal(err)
	}
	_ = old.Close()

	r := open(t, path)
	first, err := r.Key()
	if err != nil {
		t.Fatal(err)
	}
	again, err := r.Key()
	if err != nil || string(again.Certificate) != string(first.Certificate) || string(again.PrivateKey) != string(first.PrivateKey) {
		t.Fatal("a second ask made another key", err)
	}
	if err := r.Update(&Info{Name: "Attic"}, nil); err != nil {
		t.Fatal(err)
	}
	restarted, err := open(t, path).Key()
	if err != nil || string(restarted.Certificate) != string(first.Certificate) || string(restarted.PrivateKey) != string(first.PrivateKey) {
		t.Fatal("a restart changed the key", err)
	}
}

func TestNoKeyBeforeFirstRun(t *testing.T) {
	if _, err := New(dbtest.Open(t)).Key(); !errors.Is(err, db.ErrNotFound) {
		t.Fatal(err)
	}
}
