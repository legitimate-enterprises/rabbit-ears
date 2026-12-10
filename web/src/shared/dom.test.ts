import { afterEach, describe, expect, it } from "vitest";
import { dialog, input } from "./dom";

describe("dialog", () => {
  afterEach(() => document.body.replaceChildren());
  const open = () => document.querySelectorAll(".scrim").length;
  const press = (down: Element, up: Element) => {
    down.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    up.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  };
  const escape = (on: EventTarget = document.body) =>
    on.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

  it("closes on a click on its overlay, telling the overlay it was dismissed", () => {
    dialog("Edit");
    const scrim = document.querySelector(".scrim")!;
    let dismissed = 0;
    scrim.addEventListener("dismiss", () => dismissed++);
    press(scrim, scrim);
    expect(open()).toBe(0);
    expect(dismissed).toBe(1);
  });

  it("stays open on a click inside it, and on a drag from inside it out to the overlay", () => {
    const field = input("text");
    dialog("Edit", field);
    const scrim = document.querySelector(".scrim")!;
    press(field, field);
    expect(open()).toBe(1);
    // A click after a drag fires on the nearest ancestor of both ends: the overlay.
    press(field, scrim);
    expect(open()).toBe(1);
  });

  it("closes on Escape wherever focus is, the topmost of several first, one per press", () => {
    dialog("Edit");
    const field = input("text");
    dialog("Are you sure?", field);
    let reached = false;
    document.addEventListener("keydown", () => (reached = true));
    escape(field);
    expect([...document.querySelectorAll(".dialog h1")].map((t) => t.textContent)).toEqual([
      "Edit",
    ]);
    expect(reached).toBe(false);
    escape();
    expect(open()).toBe(0);
    escape();
    expect(reached).toBe(true);
  });
});
