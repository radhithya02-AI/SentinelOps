export interface Child {
  exited(): boolean;
  kill(): void;
}

export interface BackendDeps {
  healthy(): Promise<boolean>;
  start(): Child | null;
  log(message: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/**
 * Keeps one backend answering: `ensure()` starts it when nothing does, and resolves once it is
 * healthy, has exited, or `timeoutMs` has passed. Concurrent calls share one attempt.
 */
export function supervisor(deps: BackendDeps, { timeoutMs = 20_000, pollMs = 250, cooldownMs = 5_000 } = {}) {
  let child: Child | null = null;
  let pending: Promise<void> | null = null;
  let startedAt = -Infinity;
  let crashes = 0;

  async function run() {
    if (await deps.healthy()) return void (crashes = 0);
    if (!child || child.exited()) {
      if (crashes >= 3) return;
      // A backend that dies at once (port taken, broken install) must not be respawned in a loop.
      if (deps.now() - startedAt < cooldownMs) return;
      startedAt = deps.now();
      child = deps.start();
    }
    for (let waited = 0; child && waited < timeoutMs; waited += pollMs) {
      if (await deps.healthy()) return;
      if (child.exited()) {
        const giveUp = ++crashes >= 3 ? " Not trying again: fix it, then restart this command." : "";
        return deps.log(`The backend exited during startup; see its output above.${giveUp}`);
      }
      await deps.sleep(pollMs);
    }
    if (child) deps.log("The backend has not answered yet; the page will reconnect when it does.");
  }

  return {
    ensure: () => (pending ??= run().finally(() => (pending = null))),
    stop: () => child?.kill(),
  };
}
