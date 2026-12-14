// The admin's exemplar page: a suspense query, a sortable grid, a switch that saves, and a
// dialog form whose mutation invalidates the list.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, health, json, none, page, renderAdmin, shell, until } from "../test-support";

const provider = (id: number, name: string, extra = {}) => ({
  id: uid(id),
  name,
  issuer: "https://id.example.com",
  clientId: "rabbit-ears",
  hasClientSecret: true,
  linksByEmail: false,
  enabled: true,
  createdAt: "",
  modifiedAt: "",
  ...extra,
});

const open = (extra = {}) =>
  renderAdmin(
    "/sso",
    shell({
      "GET /admin/sso-providers": page([
        provider(3, "Keyhole", { requiredGroup: "media", linksByEmail: true }),
        provider(4, "Attic", { enabled: false }),
      ]),
      ...extra,
    }),
  );

const dialog = () => screen.getByRole("dialog");
const rowOf = (name: string) => screen.getByRole("row", { name: new RegExp(name) });

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("single sign-on", () => {
  it("lists the providers, sorts them, and shows the callback URL to register", async () => {
    open();
    await screen.findByRole("heading", { name: "Single sign-on" });
    expect(screen.getByText("2 providers")).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Callback URL" }).value).toBe(
      `${location.origin}/api/v2/auth/sso/callback`,
    );
    const heads = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(heads).toEqual(["Provider", "Issuer", "Required group", "Linking", "Enabled", ""]);
    expect(within(rowOf("Keyhole")).getByText("media")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Provider" }));
    expect(screen.getAllByRole("columnheader")[0].getAttribute("aria-sort")).toBe("ascending");
    expect(screen.getAllByRole("row")[1].textContent).toContain("Attic");
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Enabled: Attic" }).checked).toBe(
      false,
    );
    const providers = screen.getByRole("region", { name: "Providers" });
    await waitFor(() =>
      expect(within(providers).getByRole("heading").textContent).toBe("Providers2"),
    );
  });

  it("takes the callback URL from the server's public URL", async () => {
    open({ "GET /health": { ...health, publicUrl: "https://media.example.com" } });
    expect(
      (await screen.findByRole<HTMLInputElement>("textbox", { name: "Callback URL" })).value,
    ).toBe("https://media.example.com/api/v2/auth/sso/callback");
  });

  it("adds a provider with a write-only secret, then reads the list again", async () => {
    open({ "POST /admin/sso-providers": provider(5, "Front door") });
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Add provider" }));
    const d = within(dialog());
    await u.type(d.getByLabelText("Name"), "Front door");
    await u.type(d.getByLabelText("Issuer URL"), "https://id.example.com ");
    await u.type(d.getByLabelText("Client ID"), "rabbit-ears");
    await u.type(d.getByLabelText("Client secret"), "s3cret");
    expect(d.getByLabelText("Client secret").getAttribute("type")).toBe("password");
    await u.click(d.getByLabelText("Accounts from this provider are mine to control"));
    expect(dialog().textContent).toContain("same email");
    await u.click(d.getByRole("button", { name: "Add provider" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.find((c) => c.key === "POST /admin/sso-providers")?.body).toEqual({
      name: "Front door",
      issuer: "https://id.example.com",
      clientId: "rabbit-ears",
      clientSecret: "s3cret",
      linksByEmail: true,
      enabled: true,
    });
    await until(() => calls.filter((c) => c.key === "GET /admin/sso-providers").length === 2);
  });

  it("edits a provider keeping its secret, and shows an issuer refusal on the field", async () => {
    let refuse = true;
    open({
      [`PUT /admin/sso-providers/${uid(3)}`]: () =>
        refuse
          ? json(
              {
                code: "bad_request",
                message: "invalid request",
                fields: [{ field: "issuer", message: "no OpenID provider answers as this issuer" }],
              },
              400,
            )
          : provider(3, "Keyhole"),
    });
    const u = userEvent.setup();
    await screen.findByRole("heading", { name: "Single sign-on" });
    await u.click(within(rowOf("Keyhole")).getByRole("button", { name: "Edit" }));
    expect(dialog().classList.contains("sheet")).toBe(true);
    expect(within(dialog()).getByLabelText<HTMLInputElement>("Client secret").value).toBe("");
    await u.click(within(dialog()).getByRole("button", { name: "Save" }));
    expect((await within(dialog()).findByRole("alert")).textContent).toBe(
      "no OpenID provider answers as this issuer",
    );
    expect(within(dialog()).getByLabelText("Issuer URL").getAttribute("aria-invalid")).toBe("true");
    refuse = false;
    await u.click(within(dialog()).getByRole("button", { name: "Save" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(
      calls.filter((c) => c.key === `PUT /admin/sso-providers/${uid(3)}`).at(-1)?.body,
    ).toEqual({
      name: "Keyhole",
      issuer: "https://id.example.com",
      clientId: "rabbit-ears",
      requiredGroup: "media",
      linksByEmail: true,
      enabled: true,
    });
  });

  it("enables a provider with its switch, flips back on a refusal, and deletes one", async () => {
    let refuse = false;
    open({
      [`PUT /admin/sso-providers/${uid(4)}`]: (b: unknown) =>
        refuse
          ? json({ code: "bad_request", message: "Nope" }, 400)
          : provider(4, "Attic", b as object),
      [`DELETE /admin/sso-providers/${uid(4)}`]: none,
    });
    const u = userEvent.setup();
    const sw = await screen.findByRole<HTMLInputElement>("switch", { name: "Enabled: Attic" });
    await u.click(sw);
    await until(() => calls.some((c) => c.key === `PUT /admin/sso-providers/${uid(4)}`));
    const put = calls.find((c) => c.key === `PUT /admin/sso-providers/${uid(4)}`)!.body as object;
    expect(put).toMatchObject({ enabled: true });
    expect(put).not.toHaveProperty("clientSecret");
    await until(() => sw.checked);
    refuse = true;
    await u.click(sw);
    expect((await screen.findByText("Nope")).getAttribute("role")).toBe("alert");
    expect(sw.checked).toBe(true);

    await u.click(within(rowOf("Attic")).getByRole("button", { name: "Edit" }));
    const dangers = dialog().querySelector(".dangers")!;
    expect(dangers.textContent).toContain("Delete provider");
    await u.click(within(dangers as HTMLElement).getByRole("button", { name: "Delete" }));
    await u.click(
      within(screen.getByRole("dialog", { name: "Are you sure?" })).getByRole("button", {
        name: "Yes",
      }),
    );
    await until(() => calls.some((c) => c.key === `DELETE /admin/sso-providers/${uid(4)}`));
    await until(() => !screen.queryByRole("dialog"));
  });
});
