# Deprecations
This document explains what is deprecated, since when, and how it serves older
clients for backwards compatibility.

------------------------------------------------------------------------
## Rules
- The spec marks each entry `deprecated: true` and names its replacement in
  `x-deprecated-reason`. A test fails when the spec deprecates something this
  document does not list.
- A deprecated field or operation keeps working, derived from its replacement. A
  client built against any release at or after "Since" uses the replacement
  instead.
- The server cannot refuse an old client's REST calls, so nothing here is
  removed while a released client reads or calls it.
- As per SemVer, only a major version may remove surface or materially modify
  behavior.

------------------------------------------------------------------------
## API fields
Each is still sent on every response that carried it.

| Field                                            | Since  | Replacement                 | Value now                                               |
|--------------------------------------------------|--------|-----------------------------|---------------------------------------------------------|
| `Item.kidsContentOverride`                       | 0.41.0 | `Item.audience`             | Whether `audience` is `kids`; absent when `audience` is |
| `YouTubeChannel.forKids`                         | 0.41.0 | `YouTubeChannel.audience`   | Whether `audience` is `everyone` or `kids`              |
| `WatchTogether.joinBy`                           | 0.38.0 | None; nothing ends then     | Five minutes after it opened                            |
| `WatchTogether.joinMsLeft`                       | 0.38.0 | None                        | Milliseconds to `joinBy` while waiting, else 0          |
| `WatchTogetherMember.role` (`WatchTogetherRole`) | 0.38.0 | None; members have no roles | `host` for the earliest member, `guest` for every other |

------------------------------------------------------------------------
## API operations
Each still answers as before, and still replays from an offline queue.

| Operation                  | Since  | Replacement      | Effect now                                                                                                                                                            |
|----------------------------|--------|------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `setKidsContent`           | 0.41.0 | `setAudience`    | `true` marks the movie or show `kids`. `false` marks it `everyone` when its rating alone makes it kids' content (G, TV-Y, TV-Y7, TV-G), and clears the mark otherwise |
| `clearKidsContent`         | 0.41.0 | `clearAudience`  | Clears the mark                                                                                                                                                       |
| `setYouTubeChannelForKids` | 0.41.0 | `setAudience`    | `true` marks the channel `everyone`, and leaves one marked `kids` as it is. `false` clears the mark                                                                   |
| `setKidsContents`          | 0.41.0 | `setAudiences`   | Each movie or show as `setKidsContent`, each channel as `setYouTubeChannelForKids`                                                                                    |
| `listStations`             | 0.48.0 | `listStationsV3` | Each station as `listStationsV3` has it, with `ownerId` and `householdId` always                                                                                      |
| `getStation`               | 0.48.0 | `getStationV3`   | The station as `getStationV3` has it, with `ownerId` and `householdId` always                                                                                         |
| `getHome`                  | 0.48.0 | `getHomeV3`      | Home as `getHomeV3` has it, each station with `ownerId` and `householdId` always                                                                                      |

An old client cannot mark a channel `kids` or anything `adults`. The station
operations still name a station's owner and household to every profile that sees
the station, strangers to the owner among them.

------------------------------------------------------------------------
## Replica columns
Sync schema 1 still holds each, computed from its replacement. A write a client
makes to one locally is replaced by the server's value on the next sync.

| Column                 | Since  | Replacement                  | Value now                                                                                                                                                         |
|------------------------|--------|------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `item.kids_content`    | 0.41.0 | `item.audience`              | On a channel, 1 when `audience` is `everyone` or `kids`. On any other item, 1 when it is `kids` and 0 when it is `everyone` or `adults`. NULL where `audience` is |
| `station.account_id`   | 0.48.0 | `station.owner_id`           | `owner_id`, or `00000000-0000-7000-8000-000000000000` where it is NULL                                                                                            |
| `station.household_id` | 0.48.0 | `station.owner_household_id` | `owner_household_id`, or `00000000-0000-7000-8000-000000000000` where it is NULL                                                                                  |
| `playlist.account_id`  | 0.48.0 | `playlist.owner_id`          | `owner_id`, or `00000000-0000-7000-8000-000000000000` where it is NULL                                                                                            |

The replica's views read `item.audience`, so a local write to
`item.kids_content` changes what a profile sees only after that sync.


------------------------------------------------------------------------
*End of Deprecations*
