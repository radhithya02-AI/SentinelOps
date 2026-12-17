import { createServer } from "vite";
import type { TestProject } from "vitest/node";
import { freePort, startBackend } from "../backend-process.ts";

declare module "vitest" {
  export interface ProvidedContext {
    base: string;
  }
}

/** A real backend behind the real Vite proxy. */
export default async function setup(project: TestProject) {
  const backend = await startBackend(await freePort());
  process.env.SENTINEL_API = backend.url; // read when vite.config.ts loads; also disables auto-start
  const vite = await createServer({ server: { port: 0 }, logLevel: "silent" });
  await vite.listen();
  project.provide("base", vite.resolvedUrls!.local[0]!.replace(/\/$/, ""));
  return async () => {
    await vite.close();
    await backend.stop();
  };
}
