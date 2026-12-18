import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Runs against the second backend and console in playwright.config.ts, which ask for a sign-in
// as a hosted one does. Every test makes its own account, so each starts with nothing.
const WEB = "http://localhost:5181";
const API = "http://127.0.0.1:8767";
const PASSWORD = "correct horse";
test.use({ baseURL: WEB });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

let count = 0;
const unique = (prefix: string) => `${prefix}${Date.now().toString(36)}${count++}`;

/** Marks this page as someone who has accepted and toured. */
const returning = (page: Page) =>
  page.addInitScript(() => {
    localStorage.setItem("sentinelops.accepted.v1", "1");
    localStorage.setItem("sentinelops.toured.v1", "1");
  });

/** An account made through the API, held by the page as its session. */
async function signedIn(page: Page, request: APIRequestContext) {
  const response = await request.post(`${API}/auth/signup`, { data: { username: unique("e2e"), password: PASSWORD } });
  const { token } = (await response.json()) as { token: string };
  await returning(page);
  await page.addInitScript((t) => localStorage.setItem("sentinelops.session.v1", t), token);
  return { auth: { Authorization: `Bearer ${token}` } };
}

const visible = (page: Page, role: "button" | "status", name: string) => page.getByRole(role, { name, exact: true }).filter({ visible: true });
const box = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!;

async function simulate(page: Page) {
  const go = page.getByRole("button", { name: "Simulate incident" });
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page.getByRole("heading", { level: 1, name: /Memory leak/ })).toBeVisible();
}

test("accounts keep their data apart, on any device", async ({ page, browser }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Backend" })).toHaveText("Connected"); // health is open to everyone

  await test.step("a wrong password is refused with a reason", async () => {
    await page.getByLabel("Username").fill("nobody.here");
    await page.getByLabel("Password").fill("whatever pass");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText("wrong username or password");
  });

  const ana = unique("ana");
  await test.step("a new account, then the first-visit gate", async () => {
    await page.getByRole("button", { name: "Create an account" }).click();
    await page.getByLabel("Username").fill(ana);
    await page.getByLabel("Password").fill("short");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("alert")).toHaveText("Passwords need at least 8 characters");
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByLabel("Password").press("Enter"); // Enter in a field submits the form
    const gate = page.getByRole("dialog", { name: "About SentinelOps" });
    await expect(gate).toContainText("Your account keeps its incidents");
    await gate.getByRole("checkbox").check();
    await gate.getByRole("button", { name: "Accept and continue" }).click();
    await page.getByRole("dialog", { name: "Environment tour" }).getByRole("button", { name: "Skip" }).click();
  });

  await test.step("she simulates an incident", async () => {
    await expect(page.getByText(`Signed in as ${ana}`)).toBeAttached();
    await simulate(page);
  });

  await test.step("someone else on the same browser sees none of it", async () => {
    await visible(page, "button", "Sign out").click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("sentinelops.session.v1"))).toBeNull();
    await page.getByRole("button", { name: "Create an account" }).click();
    await page.getByLabel("Username").fill(unique("ben"));
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: /Break a service/ })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: /Memory leak/ })).toHaveCount(0);
    await expect(page.getByText("Nothing to triage")).toBeVisible();
  });

  await test.step("she signs in again on a phone and finds it there", async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: WEB });
    const mobile = await phone.newPage();
    await returning(mobile);
    await mobile.goto("/");
    await mobile.getByLabel("Username").fill(ana);
    await mobile.getByLabel("Password").fill(PASSWORD);
    await mobile.getByRole("button", { name: "Sign in" }).click();
    await expect(mobile.getByRole("heading", { level: 1, name: /Memory leak/ })).toBeVisible();
    await phone.close();
  });
});

test("a session the server no longer knows sends you back to sign in, and says why", async ({ page }) => {
  await returning(page);
  await page.addInitScript(() => localStorage.setItem("sentinelops.session.v1", "not-a-real-token"));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByText(/Your session ended.*accounts were reset/)).toBeVisible();
});

test("the sidebar collapses, remembers it, and keeps help beside Connected", async ({ page, request }) => {
  await signedIn(page, request);
  await page.goto("/");
  const status = visible(page, "status", "Backend");
  await expect(status).toHaveText("Connected");

  await test.step("help sits at the bottom, level with the status", async () => {
    const help = visible(page, "button", "Overview and tour");
    const [s, h] = [await box(status), await box(help)];
    expect(Math.abs(s.y + s.height / 2 - (h.y + h.height / 2))).toBeLessThan(24);
    expect(h.x).toBeGreaterThan(s.x);
    expect(h.y).toBeGreaterThan(700);
  });

  const side = page.locator("aside").first();
  const main = page.getByRole("main");
  const wide = (await box(main)).width;
  expect((await box(side)).width).toBeGreaterThan(240);

  await test.step("collapsing gives the width to the page, and survives a reload", async () => {
    await visible(page, "button", "Collapse sidebar").click();
    await expect(visible(page, "button", "Expand sidebar")).toBeVisible();
    expect((await box(side)).width).toBeLessThan(100);
    expect((await box(main)).width).toBeGreaterThan(wide + 150);
    await page.reload();
    await expect(visible(page, "button", "Expand sidebar")).toBeVisible();
    expect((await box(side)).width).toBeLessThan(100);
  });

  await test.step("the slim rail still does the work", async () => {
    await expect(status).toHaveText("Connected");
    await side.getByRole("navigation", { name: "Views" }).getByRole("button", { name: "Scorecard" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Scorecard" })).toBeVisible();
    await side.getByRole("button", { name: "Overview and tour" }).click();
    await page.getByRole("dialog", { name: "About SentinelOps" }).getByRole("button", { name: "Close" }).click();
  });

  await test.step("expanding brings it back", async () => {
    await visible(page, "button", "Expand sidebar").click();
    expect((await box(side)).width).toBeGreaterThan(240);
    await expect(visible(page, "button", "Collapse sidebar")).toBeVisible();
  });

  await test.step("a phone has no sidebar to collapse, and can still sign out", async () => {
    await page.setViewportSize({ width: 390, height: 740 });
    await expect(visible(page, "button", "Collapse sidebar")).toHaveCount(0);
    await expect(visible(page, "button", "Sign out")).toBeVisible();
  });
});

test("a collapsed choice never hides anything on a phone", async ({ page, request }) => {
  await signedIn(page, request);
  await page.addInitScript(() => localStorage.setItem("sentinelops.sidebar-collapsed.v1", "1"));
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto("/");
  await expect(visible(page, "status", "Backend")).toHaveText("Connected");
  await expect(page.getByRole("navigation", { name: "Taskbar" })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test("switching views is instant", async ({ page, request }) => {
  await signedIn(page, request);
  await page.goto("/");
  const views = page.getByRole("navigation", { name: "Views" });
  await expect(visible(page, "status", "Backend")).toHaveText("Connected");
  expect(await views.getByRole("button", { name: "Scorecard" }).evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0s");

  type Watched = Window & { sawCover?: boolean };
  await page.evaluate(() => {
    const watched: Watched = window;
    new MutationObserver(() => {
      if (document.querySelector("[aria-hidden='true'].fixed")) watched.sawCover = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  for (let i = 0; i < 3; i++) {
    await views.getByRole("button", { name: "Scorecard" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Scorecard" })).toBeVisible({ timeout: 300 });
    await views.getByRole("button", { name: "Console" }).click();
    await expect(page.getByRole("heading", { name: /Break a service/ })).toBeVisible({ timeout: 300 });
  }
  expect(await page.evaluate(() => (window as Watched).sawCover ?? false)).toBe(false);
});

for (const reduced of [false, true]) {
  test(`a new incident ${reduced ? "appears with no burst when motion is reduced" : "arrives with a burst"}`, async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
    await signedIn(page, request);
    await page.goto("/");
    type Watched = Window & { sawBurst?: boolean };
    await page.evaluate(() => {
      const watched: Watched = window;
      new MutationObserver(() => {
        if (document.querySelector("[data-blast]")) watched.sawBurst = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await simulate(page);
    if (reduced) {
      expect(await page.evaluate(() => (window as Watched).sawBurst ?? false)).toBe(false);
    } else {
      await expect.poll(() => page.evaluate(() => (window as Watched).sawBurst ?? false)).toBe(true);
      await expect(page.locator("[data-blast]")).toHaveCount(0, { timeout: 5000 }); // it cleans up after itself
    }
  });
}

test("an incident can be deleted from the queue or its own page, after a confirmation", async ({ page, request }) => {
  const { auth } = await signedIn(page, request);
  for (const scenario of ["memory_leak", "upstream_cascade"]) {
    await request.post(`${API}/simulate/${scenario}?seed=21`, { headers: auth });
  }
  const count = async () => ((await (await request.get(`${API}/incidents`, { headers: auth })).json()) as unknown[]).length;
  await page.goto("/");
  const queue = page.getByRole("list", { name: "Incident queue" });
  const rows = queue.getByRole("listitem");
  await expect(rows).toHaveCount(2);

  await test.step("keeping it changes nothing", async () => {
    await queue.getByRole("button", { name: /^Delete .* incident$/ }).first().click();
    await expect(queue.getByRole("group")).toContainText("The audit record stays");
    await queue.getByRole("button", { name: "Keep" }).click();
    await expect(queue.getByRole("group")).toHaveCount(0);
    expect(await count()).toBe(2);
  });

  await test.step("confirming deletes it from the sidebar", async () => {
    await queue.getByRole("button", { name: /^Delete .* incident$/ }).first().click();
    await queue.getByRole("group").getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText("Incident deleted")).toBeVisible();
    await expect(rows).toHaveCount(1);
    expect(await count()).toBe(1);
  });

  await test.step("and from the incident itself", async () => {
    await rows.first().getByRole("button").first().click();
    await page.getByRole("button", { name: "Delete incident", exact: true }).click();
    await page.getByRole("group", { name: /^Delete / }).getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("heading", { name: /Break a service/ })).toBeVisible();
    await expect(page.getByText("Nothing to triage")).toBeVisible();
    expect(await count()).toBe(0);
  });
});

test("an incident waiting for a decision cannot be deleted", async ({ page, request }) => {
  await signedIn(page, request);
  await page.goto("/");
  await simulate(page);
  const decision = page.getByRole("complementary", { name: "Decision and audit" });
  await decision.getByRole("button", { name: "Run triage" }).click();
  await expect(decision.getByText("Awaiting approval")).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete incident", exact: true })).toBeDisabled();
  await expect(page.getByRole("list", { name: "Incident queue" }).getByRole("button", { name: /^Delete .* incident$/ })).toBeDisabled();
  await decision.getByPlaceholder("Your name (required)").fill("sam");
  await decision.getByRole("button", { name: "Reject" }).click();
  await expect(decision.getByText("Rejected", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete incident", exact: true })).toBeEnabled();
});
