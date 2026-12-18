import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const ROOT = resolve(import.meta.dirname, "../..");
export const PYTHON = resolve(ROOT, process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");

/** A throwaway backend on a fresh database, so tests never touch data/sentinelops.db. */
export async function startBackend(port: number, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sentinel-test-"));
  const child = spawn(PYTHON, ["-m", "sentinelops", "--port", String(port)], {
    cwd: ROOT,
    stdio: "ignore",
    env: { ...process.env, SENTINEL_DB_PATH: join(dir, "test.db"), SENTINEL_REASONER: "rules", ...env },
  });
  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    const exited = child.exitCode === null ? new Promise((done) => child.once("exit", done)) : null;
    child.kill();
    await exited;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      /* Windows can hold the database a moment longer; it is in the temp folder. */
    }
  };
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break;
    if (await fetch(`${url}/health`).then((r) => r.ok, () => false)) return { url, stop };
    await sleep(250);
  }
  await stop();
  throw new Error(`Backend did not start on port ${port}`);
}

export const freePort = () =>
  new Promise<number>((done, fail) => {
    import("node:net").then(({ createServer }) => {
      const server = createServer();
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => (address && typeof address === "object" ? done(address.port) : fail(new Error("no port"))));
      });
    });
  });
