// The rule editor sheet on its own: what it hands to save and where it shows refusals.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@rabbit-ears/core";
import { RuleEditor } from "./rule-editor";

const editor = (props: Partial<React.ComponentProps<typeof RuleEditor>> = {}) => {
  const save = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <RuleEditor
      heading="New smart playlist"
      kind="movies"
      name=""
      kindChoice="choose"
      save={save}
      onClose={onClose}
      {...props}
    />,
  );
  return { save, onClose, u: userEvent.setup() };
};
const save = (u: ReturnType<typeof userEvent.setup>) =>
  u.click(screen.getByRole("button", { name: "Save" }));

describe("the rule editor", () => {
  it("saves the name, kind and rules as the API takes them", async () => {
    const { save: s, onClose, u } = editor();
    await u.type(screen.getByLabelText("Name"), "  Long ones ");
    await u.selectOptions(screen.getByLabelText("Field"), "runtime");
    await u.selectOptions(screen.getByLabelText("Operator"), "ge");
    await u.type(screen.getByLabelText("Value"), " 120 ");
    await u.selectOptions(screen.getByLabelText("Order by"), "year");
    await u.selectOptions(screen.getByLabelText("Direction"), "desc");
    await u.type(screen.getByLabelText("Limit"), "25");
    await save(u);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(s).toHaveBeenCalledWith({
      name: "Long ones",
      kind: "movies",
      rules: {
        match: "all",
        groups: [{ match: "all", conditions: [{ field: "runtime", operator: "ge", number: 120 }] }],
        order: { field: "year", descending: true, limit: 25 },
      },
    });
  });

  it("drops fields the new kind lacks and offers only its own", async () => {
    const { save: s, u } = editor();
    await u.type(screen.getByLabelText("Name"), "Mix");
    await u.selectOptions(screen.getByLabelText("Field"), "director");
    await u.type(screen.getByLabelText("Value"), "Lynch");
    await u.selectOptions(screen.getByLabelText("Kind"), "music");
    const fields = within(screen.getByLabelText("Field")).getAllByRole("option");
    expect(fields.map((o) => o.textContent)).not.toContain("Director");
    expect(fields.map((o) => o.textContent)).toContain("Artist");
    // The director row became the music kind's first field, blank.
    expect((screen.getByLabelText("Field") as HTMLSelectElement).value).toBe("title");
    expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("");
    await u.type(screen.getByLabelText("Value"), "Idioteque");
    await save(u);
    await waitFor(() => expect(s).toHaveBeenCalled());
    expect(s.mock.calls[0][0].kind).toBe("music");
  });

  it("refuses a blank name, blank text and a non-integer number, sending nothing", async () => {
    const { save: s, u } = editor();
    await save(u);
    expect((await screen.findAllByRole("alert")).map((a) => a.textContent)).toEqual(
      expect.arrayContaining(["Enter a name.", "Enter a value."]),
    );
    await u.selectOptions(screen.getByLabelText("Field"), "year");
    await u.type(screen.getByLabelText("Value"), "19.5");
    await u.type(screen.getByLabelText("Name"), "Old");
    await save(u);
    expect(await screen.findByText("Enter a whole number.")).toBeTruthy();
    await u.clear(screen.getByLabelText("Value"));
    await u.type(screen.getByLabelText("Value"), "1999");
    await u.type(screen.getByLabelText("Limit"), "0");
    await save(u);
    expect(await screen.findByText(/Enter a whole number from 1 to 1000/)).toBeTruthy();
    expect(s).not.toHaveBeenCalled();
  });

  it("shows a refusal's field errors under their rows, others beside, and stays open", async () => {
    const { u, onClose } = editor({
      name: undefined,
      kindChoice: "none",
      save: vi.fn().mockRejectedValue(
        new ApiError("bad", 400, [
          { field: "groups.0.conditions.1.text", message: "Too long." },
          { field: "order.limit", message: "Too many." },
          { field: "match", message: "Unknown." },
        ]),
      ),
    });
    await u.type(screen.getByLabelText("Value"), "a");
    await u.click(screen.getByRole("button", { name: "+ Condition" }));
    const second = screen.getByRole("group", { name: "Condition 2" }).parentElement!;
    await u.type(within(second).getByLabelText("Value"), "b");
    await save(u);
    expect(await within(second).findByText("Too long.")).toBeTruthy();
    expect(screen.getByText("Too many.")).toBeTruthy();
    expect(screen.getByText("match: Unknown.")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.queryByLabelText("Kind")).toBeNull();
  });

  it("words the order for dated fields and notes personal fields as the owner’s", async () => {
    const { u } = editor({ kind: "music" });
    await u.selectOptions(screen.getByLabelText("Order by"), "added");
    expect(
      within(screen.getByLabelText("Direction"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["most recent first", "least recent first"]);
    await u.selectOptions(screen.getByLabelText("Order by"), "playCount");
    expect(
      within(screen.getByLabelText("Direction"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["lowest first", "highest first"]);
    const note = "Watched, plays and favorites are yours, the owner’s.";
    expect(screen.queryByText(note)).toBeNull();
    await u.selectOptions(screen.getByLabelText("Field"), "favorite");
    expect(screen.getByText(note)).toBeTruthy();
  });

  it("adds and removes conditions and groups, and a second group asks how groups combine", async () => {
    const { save: s, u } = editor({ name: undefined, kindChoice: "locked" });
    expect(screen.queryByRole("button", { name: "Remove condition" })?.hidden ?? true).toBe(true);
    expect((screen.getByLabelText("Kind") as HTMLSelectElement).disabled).toBe(true);
    await u.type(screen.getByLabelText("Value"), "a");
    await u.click(screen.getByRole("button", { name: "+ Group" }));
    expect(screen.getByText(/of these groups/)).toBeTruthy();
    const g2 = screen.getByRole("group", { name: "Group 2" });
    await u.type(within(g2).getByLabelText("Value"), "b");
    await u.selectOptions(screen.getAllByLabelText("Match")[0], "any");
    await save(u);
    await waitFor(() => expect(s).toHaveBeenCalled());
    const rules = s.mock.calls[0][0].rules;
    expect(rules.match).toBe("any");
    expect(
      rules.groups.map((g: { conditions: { text: string }[] }) => g.conditions[0].text),
    ).toEqual(["a", "b"]);
    await u.click(within(g2).getByRole("button", { name: "Remove condition" }));
    expect(screen.getByText(/of these conditions/)).toBeTruthy();
  });
});
