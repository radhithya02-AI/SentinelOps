import { beforeEach, describe, expect, it, vi } from "vitest";
import { supervisor, type BackendDeps } from "../../dev/backend.ts";
import { api, ApiError } from "../../src/lib/api.ts";
import { nextConnection, type Connection } from "../../src/lib/connection.ts";
import { firstStep, hasAccepted, remember, ACCEPTED, TOURED } from "../../src/lib/onboarding.ts";

describe("connection state", () => {
  const after = (start: Connection, ...polls: boolean[]) => polls.reduce(nextConnection, start);
  const boot: Connection = { link: "connecting", failures: 0 };

  it("stays connecting while a backend boots, then gives up", () => {
    expect(after(boot, false, false).link).toBe("connecting");
    expect(after(boot, false, false, false).link).toBe("offline");
    expect(after(boot, false, true).link).toBe("online");
  });

  it("tolerates dropped polls once connected, and recovers", () => {
    expect(after(boot, true, false).link).toBe("online");
    expect(after(boot, true, false, false).link).toBe("online");
    expect(after(boot, true, false, false, false).link).toBe("offline");
    expect(after(boot, true, false, false, false, true).link).toBe("online");
  });
});

describe("onboarding storage", () => {
  beforeEach(() => localStorage.clear());

  it("walks a new visitor through both steps once", () => {
    expect(firstStep()).toBe("welcome");
    expect(hasAccepted()).toBe(false);
    remember(ACCEPTED);
    expect(firstStep()).toBe("tour");
    remember(TOURED);
    expect(firstStep()).toBeNull();
  });

  it("can be reset from the address bar", () => {
    remember(ACCEPTED);
    remember(TOURED);
    expect(firstStep("?reset-onboarding")).toBe("welcome");
  });
});

describe("API errors", () => {
  const reply = (status: number, body: unknown) => vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status }));

  it("passes on the backend's reason", async () => {
    reply(409, { detail: "a run is still open" });
    await expect(api.triage("x")).rejects.toEqual(new ApiError(409, "a run is still open"));
    reply(422, { detail: [{ loc: ["body", "approver"], msg: "too short" }] });
    await expect(api.health()).rejects.toThrow("approver: too short");
  });

  it("calls the hosted backend when the build names one, and rejects a page that is not the API", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com/");
    const fetched = vi.fn(async () => new Response("[]"));
    vi.stubGlobal("fetch", fetched);
    await api.incidents();
    expect(fetched).toHaveBeenCalledWith("https://api.example.com/incidents?limit=10000", undefined);
    vi.unstubAllEnvs();
    vi.stubGlobal("fetch", async () => new Response("<!doctype html>"));
    await expect(api.incidents()).rejects.toThrow("VITE_API_BASE_URL");
  });

  it("retries a read once, never a write", async () => {
    const down = vi.fn(async () => Promise.reject(new TypeError("refused")));
    vi.stubGlobal("fetch", down);
    await expect(api.scenarios()).rejects.toThrow("Cannot reach the app server");
    expect(down).toHaveBeenCalledTimes(2);
    await expect(api.triage("x")).rejects.toThrow("Cannot reach the app server");
    expect(down).toHaveBeenCalledTimes(3);
    const blip = vi.fn().mockRejectedValueOnce(new TypeError("reset")).mockResolvedValue(new Response("[]"));
    vi.stubGlobal("fetch", blip);
    await expect(api.incidents()).resolves.toEqual([]);
  });
});

describe("backend supervisor", () => {
  function fake(healthyAfter: number) {
    let checks = 0;
    let clock = 0;
    const child = { exited: vi.fn(() => false), kill: vi.fn() };
    const deps = {
      healthy: vi.fn(async () => ++checks > healthyAfter),
      start: vi.fn(() => child),
      log: vi.fn(),
      sleep: vi.fn(async (ms: number) => void (clock += ms)),
      now: () => clock,
    } satisfies BackendDeps;
    return { deps, child, later: (ms: number) => (clock += ms) };
  }

  it("leaves a running backend alone", async () => {
    const { deps } = fake(0);
    await supervisor(deps).ensure();
    expect(deps.start).not.toHaveBeenCalled();
  });

  it("starts one, shares the attempt and waits until it answers", async () => {
    const { deps } = fake(4);
    const s = supervisor(deps);
    await Promise.all([s.ensure(), s.ensure()]);
    expect(deps.start).toHaveBeenCalledTimes(1);
    expect(deps.sleep).toHaveBeenCalled();
    expect(deps.log).not.toHaveBeenCalled();
  });

  it("does not respawn a crashing backend in a loop", async () => {
    const { deps, child, later } = fake(Infinity);
    child.exited.mockReturnValue(true);
    const s = supervisor(deps);
    await s.ensure();
    await s.ensure();
    expect(deps.start).toHaveBeenCalledTimes(1);
    later(10_000);
    await s.ensure();
    expect(deps.start).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 4; i++) {
      later(10_000);
      await s.ensure();
    }
    expect(deps.start).toHaveBeenCalledTimes(3);
  });
});
