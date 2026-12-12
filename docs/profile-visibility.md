# Cross-household profile visibility
Cross-household profile visibility should be treated as a sensitive topic and
warrants additional effort to ensure that no profile is visible to another when
there has not been an explicit choice by both users for them and/or other
household members to see each other. This is a strict rule.

Here we document the basic system rules with a simple example and then explain
sharing and visibility through different scenarios. Each scenario should be
interpreted independently as an additive case on top of the baseline.

------------------------------------------------------------------------
## Example baseline scenario
- Consider a single Rabbit Ears server.
- Assume the server has households A, B, and C.
- Assume an adult profile named Alice who is a member of household A.
- Assume an adult profile named Bob who is a member of household B.
- Assume an adult profile named Charlie who is a member of household C.

------------------------------------------------------------------------
## Baseline rules
- Alice never sees Bob, Charlie, or their households in a client UI.
- Alice never sees other members of B or C anywhere in a client UI.
- Bob never sees Alice, Charlie, or their households in a client UI.
- Bob never sees other members of A or C anywhere in a client UI.
- Charlie never sees Alice, Bob, or their households in a client UI.
- Charlie never sees other members of A or B anywhere in a client UI.
- These rules apply to all accounts (member, owner, admin) when using any client
  interface.
- These visibility rules do not apply to the admin interface, which by
  definition is only accessible to admins who have full server access.
- Using a client interface as an admin does not grant an exception to any of
  these client UI visibility rules.

------------------------------------------------------------------------
## Scenario: household membership
Alice offers her account to be shared to B.
- Alice must do this knowing Bob's email address, because neither B nor Bob may
  have been made known to her by this point.
- Alice and the other adults of A see the pending offer on their household
  preferences views, whether or not the email address she used corresponds to a
  valid profile on the server.
- Bob sees the pending offer on his household preferences view.
- If declined, the offer disappears from Bob's household preferences view, and
  remains on the views of A's adults until withdrawn or expired.
- If accepted, the offer disappears from both views and Alice becomes a member
  of B.
  - Alice will appear in the "Who's Watching" profile selection on devices
    linked to accounts belonging to B.
  - Members of B will then be able to discover/see Alice, share things with her,
    Watch Together with her, etc.
  - Still, other members of A do not see Bob.
  - Still, other members of A do not see B nor the other members of B.

------------------------------------------------------------------------
## Scenario: friendship
Alice requests to become friends with Charlie.
- Alice sees the pending friend request on her friends preferences view.
- Charlie sees the pending friend request on his friends preferences view.
- If declined, the request disappears from Charlie's views but remains on
  Alice's until withdrawn or expired.
- If accepted, Alice and Charlie become friends.
  - Alice and Charlie can now Watch Together, share playlists, etc.
  - Alice sees the name of Charlie's household, and Charlie sees hers, but
    neither sees the other's household members.
  - Still, other members of A do not see Charlie.
  - Still, other members of C do not see Alice.
  - Still, no one in A or C sees Bob.
  - Still, no one in B sees anyone from A or C.


------------------------------------------------------------------------
*End of Cross-household profile visibility*
