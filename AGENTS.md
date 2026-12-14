@./README.md
@./docs/profile-visibility.md
@./docs/memory.md

- `server/` and `web/` each own their ecosystem's tooling.
- Only write succinct comments where necessary to explain intent, invariants and
  side effects when those are non-obvious and cannot be easily inferred through
  analysis of the code.
- Server architecture is service-oriented: domain models, services, HTTP
  handlers in separate packages. Every domain model gets a migration, a
  repository, and full CRUD in the REST API by default (with some exceptions
  such as media creation and account/device setup and auth).
- Schema rules:
  - PKs are UUIDv7; `uid.ID` in Go, 16-byte BLOBs in SQLite, lowercase strings
    in the API.
  - Tables carry `created_at` and `modified_at` (Unix ms set in Go), except
    join and child tables, and `watch_state`, `playlist_progress` and
    `collection_progress`, which record a profile's progress as of the
    client's `changed_at`.
  - Unless the data wouldn't reasonably have a user-actor, tables carry FKs for
    `created_by` and `modified_by`.
  - Store temporal values as UTC instants; convert to local time in the view.
  - Model relationally; no JSON columns.
- SemVer for the server, API, and sync schema:
  - Major for breaks & drops, minor for adds, patch for fixes.
  - This is the `info.version` attribute.
  - Clients should expect to ignore new/unknown data.
  - When a new version needs to replace something, the original should stay but
    derived from the replacement, be marked `deprecated: true` (with an
    `x-deprecated-reason` in the spec) and listed in `docs/deprecations.md`.
- Don't assume or guess about the display or logic of a client, check it;
  particularly when it comes to a question of parity. If you're unsure, ask.
