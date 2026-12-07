package serverinfo

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"math/big"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
)

// The certificate's validity; clients pin its key, so it never needs renewing.
var (
	notBefore = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
	notAfter  = time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC)
)

// newPrivateKey makes the key pair every server's certificate is made with.
func newPrivateKey() (crypto.Signer, error) { return ecdsa.GenerateKey(elliptic.P521(), rand.Reader) }

// Key is the server's TLS identity. The private key never leaves the server.
type Key struct {
	// Certificate is the self-signed certificate, DER.
	Certificate []byte
	// PrivateKey is PKCS #8 DER.
	PrivateKey []byte
}

func newKey() (*Key, error) {
	priv, err := newPrivateKey()
	if err != nil {
		return nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		return nil, err
	}
	tmpl := &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "Rabbit Ears"}, NotBefore: notBefore, NotAfter: notAfter,
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	cert, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, priv.Public(), priv)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, err
	}
	return &Key{Certificate: cert, PrivateKey: der}, nil
}

// Key returns the server's TLS key, made and kept the first time it is
// asked for; db.ErrNotFound before first run.
func (r *Repo) Key() (*Key, error) {
	var k Key
	if err := r.d.QueryRow(`SELECT tls_certificate, tls_key FROM server_info WHERE id = 1`).Scan(&k.Certificate, &k.PrivateKey); err != nil {
		return nil, db.Wrap(err)
	}
	if k.Certificate != nil {
		return &k, nil
	}
	made, err := newKey()
	if err != nil {
		return nil, err
	}
	// A concurrent first ask keeps whichever key was written first.
	if _, err := r.d.Exec(`UPDATE server_info SET tls_certificate = ?, tls_key = ? WHERE id = 1 AND tls_certificate IS NULL`,
		made.Certificate, made.PrivateKey); err != nil {
		return nil, db.Wrap(err)
	}
	return r.Key()
}

// TLS returns the certificate and private key to serve TLS with.
func (k *Key) TLS() (tls.Certificate, error) {
	priv, err := x509.ParsePKCS8PrivateKey(k.PrivateKey)
	if err != nil {
		return tls.Certificate{}, err
	}
	leaf, err := x509.ParseCertificate(k.Certificate)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{k.Certificate}, PrivateKey: priv, Leaf: leaf}, nil
}

// SPKISHA256 is the lowercase hex SHA-256 of the certificate's
// SubjectPublicKeyInfo, which clients pin.
func (k *Key) SPKISHA256() string {
	c, err := x509.ParseCertificate(k.Certificate)
	if err != nil {
		// The certificate was made by newKey; it always parses.
		panic(err)
	}
	sum := sha256.Sum256(c.RawSubjectPublicKeyInfo)
	return hex.EncodeToString(sum[:])
}

// PEM is the certificate alone, PEM encoded.
func (k *Key) PEM() string {
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: k.Certificate}))
}
