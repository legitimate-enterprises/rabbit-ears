import { expect, test } from "@playwright/test";
import { api, seed, signIn } from "../../../playwright/support";

test("an adult links a TV from the code it shows, and the TV signs in", async ({
  page,
  request,
}) => {
  await seed(request);
  const tv = await (
    await request.post(`${api}/device-links`, { data: { deviceName: "Den TV", platform: "tvos" } })
  ).json();
  await signIn(page);
  await page.goto("/link");
  await page.getByLabel("Code", { exact: true }).fill(tv.code.toLowerCase().replace("-", ""));
  await expect(page.getByLabel("Code", { exact: true })).toHaveValue(tv.code);
  await expect(page.getByText("Den TV")).toBeVisible();
  await page.getByRole("button", { name: "Link this TV" }).click();
  await expect(page.getByRole("heading", { name: "TV linked", level: 1 })).toBeFocused();
  await expect(page.getByText("Den TV will sign in to Ada's household.")).toBeVisible();
  await expect
    .poll(
      async () =>
        (await (await request.get(`${api}/device-links/${tv.id}?token=${tv.pollToken}`)).json())
          .status,
    )
    .toBe("approved");
});

test("an unknown code is refused plainly, and a link's own code is looked up on arrival", async ({
  page,
  request,
}) => {
  await seed(request);
  const tv = await (
    await request.post(`${api}/device-links`, { data: { deviceName: "Hall TV", platform: "roku" } })
  ).json();
  await signIn(page);
  await page.goto(tv.link);
  await expect(page.getByText("Hall TV")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Not linked", level: 1 })).toBeVisible();

  await page.goto("/link");
  await page.getByLabel("Code", { exact: true }).fill("ZZZZ-9999");
  await expect(page.getByRole("alert")).toContainText("That code is unknown");
});
