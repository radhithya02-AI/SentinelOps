import { expect, test, type Page } from "@playwright/test";

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

/** Start as someone who has already accepted and toured. */
const returning = (page: Page) =>
  page.addInitScript(() => {
    localStorage.setItem("sentinelops.accepted.v1", "1");
    localStorage.setItem("sentinelops.toured.v1", "1");
  });

const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });
const decision = (page: Page) => page.getByRole("complementary", { name: "Decision and audit" });
const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

test("first visit: gate, tour, simulate, triage, approve, reject, scorecard", async ({ page }) => {
  await page.goto("/");

  await test.step("the gate holds until the box is ticked", async () => {
    const gate = dialog(page, "About SentinelOps");
    await expect(gate).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(gate).toBeVisible();
    await expect(gate.getByRole("button", { name: "Accept and continue" })).toBeDisabled();
    await gate.getByRole("checkbox").check();
    await gate.getByRole("button", { name: "Accept and continue" }).click();
  });

  await test.step("the tour runs straight after", async () => {
    const tour = dialog(page, "Environment tour");
    for (const title of ["Queue and simulation", "Telemetry and replay", "Decision and approval", "Audit trace"]) {
      await expect(tour.getByRole("heading", { name: title })).toBeVisible();
      await tour.getByRole("button", { name: "Next" }).click();
    }
    await expect(tour.getByRole("heading", { name: "Scorecard and evaluation" })).toBeVisible();
    await tour.getByRole("button", { name: "Finish" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: /Break a service/ })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("connected, with nothing unverified in the status", async () => {
    await expect(page.getByRole("status", { name: "Backend" }).first()).toHaveText("Connected");
    await expect(page.getByText(/Checks unknown|checks pass|mock/)).toHaveCount(0);
  });

  await test.step("simulate and triage", async () => {
    await page.getByRole("button", { name: "Simulate incident" }).click();
    await expect(page.getByRole("heading", { level: 1, name: /Memory leak/ })).toBeVisible();
    await decision(page).getByRole("button", { name: "Run triage" }).click();
    await expect(decision(page).getByText("Awaiting approval")).toBeVisible();
  });

  await test.step("approval needs a name, and Enter never approves", async () => {
    await decision(page).getByRole("button", { name: "Approve & Execute" }).click();
    await expect(page.getByText("Enter your name before deciding")).toBeVisible();
    await decision(page).getByPlaceholder("Your name (required)").fill("priya");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1500);
    await expect(decision(page).getByText("Awaiting approval")).toBeVisible();
    await decision(page).getByRole("button", { name: "Approve & Execute" }).click();
    await expect(decision(page).getByText("Mitigated")).toBeVisible();
  });

  await test.step("audit trace, reveal and its close button", async () => {
    await decision(page).getByRole("button", { name: /Audit trace/ }).click();
    await expect(decision(page).getByText(/restart service/i).last()).toBeVisible();
    await decision(page).getByRole("button", { name: "Reveal simulator answer" }).click();
    await decision(page).getByRole("button", { name: "Close answer" }).click();
    await expect(decision(page).getByRole("button", { name: "Reveal simulator answer" })).toBeVisible();
  });

  await test.step("a second incident, rejected", async () => {
    await page.getByRole("button", { name: "New incident" }).click();
    const sheet = dialog(page, "New incident");
    await sheet.getByText("Upstream cascade").click();
    await sheet.getByRole("button", { name: "Simulate incident" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: /Error-rate cascade/ })).toBeVisible();
    await decision(page).getByRole("button", { name: "Run triage" }).click();
    await decision(page).getByPlaceholder("Your name (required)").fill("sam");
    await decision(page).getByRole("button", { name: "Reject" }).click();
    await expect(decision(page).getByText("Rejected", { exact: true })).toBeVisible();
  });

  await test.step("an incident can be closed and reopened", async () => {
    await page.getByRole("button", { name: "Close incident" }).click();
    await expect(page.getByRole("heading", { name: /Break a service/ })).toBeVisible();
    await page.waitForTimeout(3500); // a queue poll must not reopen it
    await expect(page.getByRole("heading", { name: /Break a service/ })).toBeVisible();
    await page.getByRole("list", { name: "Incident queue" }).getByRole("button", { name: /^inventory-worker/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: /Memory leak/ })).toBeVisible();
  });

  await test.step("scorecard and evaluation", async () => {
    await page.getByRole("button", { name: "Scorecard" }).click();
    await page.getByText("1", { exact: true }).click();
    await page.getByRole("button", { name: "Run evaluation" }).click();
    await expect(page.getByText("Recall by scenario")).toBeVisible({ timeout: 90_000 });
    await page.getByRole("button", { name: "Close results" }).click();
    await expect(page.getByText("No results yet")).toBeVisible();
  });

  await test.step("the overview can be reopened and closed", async () => {
    await page.getByRole("button", { name: "Overview and tour" }).click();
    const gate = dialog(page, "About SentinelOps");
    await gate.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Overview and tour" }).click();
    await gate.getByRole("button", { name: "Take the tour" }).click();
    await dialog(page, "Environment tour").getByRole("button", { name: "Skip" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

for (const [width, height] of [[375, 812], [768, 1024], [1440, 900]] as const) {
  test(`layout and navigation at ${width}px`, async ({ page }) => {
    await returning(page);
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.getByRole("status", { name: "Backend" }).filter({ visible: true })).toHaveText("Connected");
    await noOverflow(page);
    const nav = page.getByRole("navigation", { name: width < 1024 ? "Taskbar" : "Views" });
    await expect(nav).toBeInViewport({ ratio: 1 });
    await nav.getByRole("button", { name: "Scorecard" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Scorecard" })).toBeVisible();
    await noOverflow(page);
    await nav.getByRole("button", { name: "Console" }).click();
    if (width < 1024) {
      for (const [button, name] of [["Incidents", "Incidents"], ["New", "New incident"]] as const) {
        await nav.getByRole("button", { name: button }).click();
        await dialog(page, name).getByRole("button", { name: "Close" }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
    }
    await noOverflow(page);
  });
}

test("says so when the backend is unreachable, and recovers", async ({ page }) => {
  await returning(page);
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "The backend is not answering" })).toBeVisible({ timeout: 20_000 });
  await page.unroute("**/api/**");
  await expect(page.getByRole("status", { name: "Backend" }).first()).toHaveText("Connected");
});
