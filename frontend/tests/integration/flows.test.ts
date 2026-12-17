import { request } from "node:http";
import { beforeAll, describe, expect, inject, it, vi } from "vitest";
import { api, ApiError } from "../../src/lib/api.ts";
import type { Incident, TriageRun } from "../../src/types/api.ts";

const base = inject("base");
const realFetch = globalThis.fetch;

beforeAll(() => {
  // The client asks for "/api/..."; in a browser the page's origin completes that.
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => realFetch(base + path, init));
});

const status = async (work: Promise<unknown>) => {
  const error = await work.then(() => null, (e: unknown) => e);
  if (!(error instanceof ApiError)) throw new Error(`expected an ApiError, got ${String(error)}`);
  return error.status;
};

describe("API client against the real backend through the Vite proxy", () => {
  let incident: Incident;
  let run: TriageRun;

  it("reads health and the scenario list", async () => {
    expect(await api.health()).toEqual({ status: "ok", mode: "mock" });
    expect((await api.scenarios()).scenarios.map((s) => s.id)).toContain("memory_leak");
  });

  it("simulates an incident and reads its telemetry, without labels", async () => {
    incident = await api.simulate("memory_leak", 42, "clean");
    expect(incident.status).toBe("open");
    expect(incident).not.toHaveProperty("ground_truth");
    expect((await api.metrics(incident.correlation_id)).length).toBeGreaterThan(0);
    expect((await api.logs(incident.correlation_id)).length).toBeGreaterThan(0);
    expect((await api.anomalies(incident.id)).windows.length).toBeGreaterThan(0);
  });

  it("triages to a plan that waits for a person", async () => {
    run = await api.triage(incident.id);
    expect(run.status).toBe("pending_approval");
    expect(run.tool_calls.every((c) => c.permission === "read")).toBe(true);
  });

  it("refuses a second triage and an early reveal", async () => {
    expect(await status(api.triage(incident.id))).toBe(409);
    expect(await status(api.reveal(incident.id))).toBe(409);
  });

  it("refuses a blank approver, the agent as approver, a changed plan and an unapproved resume", async () => {
    const body = { decision: "approved" as const, approver: "priya", comment: "", plan_hash: run.approval!.plan_hash };
    for (const bad of [{ approver: "   " }, { approver: "agent" }, { plan_hash: "not-the-plan" }]) {
      expect(await status(api.decide(run.id, { ...body, ...bad }))).toBeGreaterThanOrEqual(400);
    }
    expect(await status(api.resume(run.id))).toBeGreaterThanOrEqual(400);
    expect((await api.incident(incident.id)).status).toBe("open");
  });

  it("executes only after approval, and the audit rows pair with the tool calls in order", async () => {
    await api.decide(run.id, { decision: "approved", approver: "priya", comment: "looks right", plan_hash: run.approval!.plan_hash });
    const done = await api.resume(run.id);
    expect(done.status).toBe("executed");
    expect((await api.incident(incident.id)).status).toBe("mitigated");
    const rows = (await api.audit(incident.correlation_id)).filter((r) => r.action.startsWith("tool:"));
    expect(rows.map((r) => r.action.slice(5))).toEqual(done.tool_calls.map((c) => c.tool));
    expect((await api.reveal(incident.id)).runs[0]?.runbook_correct).toBe(true);
  });

  it("rejecting executes nothing", async () => {
    const other = await api.simulate("upstream_cascade", 42, "clean");
    const pending = await api.triage(other.id);
    const rejected = await api.decide(pending.id, { decision: "rejected", approver: "sam", comment: "", plan_hash: pending.approval!.plan_hash });
    expect(rejected.status).toBe("rejected");
    expect(rejected.tool_calls.some((c) => c.permission === "write")).toBe(false);
    expect((await api.incident(other.id)).status).toBe("open");
  });

  it("reports guardrails and an evaluation", async () => {
    expect((await api.guardrails()).filter((g) => g.status === "fail")).toEqual([]);
    const evaluation = await api.evaluation(1);
    expect(evaluation.profiles.hard.triage).toBeDefined();
  });

  it("keeps the backend's Host check behind the proxy", async () => {
    const { port } = new URL(base);
    const code = await new Promise<number>((done, fail) => {
      request({ host: "localhost", port, path: "/api/health", headers: { Host: "evil.example" } }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      }).on("error", fail).end();
    });
    expect(code).toBeGreaterThanOrEqual(400);
  });
});
