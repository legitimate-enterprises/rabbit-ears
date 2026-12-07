-- The server's TLS private key (PKCS #8 DER) and its self-signed certificate
-- (DER), made the first time they are asked for and never replaced: clients
-- pin the certificate's key.

ALTER TABLE server_info ADD COLUMN tls_key BLOB;
ALTER TABLE server_info ADD COLUMN tls_certificate BLOB;
