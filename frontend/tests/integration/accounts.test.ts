import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../../src/lib/api.ts";
import { clearToken, getToken, onUnauthorized, saveToken } from "../../src/lib/session.ts";
import { freePort, startBackend } from "../backend-process.ts";

// A second backend that asks for a sign-in, as a hosted one does. The client is the real one.
let backend: Awaited<ReturnType<typeof startBackend>>;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  backend = await startBackend(await freePort(), { SENTINEL_REQUIRE_LOGIN: "true" });
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => realFetch(backend.url + path.replace(/^\/api/, ""), init));
});
afterAll(async () => {
  vi.unstubAllGlobals();
  clearToken();
  await backend.stop();
});

const status = async (work: Promise<unknown>) => {
  const error = await work.then(() => null, (e: unknown) => e);
  if (!(error instanceof ApiError)) throw new Error(`expected an ApiError, got ${String(error)}`);
  return error.status;
};

/** Becomes this person for the calls that follow. */
async function signUp(name: string) {
  const { token, username } = await api.signUp(name, "correct horse");
  saveToken(token);
  expect(username).toBe(name);
}

describe("accounts through the real client", () => {
  it("asks for a sign-in, and health stays open", async () => {
    clearToken();
    expect(await api.session()).toEqual({ required: true, username: null });
    expect((await api.health()).status).toBe("ok");
    expect(await status(api.incidents())).toBe(401);
  });

  it("keeps each person's incidents, runs and audit trail to themselves", async () => {
    await signUp("ana.int");
    const mine = await api.simulate("memory_leak", 11, "clean");
    const run = await api.triage(mine.id);
    expect((await api.incidents()).map((i) => i.id)).toEqual([mine.id]);

    await signUp("ben.int");
    expect(await api.incidents()).toEqual([]);
    expect(await status(api.incident(mine.id))).toBe(404);
    expect(await status(api.triage(mine.id))).toBe(404);
    expect(await status(api.resume(run.id))).toBe(404);
    expect(await status(api.deleteIncident(mine.id))).toBe(404);
    expect(await api.audit(mine.correlation_id)).toEqual([]);
    // The same scenario and seed is a separate incident for Ben, with his own approval to give.
    const theirs = await api.simulate("memory_leak", 11, "clean");
    expect(theirs.id).toBe(mine.id);
    const own = await api.triage(theirs.id);
    await api.decide(own.id, { decision: "approved", approver: "ben", comment: "", plan_hash: own.approval!.plan_hash });
    expect((await api.resume(own.id)).status).toBe("executed");

    await api.signIn("ana.int", "correct horse").then((s) => saveToken(s.token));
    expect((await api.incident(mine.id)).status).toBe("open");
    expect((await api.runs(mine.correlation_id)).map((r) => r.id)).toEqual([run.id]);
  });

  it("deletes an incident, but only once its run is decided, and its id is then spent", async () => {
    await signUp("cy.int");
    const incident = await api.simulate("upstream_cascade", 12, "clean");
    const run = await api.triage(incident.id);
    expect(await status(api.deleteIncident(incident.id))).toBe(409);
    await api.decide(run.id, { decision: "rejected", approver: "cy", comment: "", plan_hash: run.approval!.plan_hash });
    await expect(api.deleteIncident(incident.id)).resolves.toBeUndefined();
    expect(await api.incidents()).toEqual([]);
    expect(await status(api.simulate("upstream_cascade", 12, "clean"))).toBe(409);
    const trail = await api.audit(incident.correlation_id);
    expect(trail.at(-1)?.action).toBe("incident_deleted");
    expect(trail.some((t) => t.action === "triage_started")).toBe(true);
  });

  it("signing out ends the session for good, and a refused token is reported once", async () => {
    await signUp("di.int");
    const token = getToken()!;
    await api.signOut();
    const refused = vi.fn();
    const off = onUnauthorized(refused);
    saveToken(token); // the old token, as a stale tab would still hold it
    expect(await status(api.incidents())).toBe(401);
    expect(refused).toHaveBeenCalledOnce();
    off();
    // A wrong password is an error to show, not a lost session.
    const again = vi.fn();
    const offAgain = onUnauthorized(again);
    expect(await status(api.signIn("di.int", "not the password"))).toBe(401);
    expect(again).not.toHaveBeenCalled();
    offAgain();
  });

  it("refuses a bad username or a short password with a reason, and a name already taken", async () => {
    clearToken();
    expect(await status(api.signUp("x", "correct horse"))).toBe(422);
    expect(await status(api.signUp("fine.name", "short"))).toBe(422);
    await signUp("ed.int");
    clearToken();
    expect(await status(api.signUp("ED.int", "another pass"))).toBe(409);
  });
});
