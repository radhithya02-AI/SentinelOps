import { expect, test, type Page } from "@playwright/test";

const errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  // React reports duplicate keys and the like on the console, not as page errors.
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("sentinelops.accepted.v1", "1");
    localStorage.setItem("sentinelops.toured.v1", "1");
  });
});

const views = (page: Page, width: number) => page.getByRole("navigation", { name: width < 1024 ? "Taskbar" : "Views" });

for (const [width, height] of [[390, 740], [820, 900], [1440, 900]] as const) {
  test(`views swap cleanly and nothing sits under the taskbar at ${width}px`, async ({ page, request }) => {
    await request.post("http://127.0.0.1:8766/simulate/upstream_cascade?seed=7&profile=clean");
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const close = page.getByRole("button", { name: "Close incident" });
    const guards = page.getByRole("heading", { name: "Checked live" });
    const incident = page.getByRole("region", { name: "Telemetry" });
    await expect(close).toBeVisible();

    for (let i = 0; i < 3; i++) {
      await views(page, width).getByRole("button", { name: "Scorecard" }).click();
      await expect(guards).toHaveCount(1);
      await expect(incident).toHaveCount(0);
      await page.mouse.wheel(0, 2000);
      await views(page, width).getByRole("button", { name: "Console" }).click();
      await expect(guards).toHaveCount(0);
      await expect(incident).toHaveCount(1);
    }

    // A new view starts at its top, with the header and its close button fully clickable.
    await expect(close).toBeInViewport({ ratio: 1 });
    await close.click({ trial: true });
    if (width < 1024) {
      // The page area ends where the taskbar begins, so no scroll position can hide anything.
      const main = (await page.getByRole("main").boundingBox())!;
      const bar = (await views(page, width).boundingBox())!;
      expect(main.y + main.height).toBeLessThanOrEqual(bar.y + 0.5);
      expect(await page.getByRole("main").evaluate((m) => m.scrollWidth - m.clientWidth)).toBe(0);
    }
    expect(errors).toEqual([]);
  });
}

test("stays connected, with no toast, through normal polling and one dropped request", async ({ page }) => {
  await page.goto("/");
  const status = page.getByRole("status", { name: "Backend" }).filter({ visible: true });
  await expect(status).toHaveText("Connected");
  let dropped = 0;
  await page.route("**/api/health", (route) => (dropped++ === 0 ? route.abort() : route.continue()));
  await page.route("**/api/incidents/*/anomalies", (route) => route.abort(), { times: 1 });
  await page.reload();
  await expect(status).toHaveText("Connected");
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(1000);
    await expect(status).toHaveText("Connected");
    await expect(page.getByText("Cannot reach")).toHaveCount(0);
  }
  await expect(page.getByRole("img", { name: /Anomaly score/ })).toBeVisible();
});
