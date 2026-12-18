# Rabbit Ears Memory
Standing rules for work that spans the server and the client repositories
(e.g. `rabbit-ears-apple`, `rabbit-ears-android`, `rabbit-ears-roku`).

------------------------------------------------------------------------
## General Memory
- Release a new server version with API changes before you release a
  client change which depends upon them.
- A feature or bug raised for any one client is applied to, or fixed in, every
  other client it applies to; there is no preferred reference client.
- Attempt to achieve a reasonable level of parity among clients.
  - Some level of UX divergence is expected due to target platform semantics.
  - Clients for personal devices vs those for TV devices may have further
    divergence due to HCI factors (use of a remote control naturally leads to a
    more restrictive design language).

------------------------------------------------------------------------
## People Visibility
Client code reads another person, a person's name, or a person id only through
the active profile's `account_visible` pairs, as
[profile-visibility.md](profile-visibility.md) requires.
- Clients with a local database read people only from the views that filter by
  `account_visible`; only the sync writer touches the tables beneath them, and
  a test in each client fails on any other reference.
- A new table or column that holds a person or a person id joins that filter
  before any client reads it.
- A REST response names a person only to a profile that may see that person,
  with the placeholder id `00000000-0000-7000-8000-000000000000` where a
  required id is hidden. A household's replica holds every person some member
  may see; the client views narrow it to the active profile.

------------------------------------------------------------------------
## Full CRUD Exceptions
Every domain model has create, read-one, list, update and delete in the REST
API, except the models below, each for the operations named. Rows the server
writes itself (from a scan, a probe, playback, a transcode, a task run, sync
bookkeeping or `account_visible` upkeep) need no REST CRUD.
- `api_key`: no update; rotate replaces its secret.
- `device`: no create; sign-in, join and a TV link create it.
- `device_link`: the TV sign-in handshake; create, poll, approve, deny, list
  and delete only.
- `join_code`: no update.
- `log_entry`: list and download only; clients report errors in batches.
- `password_reset`: create and redeem only.
- `account_identity`: list and delete only; single sign-on creates it.
- `friend_request`, `profile_offer`: create, list, accept and delete only.
- `friendship`: list and delete only; accepting a friend request creates it.
- `household_member`: put and delete only; accepting a profile offer and
  adding an adult or kid to a household also create it.
- `favorite`: no update. `account_allow`, `occasion_item`: list, put and
  delete only.
- `download`: no update.
- `extension`: create registers it with the extension, after
  `previewExtension`; update re-reads its manifest and takes no other input.
- `watch_together`: open, list, read-one, join, leave, and its state and
  readiness actions only.
- `play`: create only.
- `server_info`: the settings singleton; read and replace only.
- Rows written whole with their parent: `smart_list`, `smart_group` and
  `smart_condition` (playlist rules), `credit`, `item_metadata`, `home_row`
  (profile preferences), `station_day`, `station_time`, and the `occasion_*`
  rows.


------------------------------------------------------------------------
*End of Rabbit Ears Memory*
