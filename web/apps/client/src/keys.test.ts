// The shortcut sheet and the key handler read one table.
import { describe, expect, it } from "vitest";
import { command, shortcuts, SHORTCUT_SECTIONS } from "./keys";
import { SECTIONS } from "./sections";

const press = (key: string) =>
  command(
    { key, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false } as KeyboardEvent,
    false,
  );

describe("shortcuts", () => {
  it("lists each numbered section under the key that opens it, labeled as the top bar labels it", () => {
    const anywhere = Object.fromEntries(shortcuts(false)[0][1]);
    SHORTCUT_SECTIONS.forEach(([key], i) => {
      const label = SECTIONS.find(([s]) => s === key)?.[1];
      expect(anywhere[`Ctrl+${i + 1}`]).toBe(label);
      expect(press(String(i + 1))).toBe(key);
    });
  });

  it("numbers Movies 2 and TV 3, as the macOS app does", () => {
    const anywhere = Object.fromEntries(shortcuts(true)[0][1]);
    expect(anywhere["⌘2"]).toBe("Movies");
    expect(anywhere["⌘3"]).toBe("TV");
  });
});
