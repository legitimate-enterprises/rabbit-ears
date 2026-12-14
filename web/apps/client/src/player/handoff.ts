// Handoff: a title still playing on another device of the profile is asked about before it plays
// here, and a player whose session another device took says where it went.
import { ok, type Api, type Schemas } from "@rabbit-ears/core";

export type Session = Schemas["PlaybackSession"];
export type Handoff = "move" | "together";

/** The profile's session on itemId on another device, if one is playing now. */
export const elsewhere = (api: Api, itemId: string): Promise<Session | undefined> =>
  ok(api.GET("/playback/sessions", { params: { query: { itemId } } })).then(
    (p) => p.items.find((s) => !s.thisDevice),
    // A server that cannot say plays here without asking.
    () => undefined,
  );

/** Ends s where it plays; the answer holds the position to start here at. */
export const moveHere = (api: Api, s: Session) =>
  ok(api.POST("/playback/sessions/{sessionId}/move", { params: { path: { sessionId: s.id } } }));

/** The device that took the session with Move here; undefined when none did. */
export const movedTo = (api: Api, sessionId: string) =>
  ok(api.GET("/playback/sessions/{sessionId}", { params: { path: { sessionId } } })).then(
    (s) => s.movedToDeviceName,
    () => undefined,
  );
