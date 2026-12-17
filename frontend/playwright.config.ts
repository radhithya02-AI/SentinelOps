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
  ],
});
