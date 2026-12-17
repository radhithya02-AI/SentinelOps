import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createLogger, defineConfig, type Plugin, type ProxyOptions } from "vite";
import { supervisor } from "./dev/backend.ts";

// 127.0.0.1, not localhost: uvicorn listens on IPv4 only. The browser's Host header is
// forwarded unchanged so the backend's Host check still applies. SENTINEL_API retargets,
// and then nothing is started here.
const target = process.env.SENTINEL_API ?? "http://127.0.0.1:8000";
const managed = !process.env.SENTINEL_API;
const root = resolve(import.meta.dirname, "..");
const python = resolve(root, process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
const logger = createLogger();

const backend = supervisor({
  healthy: () => fetch(`${target}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false),
  start() {
    if (!existsSync(python)) {
      logger.warn(`Backend not running and ${python} not found. Set up .venv first (see README).`);
      return null;
    }
    logger.info("Backend not running: starting `python -m sentinelops` on port 8000");
    const child = spawn(python, ["-m", "sentinelops"], { cwd: root, stdio: "inherit" });
    let gone = false;
    child.on("exit", () => (gone = true));
    child.on("error", (e) => {
      gone = true;
      logger.error(`Backend failed to start: ${e.message}`);
    });
    return { exited: () => gone, kill: () => void child.kill() };
  },
  log: (message) => logger.warn(message),
  sleep: (ms) => sleep(ms),
  now: Date.now,
});

const proxy: Record<string, ProxyOptions> = {
  "/api": {
    target,
    rewrite: (path) => path.replace(/^\/api/, ""),
    // A backend that stops later is started again by the next request that finds it gone.
    configure: (server) => {
      server.on("error", (_error, _request, response) => {
        if (managed) void backend.ensure();
        // 503 with a reason, so the page can tell "backend down" from a real server error.
        if ("writeHead" in response && !response.headersSent) {
          response.writeHead(503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ detail: "The backend is not answering" }));
        }
      });
    },
  },
};

/** `npm run dev` alone is enough. Vite prints its address only once the API answers. */
function startBackend(): Plugin {
  const start = async () => {
    if (!managed) return;
    process.once("exit", () => backend.stop());
    await backend.ensure();
  };
  return { name: "sentinel-backend", apply: "serve", configureServer: start, configurePreviewServer: start };
}

export default defineConfig({
  plugins: [startBackend(), react(), tailwindcss()],
  server: { proxy },
  preview: { proxy },
  build: { chunkSizeWarningLimit: 900 }, // local tool: one bundle is fine
});
