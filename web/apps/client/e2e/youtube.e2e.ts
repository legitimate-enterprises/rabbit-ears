import { expect, test } from "@playwright/test";
import { cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api, fixtures, quiet, scanSoon, seed, signIn } from "../../../playwright/support";

test.beforeEach(({ page }) => page.addInitScript(quiet));

// A copy, as seedTV's files are, since the Movies library already holds the fixtures' YouTube folder.
test("an adult chooses who a channel is for, and finds it in the YouTube section", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const root = join(tmpdir(), `rabbit-ears-e2e-youtube-${process.env.E2E_PORT_OFFSET ?? 0}`);
  cpSync(join(fixtures, "youtube", "Workbench Weekly"), join(root, "Workbench Weekly"), {
    recursive: true,
  });
  const lib = await (
    await request.post(`${api}/libraries`, { headers, data: { name: "YouTube", kind: "youtube" } })
  ).json();
  try {
    await request.post(`${api}/libraries/${lib.id}/folders`, { headers, data: { path: root } });
    let channelId = "";
    await expect(async () => {
      await scanSoon(request, headers, lib.id);
      const chs = (await (await request.get(`${api}/youtube/channels`, { headers })).json()).items;
      channelId = chs.find((c: { title: string }) => c.title === "Workbench Weekly")?.id;
      expect(channelId).toBeTruthy();
    }).toPass({ timeout: 80_000, intervals: [2000] });
    const audienceOf = async () =>
      (await (await request.get(`${api}/youtube/channels/${channelId}`, { headers })).json())
        .audience;

    await signIn(page);
    await page.goto("/youtube");
    const tabs = page.getByRole("navigation", { name: "View" });
    await expect(tabs.getByRole("link")).toHaveText([
      "Videos",
      "Channels",
      "Playlists",
      "Stations",
    ]);
    await tabs.getByRole("link", { name: "Channels" }).click();
    // Video tiles name their channel too, and stay until the Channels view replaces them.
    await page.locator(`a[href="/channel/${channelId}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/channel/${channelId}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Workbench Weekly" })).toBeVisible();

    await page.getByRole("button", { name: "More" }).click();
    const more = page.getByRole("menu", { name: "More" });
    await expect(more.getByRole("menuitemradio", { name: "Adults" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await more.getByRole("menuitemradio", { name: "Kids" }).click();
    await expect.poll(audienceOf).toBe("kids");
    await page.getByRole("button", { name: "More" }).click();
    await more.getByRole("menuitemradio", { name: "Everyone" }).click();
    await expect.poll(audienceOf).toBe("everyone");
  } finally {
    await request.delete(`${api}/libraries/${lib.id}`, { headers });
  }
});
