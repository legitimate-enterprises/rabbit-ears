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
- The server sends a person or a person id only to a profile that may see that
  person, and the placeholder id `00000000-0000-7000-8000-000000000000` where a
  required id is hidden.

------------------------------------------------------------------------
## Full CRUD Exceptions
Every domain model has create, read-one, list, update and delete in the REST
API. Only the models below are excepted, each for the operations named. A row
the server writes from a scan or a probe is not an exception.
- `api_key`: no update; rotate replaces its secret.
- `device`: no create; sign-in, join and a TV link create it.
- `device_link`: the TV sign-in handshake; create, poll, approve, deny, list
  and delete only.
- `join_code`: no update.
- `log_entry`: append-only; create, read-one and list only.
- `password_reset`: create and redeem only.
- Membership rows that hold only their two keys (`favorite`,
  `account_allow`, `occasion_item`, `friendship`, `household_member`): no
  update.


------------------------------------------------------------------------
*End of Rabbit Ears Memory*
