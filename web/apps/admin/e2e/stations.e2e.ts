import { expect, test } from "@playwright/test";
import { api } from "../../../playwright/support";
import { admin, open, unique } from "./profiles-support";

test("an admin lists every station, makes one server wide, and narrows by household", async ({
  page,
  request,
}) => {
  const headers = await admin(request);
  const names = [unique("Kitchen Radio"), unique("Movie Night")];
  const ids: string[] = [];
  for (const [i, name] of names.entries()) {
    const made = await request.post(`${api}/stations`, {
      headers,
      data: { name, kind: i ? "movies" : "music", order: "playlist" },
    });
    expect(made.ok()).toBeTruthy();
    ids.push((await made.json()).id);
  }
  // A second household makes the picker appear.
  const owner = await (
    await request.post(`${api}/accounts`, {
      headers,
      data: {
        kind: "adult",
        name: unique("Stan"),
        email: `${Date.now()}@example.com`,
        isAdmin: false,
        revoked: false,
      },
    })
  ).json();
  const other = await (
    await request.post(`${api}/households`, {
      headers,
      data: { name: unique("Stan's"), adultId: owner.id },
    })
  ).json();
  try {
    await open(page, "stations", "Stations");
    const station = (name: string) =>
      page
        .getByRole("region", { name: "Every station" })
        .getByRole("row", { name: new RegExp(name) });
    await expect(station(names[0])).toContainText("Music");
    await expect(station(names[1])).toContainText("Movies");
    await expect(station(names[1])).toContainText("None");

    const sw = station(names[0]).getByRole("switch", { name: `Server wide: ${names[0]}` });
    await expect(sw).not.toBeChecked();
    await sw.click();
    await expect(sw).toBeChecked();
    await expect(station(names[0]).locator(".tag.warn")).toBeVisible();
    await page.reload();
    await expect(sw).toBeChecked();
    await expect(page.getByText(/\d+ stations? · \d+ server wide/)).toBeVisible();
    await sw.click();
    await expect(sw).not.toBeChecked();
    await expect(station(names[0]).locator(".tag.warn")).toHaveCount(0);

    await page.getByRole("button", { name: "Station", exact: true }).click();
    await expect(page.getByRole("columnheader", { name: "Station" })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    await page.getByRole("combobox", { name: "Household" }).selectOption({ label: other.name });
    await expect(station(names[0])).toHaveCount(0);
    await expect(page.getByText("None in this household.")).toBeVisible();
    await page.getByRole("combobox", { name: "Household" }).selectOption("");
    await expect(station(names[0])).toBeVisible();
  } finally {
    for (const id of ids) await request.delete(`${api}/stations/${id}`, { headers });
    await request.delete(`${api}/households/${other.id}`, { headers });
  }
});
