import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  CATALOG,
  FIELDS,
  OPERATORS,
  blankRow,
  bounded,
  changeField,
  changeKind,
  checkRow,
  createSmart,
  newState,
  placeErrors,
  stateOf,
  toRules,
  usesPersonal,
  validate,
  type RuleState,
  type Rules,
} from "./rules";

const one = (s: RuleState, patch: Partial<RuleState["groups"][0]["rows"][0]>): RuleState => ({
  ...s,
  groups: [{ ...s.groups[0], rows: [{ ...s.groups[0].rows[0], ...patch }] }],
});

describe("catalog", () => {
  it("opens each kind on its first field with that type's first operator", () => {
    expect(blankRow("movies")).toEqual({ field: "title", operator: "is", value: "" });
    expect(blankRow("music")).toEqual({ field: "title", operator: "is", value: "" });
    expect(Object.keys(CATALOG).sort()).toEqual(["movies", "music", "tv", "youtube"]);
    for (const fields of Object.values(CATALOG))
      for (const f of fields) expect(FIELDS[f]).toBeTruthy();
  });

  it("gives text, number and yes/no fields their operators", () => {
    expect(OPERATORS.text.map(([, l]) => l)).toEqual([
      "is",
      "is not",
      "contains",
      "does not contain",
      "starts with",
      "ends with",
    ]);
    expect(OPERATORS.number.map(([, l]) => l)).toEqual([
      "=",
      "≠",
      "less than",
      "at most",
      "more than",
      "at least",
    ]);
    expect(OPERATORS.bool.map(([, l]) => l)).toEqual(["Yes", "No"]);
  });
});

describe("a row", () => {
  it("resets its operator on a field change and keeps a value only of the same type", () => {
    const text = { field: "title" as const, operator: "contains" as const, value: "Dune" };
    expect(changeField(text, "genre")).toMatchObject({ operator: "is", value: "Dune" });
    expect(changeField(text, "year")).toMatchObject({ operator: "is", value: "" });
    expect(changeField(text, "hdr")).toMatchObject({ operator: "isTrue", value: "" });
  });

  it("is refused for a blank text and a number that is not whole", () => {
    expect(checkRow({ field: "title", operator: "is", value: "  " })).toBe("Enter a value.");
    expect(checkRow({ field: "year", operator: "is", value: "19.5" })).toBe(
      "Enter a whole number.",
    );
    expect(checkRow({ field: "year", operator: "is", value: "-3" })).toBeUndefined();
    expect(checkRow({ field: "hdr", operator: "isTrue", value: "" })).toBeUndefined();
  });

  it("notes the owner's fields only while one is used", () => {
    const s = newState("movies");
    expect(usesPersonal(s)).toBe(false);
    expect(usesPersonal(one(s, { field: "watched", operator: "isTrue" }))).toBe(true);
    expect(usesPersonal(one(s, { field: "year" }))).toBe(false);
  });
});

describe("bounded", () => {
  it("allows a blank or a whole number from 1 to the bound", () => {
    expect(bounded("", 1000)).toBeUndefined();
    expect(bounded(" 1000 ", 1000)).toBeUndefined();
    for (const bad of ["0", "1001", "2.5", "-1", "ten"])
      expect(bounded(bad, 1000)).toBe("Enter a whole number from 1 to 1000, or leave it blank.");
  });
});

describe("validate", () => {
  it("refuses a blank name, a blank text, and an order cut out of bounds", () => {
    const v = validate({ ...one(newState("movies"), {}), limit: "5000" }, " ");
    expect(v.ok).toBe(false);
    expect(v.nameError).toBe("Enter a name.");
    expect(v.orderError).toMatch(/1 to 1000/);
    expect(v.state.groups[0].rows[0].error).toBe("Enter a value.");
  });

  it("checks the plays window against its own bound, after the limit", () => {
    const s = { ...one(newState("music"), { value: "x" }), playDays: "4000" };
    expect(validate(s).orderError).toMatch(/1 to 3650/);
    expect(validate({ ...s, playDays: "3650", limit: "9999" }).orderError).toMatch(/1 to 1000/);
  });

  it("passes a good draft, with no name asked for when there is none", () => {
    const v = validate(one(newState("movies"), { value: "Dune" }));
    expect(v).toMatchObject({ ok: true, nameError: undefined, orderError: undefined });
    expect(validate(one(newState("movies"), { value: "Dune" }), "Mine").ok).toBe(true);
  });
});

describe("toRules and stateOf", () => {
  it("sends text trimmed, numbers as numbers, and a bool as its operator alone", () => {
    const s: RuleState = {
      ...newState("movies"),
      groups: [
        {
          match: "any",
          rows: [
            { field: "title", operator: "contains", value: " Dune " },
            { field: "year", operator: "ge", value: "1999" },
            { field: "hdr", operator: "isTrue", value: "" },
          ],
        },
      ],
    };
    expect(toRules(s)).toEqual({
      match: "all",
      groups: [
        {
          match: "any",
          conditions: [
            { field: "title", operator: "contains", text: "Dune" },
            { field: "year", operator: "ge", number: 1999 },
            { field: "hdr", operator: "isTrue" },
          ],
        },
      ],
      order: { descending: false },
    });
  });

  it("uses the whole match once there are two groups", () => {
    const g = newState("movies").groups[0];
    expect(toRules({ ...newState("movies"), match: "any", groups: [g, g] }).match).toBe("any");
  });

  it("orders, cuts and windows plays as chosen; direction counts only with a field", () => {
    const base = { ...newState("music"), limit: " 25 ", playDays: "30" };
    expect(toRules({ ...base, order: { field: "playCount", descending: true } }).order).toEqual({
      field: "playCount",
      descending: true,
      limit: 25,
      playDays: 30,
    });
    expect(toRules({ ...base, order: { descending: true } }).order).toEqual({
      descending: false,
      limit: 25,
      playDays: 30,
    });
  });

  it("reads saved rules back as they were, order included", () => {
    const rules: Rules = {
      match: "any",
      groups: [
        { match: "all", conditions: [{ field: "added", operator: "le", number: 30 }] },
        { match: "any", conditions: [{ field: "artist", operator: "is", text: "Björk" }] },
      ],
      order: { field: "added", descending: false, limit: 100 },
    };
    const s = stateOf(rules);
    expect(s.groups[0].rows[0]).toEqual({ field: "added", operator: "le", value: "30" });
    expect(s.limit).toBe("100");
    expect(s.order).toEqual({ field: "added", descending: false });
    expect(toRules(s)).toEqual(rules);
  });
});

describe("changeKind", () => {
  it("replaces a row whose field the kind lacks and drops an order field it lacks", () => {
    const s: RuleState = {
      ...newState("tv"),
      order: { field: "season", descending: true },
      groups: [
        {
          match: "all",
          rows: [
            { field: "show", operator: "is", value: "Heat" },
            { field: "title", operator: "is", value: "Keep" },
          ],
        },
      ],
    };
    const m = changeKind(s, "movies");
    expect(m.groups[0].rows).toEqual([blankRow("movies"), s.groups[0].rows[1]]);
    expect(m.order.field).toBeUndefined();
    expect(changeKind(s, "tv")).toEqual(s);
  });
});

describe("placeErrors", () => {
  const s = {
    ...newState("movies"),
    groups: [
      { match: "all" as const, rows: [blankRow("movies")] },
      { match: "all" as const, rows: [blankRow("movies"), blankRow("movies")] },
    ],
  };

  it("puts a field error under its row, an order error under the order, the rest in general", () => {
    const x = new ApiError("refused", 400, [
      { field: "groups.1.conditions.1.text", message: "Too long." },
      { field: "order.limit", message: "Too big." },
      { field: "name", message: "Taken." },
    ]);
    const p = placeErrors(s, x);
    expect(p.state.groups[1].rows[1].error).toBe("Too long.");
    expect(p.state.groups[0].rows[0].error).toBeUndefined();
    expect(p.orderError).toBe("Too big.");
    expect(p.general).toBe("name: Taken.");
  });

  it("says a failure without fields in general, and ignores a row that is not there", () => {
    expect(placeErrors(s, new Error("offline")).general).toBe("offline");
    const x = new ApiError("x", 400, [{ field: "groups.9.conditions.0.text", message: "Gone." }]);
    expect(placeErrors(s, x).general).toBe("groups.9.conditions.0.text: Gone.");
  });
});

describe("createSmart", () => {
  it("deletes the list it made when the rules are refused, and says why", async () => {
    const removed: string[] = [];
    await expect(
      createSmart(
        async () => ({ id: "p1" }),
        async () => {
          throw new Error("bad rules");
        },
        async (id) => void removed.push(id),
      ),
    ).rejects.toThrow("bad rules");
    expect(removed).toEqual(["p1"]);
  });

  it("answers the list once its rules are kept", async () => {
    const made = await createSmart(
      async () => ({ id: "p1" }),
      async () => {},
      async () => {
        throw new Error("never");
      },
    );
    expect(made).toEqual({ id: "p1" });
  });
});
