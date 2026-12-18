import type {
  Anomalies, AuditTrace, Evaluation, Guardrail, Incident, LogRecord, MetricSample, Profile,
  Reveal, Scenarios, Session, Signed, TriageRun,
} from "../types/api";
import { getToken, unauthorized } from "./session.ts";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** FastAPI sends `detail` as a string, or as a list of problems on 422. */
function detailOf(body: unknown, fallback: string): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail.map((d: { loc?: unknown[]; msg?: string }) => `${d.loc?.at(-1) ?? "field"}: ${d.msg}`).join("; ");
  }
  return fallback;
}

const RETRY_MS = 600;

/** True when the build points at a hosted backend: the public demo. */
export const hosted = () => Boolean(import.meta.env.VITE_API_BASE_URL);
const base = () => import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, "") || "/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Reads are safe to repeat, so a blip (a server restarting, a dropped socket) is retried once.
  // Writes are never repeated.
  const attempts = init?.method && init.method !== "GET" ? 1 : 2;
  const token = getToken();
  if (token) {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    init = { ...init, headers };
  }
  let response: Response | null = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) await new Promise((done) => setTimeout(done, RETRY_MS));
    // A health check that hangs counts as a miss; long reads such as the evaluation have no limit.
    const signal = path === "/health" ? AbortSignal.timeout(8000) : undefined;
    response = await fetch(`${base()}${path}`, signal ? { ...init, signal } : init).catch(() => null);
    if (response && ![502, 503, 504].includes(response.status)) break;
  }
  if (!response) {
    throw new ApiError(0, hosted()
      ? "Cannot reach the demo backend. It may still be waking up."
      : "Cannot reach the app server. Is `npm run dev` still running?");
  }
  if (response.status === 204) return undefined as T;
  const body: unknown = await response.json().catch(() => null);
  // A token the server no longer knows (it restarted, or the session ended): back to sign-in.
  if (response.status === 401 && token && !path.startsWith("/auth/")) unauthorized();
  if (!response.ok) throw new ApiError(response.status, detailOf(body, response.statusText));
  // A static host answers an unknown path with index.html, which is not the API.
  if (body === null) throw new ApiError(response.status, "No API at this address. Check VITE_API_BASE_URL.");
  return body as T;
}

const post = <T>(path: string, body?: object) =>
  request<T>(path, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

const ALL = "limit=10000"; // the default of 1000 would cut telemetry and audit rows short

export const api = {
  health: () => request<{ status: string; mode: string }>("/health"),
  session: () => request<Session>("/auth/session"),
  signUp: (username: string, password: string) => post<Signed>("/auth/signup", { username, password }),
  signIn: (username: string, password: string) => post<Signed>("/auth/signin", { username, password }),
  signOut: () => post<undefined>("/auth/signout"),
  deleteIncident: (id: string) => request<undefined>(`/incidents/${id}`, { method: "DELETE" }),
  scenarios: () => request<Scenarios>("/scenarios"),
  incidents: () => request<Incident[]>(`/incidents?${ALL}`),
  incident: (id: string) => request<Incident>(`/incidents/${id}`),
  simulate: (scenario: string, seed: number, profile: Profile) =>
    post<Incident>(`/simulate/${scenario}?${new URLSearchParams({ seed: String(seed), profile })}`),
  metrics: (cid: string) => request<MetricSample[]>(`/metrics?correlation_id=${cid}&${ALL}`),
  logs: (cid: string) => request<LogRecord[]>(`/logs?correlation_id=${cid}&${ALL}`),
  anomalies: (id: string) => request<Anomalies>(`/incidents/${id}/anomalies`),
  runs: (cid?: string) => request<TriageRun[]>(`/triage?${cid ? `correlation_id=${cid}&` : ""}${ALL}`),
  audit: (cid: string) => request<AuditTrace[]>(`/audit?correlation_id=${cid}&${ALL}`),
  triage: (id: string) => post<TriageRun>(`/incidents/${id}/triage`),
  decide: (runId: string, body: { decision: "approved" | "rejected"; approver: string; comment: string; plan_hash: string }) =>
    post<TriageRun>(`/triage/${runId}/decision`, body),
  resume: (runId: string) => post<TriageRun>(`/triage/${runId}/resume`),
  reveal: (id: string) => request<Reveal>(`/incidents/${id}/reveal`),
  guardrails: () => request<Guardrail[]>("/guardrails"),
  evaluation: (seeds: number) => request<Evaluation>(`/evaluation?seeds=${seeds}`),
};
