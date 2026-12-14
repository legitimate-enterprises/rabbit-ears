// The rule model of smart playlists and station content: and/or groups of conditions over the
// fields the server's catalog gives each kind, how a draft is checked before it is sent, and how
// the server's field errors find their rows.
import { ApiError, type Schemas } from "./api";

export type Rules = Schemas["SmartRules"];
export type Condition = Schemas["SmartCondition"];
export type RuleField = Schemas["SmartField"];
export type Operator = Schemas["SmartOperator"];
export type Match = Schemas["SmartMatch"];
export type RulesKind = Schemas["PlaylistKind"];
export type FieldType = "text" | "number" | "bool";

export const OPERATORS: Record<FieldType, [Operator, string][]> = {
  text: [
    ["is", "is"],
    ["isNot", "is not"],
    ["contains", "contains"],
    ["notContains", "does not contain"],
    ["startsWith", "starts with"],
    ["endsWith", "ends with"],
  ],
  number: [
    ["is", "="],
    ["isNot", "≠"],
    ["lt", "less than"],
    ["le", "at most"],
    ["gt", "more than"],
    ["ge", "at least"],
  ],
  bool: [
    ["isTrue", "Yes"],
    ["isFalse", "No"],
  ],
};

export const AGO = "days ago";

export const FIELDS: Record<RuleField, { label: string; type: FieldType; unit?: string }> = {
  title: { label: "Title", type: "text" },
  show: { label: "Show", type: "text" },
  season: { label: "Season", type: "number", unit: "season" },
  episode: { label: "Episode", type: "number", unit: "episode" },
  artist: { label: "Artist", type: "text" },
  album: { label: "Album", type: "text" },
  channel: { label: "Channel", type: "text" },
  year: { label: "Year", type: "number" },
  runtime: { label: "Runtime", type: "number", unit: "min" },
  duration: { label: "Duration", type: "number", unit: "s" },
  contentRating: { label: "Content rating", type: "text" },
  genre: { label: "Genre", type: "text" },
  cast: { label: "Cast", type: "text" },
  director: { label: "Director", type: "text" },
  hdr: { label: "HDR", type: "bool" },
  uhd: { label: "4K", type: "bool" },
  explicit: { label: "Explicit", type: "bool" },
  lossless: { label: "Lossless", type: "bool" },
  watched: { label: "Watched", type: "bool" },
  playCount: { label: "Plays", type: "number" },
  favorite: { label: "Favorite", type: "bool" },
  added: { label: "Added", type: "number", unit: AGO },
  released: { label: "Released", type: "number", unit: AGO },
  published: { label: "Published", type: "number", unit: AGO },
  lastPlayed: { label: "Last played", type: "number", unit: AGO },
  favorited: { label: "Favorited", type: "number", unit: AGO },
};

const OWN: RuleField[] = ["watched", "playCount", "favorite"];
/** Fields about the owner's own use, which a list shared with others reads as the owner's. */
export const PERSONAL: RuleField[] = [...OWN, "lastPlayed", "favorited"];

/** The fields each kind of list may use, in the order they are offered. */
export const CATALOG: Record<RulesKind, RuleField[]> = {
  movies: [
    "title",
    "year",
    "runtime",
    "contentRating",
    "genre",
    "cast",
    "director",
    "hdr",
    "uhd",
    ...OWN,
  ],
  tv: [
    "title",
    "show",
    "season",
    "episode",
    "year",
    "runtime",
    "contentRating",
    "genre",
    "cast",
    "hdr",
    "uhd",
    ...OWN,
  ],
  music: [
    "title",
    "artist",
    "album",
    "year",
    "genre",
    "duration",
    "explicit",
    "lossless",
    "playCount",
    "favorite",
    "added",
    "released",
    "lastPlayed",
    "favorited",
  ],
  youtube: [
    "title",
    "channel",
    "duration",
    ...OWN,
    "added",
    "published",
    "lastPlayed",
    "favorited",
  ],
};

export const KINDS: [RulesKind, string][] = [
  ["movies", "Movies"],
  ["tv", "TV"],
  ["music", "Music"],
  ["youtube", "YouTube"],
];

export const MAX_GROUPS = 20;
export const MAX_CONDITIONS = 50;
export const MAX_LIMIT = 1000;
export const MAX_PLAY_DAYS = 3650;

export interface RuleRow {
  field: RuleField;
  operator: Operator;
  value: string;
  /** What the last check or the server said was wrong with this row. */
  error?: string;
}
export interface RuleGroup {
  match: Match;
  rows: RuleRow[];
}
/** The editor's whole state. limit and playDays are the text of their inputs. */
export interface RuleState {
  match: Match;
  groups: RuleGroup[];
  order: { field?: RuleField; descending: boolean };
  limit: string;
  playDays: string;
}
export interface Draft {
  name: string;
  kind: RulesKind;
  rules: Rules;
}

export const blankRow = (kind: RulesKind): RuleRow => {
  const field = CATALOG[kind][0];
  return { field, operator: OPERATORS[FIELDS[field].type][0][0], value: "" };
};

/** A new list's state: one group of one blank condition. */
export const newState = (kind: RulesKind): RuleState => ({
  match: "all",
  groups: [{ match: "all", rows: [blankRow(kind)] }],
  order: { descending: false },
  limit: "",
  playDays: "",
});

/** The state that edits rules the server holds; an order it holds is sent back as read. */
export const stateOf = (rules: Rules): RuleState => ({
  match: rules.match,
  groups: rules.groups.map((g) => ({
    match: g.match,
    rows: g.conditions.map((c) => ({
      field: c.field,
      operator: c.operator,
      value: c.text ?? (c.number === undefined ? "" : String(c.number)),
    })),
  })),
  order: { field: rules.order?.field, descending: !!rules.order?.descending },
  limit: rules.order?.limit === undefined ? "" : String(rules.order.limit),
  playDays: rules.order?.playDays === undefined ? "" : String(rules.order.playDays),
});

/** The state after the kind changes: a row whose field the kind lacks is replaced by a blank one. */
export const changeKind = (s: RuleState, kind: RulesKind): RuleState => ({
  ...s,
  groups: s.groups.map((g) => ({
    ...g,
    rows: g.rows.map((r) => (CATALOG[kind].includes(r.field) ? r : blankRow(kind))),
  })),
  order:
    s.order.field && !CATALOG[kind].includes(s.order.field)
      ? { ...s.order, field: undefined }
      : s.order,
});

/** The row after its field changes: its operator starts over, its value only when the type differs. */
export const changeField = (r: RuleRow, field: RuleField): RuleRow => ({
  field,
  operator: OPERATORS[FIELDS[field].type][0][0],
  value: FIELDS[field].type === FIELDS[r.field].type ? r.value : "",
  error: r.error,
});

export const conditionCount = (s: RuleState) => s.groups.reduce((n, g) => n + g.rows.length, 0);

/** Whether a field of the owner's own use appears, which a note on the sheet explains. */
export const usesPersonal = (s: RuleState) =>
  s.groups.some((g) => g.rows.some((r) => PERSONAL.includes(r.field)));

/** The message for a row that would be refused, or undefined. */
export function checkRow(r: RuleRow): string | undefined {
  const t = FIELDS[r.field].type;
  if (t === "text" && !r.value.trim()) return "Enter a value.";
  if (t === "number" && !/^-?\d+$/.test(r.value.trim())) return "Enter a whole number.";
}

/** A blank, or a whole number from 1 to max; the message when it is neither. */
export function bounded(v: string, max: number): string | undefined {
  const t = v.trim();
  if (t && !(/^\d+$/.test(t) && Number(t) >= 1 && Number(t) <= max))
    return `Enter a whole number from 1 to ${max}, or leave it blank.`;
}

/** What stops a draft from being sent: a row's message sits on its row, the rest beside. */
export function validate(
  s: RuleState,
  name?: string,
): { state: RuleState; nameError?: string; orderError?: string; ok: boolean } {
  const nameError = name !== undefined && !name.trim() ? "Enter a name." : undefined;
  const orderError = bounded(s.limit, MAX_LIMIT) ?? bounded(s.playDays, MAX_PLAY_DAYS);
  let bad = !!nameError || !!orderError;
  const groups = s.groups.map((g) => ({
    ...g,
    rows: g.rows.map((r) => {
      const error = checkRow(r);
      bad ||= !!error;
      return { ...r, error };
    }),
  }));
  return { state: { ...s, groups }, nameError, orderError, ok: !bad };
}

const condition = (r: RuleRow): Condition => {
  const t = FIELDS[r.field].type;
  const c: Condition = { field: r.field, operator: r.operator };
  if (t === "text") c.text = r.value.trim();
  if (t === "number") c.number = Number(r.value.trim());
  return c;
};

/** The rules as the API takes them; a single group's own match is the whole match. */
export const toRules = (s: RuleState): Rules => ({
  match: s.groups.length === 1 ? "all" : s.match,
  groups: s.groups.map((g) => ({ match: g.match, conditions: g.rows.map(condition) })),
  order: {
    ...(s.order.field ? { field: s.order.field } : {}),
    descending: !!s.order.field && !!s.order.descending,
    ...(s.limit.trim() ? { limit: Number(s.limit.trim()) } : {}),
    ...(s.playDays.trim() ? { playDays: Number(s.playDays.trim()) } : {}),
  },
});

/**
 * Where the server's refusal shows: a field such as groups.0.conditions.2.text under that row,
 * order.* under the order, anything else (or a failure without fields) in general.
 */
export function placeErrors(
  s: RuleState,
  x: Error,
): { state: RuleState; orderError?: string; general?: string } {
  const rest: string[] = [];
  let orderError: string | undefined;
  const groups = s.groups.map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r })) }));
  for (const f of x instanceof ApiError ? x.fields : []) {
    const at = /^groups\.(\d+)\.conditions\.(\d+)\b/.exec(f.field);
    const r = at && groups[Number(at[1])]?.rows[Number(at[2])];
    if (r) r.error = f.message;
    else if (f.field.startsWith("order.")) orderError = f.message;
    else rest.push(`${f.field}: ${f.message}`);
  }
  if (!(x instanceof ApiError) || !x.fields.length) rest.push(x.message);
  return { state: { ...s, groups }, orderError, general: rest.join("; ") || undefined };
}

/**
 * Makes a list, then gives it rules; a list whose rules fail is deleted again, so the editor
 * stays open on nothing half made.
 */
export async function createSmart<T extends { id: string }>(
  make: () => Promise<T>,
  rules: (id: string) => Promise<unknown>,
  remove: (id: string) => Promise<unknown>,
): Promise<T> {
  const made = await make();
  try {
    await rules(made.id);
  } catch (x) {
    await remove(made.id).catch(() => {});
    throw x;
  }
  return made;
}
