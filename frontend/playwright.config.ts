import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PYTHON, ROOT } from "./tests/backend-process.ts";

const API = "http://127.0.0.1:8766";
const WEB = "http://localhost:5180";
// Windows ships Edge, so nothing has to be downloaded there. Elsewhere: npx playwright install chromium.
const channel = process.env.PW_CHANNEL ?? (process.platform === "win32" ? "msedge" : undefined);
const db = join(mkdtempSync(join(tmpdir(), "sentinel-e2e-")), "e2e.db");
// A second pair that asks for a sign-in, as a hosted one does (tests/e2e/accounts.spec.ts).
const LOGIN_API = "http://127.0.0.1:8767";
const LOGIN_WEB = "http://localhost:5181";
const loginDb = join(mkdtempSync(join(tmpdir(), "sentinel-e2e-login-")), "login.db");

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120_000,
  workers: 1, // one backend, one database
  reporter: "list",
  use: { ...devices["Desktop Chrome"], channel, baseURL: WEB, viewport: { width: 1440, height: 900 }, trace: "retain-on-failure" },
  webServer: [
    {
      command: `"${PYTHON}" -m sentinelops --port 8766`,
      cwd: ROOT,
      url: `${API}/health`,
      env: { SENTINEL_DB_PATH: db, SENTINEL_REASONER: "rules" },
      reuseExistingServer: false,
    },
    {
      command: "npx vite --port 5180 --strictPort --bypass-lock",
      url: WEB,
      env: { SENTINEL_API: API },
      reuseExistingServer: false,
    },
    {
      command: `"${PYTHON}" -m sentinelops --port 8767`,
      cwd: ROOT,
      url: `${LOGIN_API}/health`,
      env: { SENTINEL_DB_PATH: loginDb, SENTINEL_REASONER: "rules", SENTINEL_REQUIRE_LOGIN: "true" },
      reuseExistingServer: false,
    },
    {
      command: "npx vite --port 5181 --strictPort --bypass-lock",
      url: LOGIN_WEB,
      env: { SENTINEL_API: LOGIN_API },
      reuseExistingServer: false,
    },
  ],
});
