-- Extensions: other programs that register with the server. Each holds the
-- scoped API key and the webhook the server made for it, both managed
-- through the extension alone. proxy_secret is stored in the clear, since
-- the server sends it with every proxied request.
CREATE TABLE extension (
  id BLOB NOT NULL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 1 AND 32),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  version TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 50),
  base_url TEXT NOT NULL CHECK (length(base_url) > 0),
  server_url TEXT NOT NULL CHECK (length(server_url) > 0),
  proxy_secret TEXT NOT NULL,
  entry TEXT NOT NULL DEFAULT '',
  api_key_id BLOB NOT NULL UNIQUE REFERENCES api_key(id),
  webhook_id BLOB NOT NULL UNIQUE REFERENCES webhook(id),
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  created_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  modified_by BLOB REFERENCES account(id) ON DELETE SET NULL
);

-- An extension's sidebar entries, in order.
CREATE TABLE extension_nav (
  extension_id BLOB NOT NULL REFERENCES extension(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (extension_id, position)
);
