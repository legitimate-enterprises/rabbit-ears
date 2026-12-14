// Link a TV against a mocked API: the code a TV shows, the device it names, and approval.
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { calls, json, me, none, renderApp, shell } from "../test-support";

const preview = (extra = {}) => ({
  deviceName: "Living room TV",
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  fromHomeNetwork: true,
  ...extra,
});

const open = (path = "/link", routes: Record<string, unknown> = {}, active = 1) =>
  renderApp(
    path,
    shell({
      "GET /me": () => me(active),
      "GET /link/ABCD-1234": preview(),
      "POST /link/ABCD-1234/approve": none,
      "POST /link/ABCD-1234/deny": none,
      ...routes,
    }),
  );
const lookups = () => calls.filter((c) => c.key.startsWith("GET /link/")).map((c) => c.key);

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("link a TV", () => {
  it("shows the device and when it asked, then approves for this adult", async () => {
    open("/link?code=ABCD-1234");
    expect(await screen.findByText("Living room TV")).toBeTruthy();
    expect(screen.getByText("Asked to sign in 5 minutes ago")).toBeTruthy();
    expect(screen.getByText("The TV will show Helga’s household. PINs still apply.")).toBeTruthy();
    expect(document.querySelector("p.warn")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Link this TV" }));
    const title = await screen.findByRole("heading", { level: 1, name: "TV linked" });
    expect(screen.getByText("Living room TV will sign in to Helga’s household.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Done" }).getAttribute("href")).toBe("/");
    expect(document.activeElement).toBe(title);
    expect(calls.map((c) => c.key)).toContain("POST /link/ABCD-1234/approve");
  });

  it("shows the adult in the header, with the server's name", async () => {
    open("/link?code=ABCD-1234");
    await screen.findByText("Living room TV");
    const header = document.querySelector("header.top")!;
    expect(header.textContent).toContain("Den");
    expect(header.textContent).toContain("Helga");
    expect(header.querySelector(".avatar")).toBeTruthy();
  });

  it("warns before linking a device that asked from outside the home network", async () => {
    open("/link?code=ABCD-1234", { "GET /link/ABCD-1234": preview({ fromHomeNetwork: false }) });
    const warn = await screen.findByRole("alert");
    expect(warn.textContent).toBe(
      "This device asked from outside your home network. Link it only if it is a TV you are setting up yourself right now.",
    );
  });

  it("denies the link on Cancel", async () => {
    open("/link?code=ABCD-1234");
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Not linked" })).toBeTruthy();
    expect(screen.getByText("Living room TV was not signed in.")).toBeTruthy();
    expect(calls.map((c) => c.key)).toContain("POST /link/ABCD-1234/deny");
    expect(calls.map((c) => c.key)).not.toContain("POST /link/ABCD-1234/approve");
  });

  it("reads a code from the link the way it would be typed", async () => {
    open("/link?code=abcd1234");
    expect(((await screen.findByLabelText("Code")) as HTMLInputElement).value).toBe("ABCD-1234");
    expect(await screen.findByText("Living room TV")).toBeTruthy();
  });

  it("looks the code up once it is typed in full, adding the dash", async () => {
    open("/link");
    const code = (await screen.findByLabelText("Code")) as HTMLInputElement;
    expect(screen.getByText("Enter the code shown on the TV.")).toBeTruthy();
    await userEvent.type(code, "abcd12");
    expect(code.value).toBe("ABCD-12");
    expect(lookups()).toEqual([]);
    await userEvent.type(code, "34");
    expect(code.value).toBe("ABCD-1234");
    expect(await screen.findByText("Living room TV")).toBeTruthy();
    expect(lookups()).toEqual(["GET /link/ABCD-1234"]);
    // Changing the code takes the device away until the new one is looked up.
    await userEvent.type(code, "{Backspace}");
    await waitFor(() => expect(screen.queryByText("Living room TV")).toBeNull());
  });

  it("shows only the device for the code in the field when lookups finish out of order", async () => {
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    open("/link", {
      "GET /link/AAAA-1111": async () => (await slow, preview({ deviceName: "Slow TV" })),
      "GET /link/BBBB-2222": preview({ deviceName: "Quick TV" }),
    });
    const code = (await screen.findByLabelText("Code")) as HTMLInputElement;
    await userEvent.type(code, "AAAA1111");
    await userEvent.clear(code);
    await userEvent.type(code, "BBBB2222");
    expect(await screen.findByText("Quick TV")).toBeTruthy();
    await act(async () => release());
    expect(screen.queryByText("Slow TV")).toBeNull();
    expect(screen.getByText("Quick TV")).toBeTruthy();
  });

  it("states an unknown, expired or used code plainly, and a lockout", async () => {
    open("/link?code=ABCD-1234", {
      "GET /link/ABCD-1234": () => json({ code: "not_found", message: "no" }, 404),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "That code is unknown, has expired or was already used. Check the code on the TV or ask it for a new one.",
    );
    expect(screen.queryByRole("button", { name: "Link this TV" })).toBeNull();
  });

  it("tells a lockout to wait", async () => {
    open("/link?code=ABCD-1234", {
      "GET /link/ABCD-1234": () => json({ code: "too_many", message: "slow down" }, 429),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Too many tries. Wait a few minutes and try again.",
    );
  });

  it("keeps the buttons enabled and shows the failure when approving fails", async () => {
    open("/link?code=ABCD-1234", {
      "POST /link/ABCD-1234/approve": () => json({ code: "x", message: "It expired." }, 404),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Link this TV" }));
    expect((await screen.findByRole("alert", { name: "" })).textContent).toContain(
      "That code is unknown",
    );
    expect(
      (screen.getByRole("button", { name: "Link this TV" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("tells a kid profile that an adult must link the TV, without looking up a code", async () => {
    open("/link?code=ABCD-1234", {}, 2);
    expect(
      await screen.findByText(/Only the adult who signed in on this device can link a TV/),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Switch profile" }).getAttribute("href")).toBe("/who");
    expect(lookups()).toEqual([]);
  });

  it("falls back to the same message when the server refuses the active profile", async () => {
    open("/link?code=ABCD-1234", {
      "GET /link/ABCD-1234": () => json({ code: "forbidden", message: "no" }, 403),
    });
    expect(
      await screen.findByText(/Only the adult who signed in on this device can link a TV/),
    ).toBeTruthy();
  });

  it("falls back to the same message when approval is refused", async () => {
    open("/link?code=ABCD-1234", {
      "POST /link/ABCD-1234/approve": () => json({ code: "forbidden", message: "no" }, 403),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Link this TV" }));
    expect(
      await screen.findByText(/Only the adult who signed in on this device can link a TV/),
    ).toBeTruthy();
  });

  it("signs out when the device's token no longer works", async () => {
    open("/link?code=ABCD-1234", {
      "GET /link/ABCD-1234": () => json({ code: "unauthorized", message: "no" }, 401),
      "POST /auth/sign-out": none,
    });
    await waitFor(() => expect(calls.map((c) => c.key)).toContain("POST /auth/sign-out"));
  });
});
