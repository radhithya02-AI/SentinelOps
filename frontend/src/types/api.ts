// Mirrors sentinelops/schemas.py and the response shapes in sentinelops/api.py.

export type Profile = "clean" | "hard";
export type Severity = "sev1" | "sev2" | "sev3";
export type IncidentStatus = "open" | "mitigated" | "resolved";
export type MetricName =
  | "latency_p99_ms"
  | "error_rate"
  | "thread_pool_utilization"
  | "heap_used_ratio"
  | "request_rate_rps";
export type LogLevel = "INFO" | "WARN" | "ERROR" | "FATAL";
export type RunStatus =
  | "running"
  | "pending_approval"
  | "approved"
  | "executed"
  | "rejected"
  | "escalated"
  | "no_anomaly"
  | "failed";

export interface Session {
  required: boolean;
  username: string | null;
}

export interface Signed {
  token: string;
  username: string;
}

export interface Scenarios {
  scenarios: { id: string; service: string }[];
  profiles: Profile[];
}

export interface Incident {
  id: string;
  opened_at: string;
  correlation_id: string;
  service: string;
  title: string;
  severity: Severity;
  status: IncidentStatus;
}

export interface MetricSample {
  ts: string;
  name: MetricName;
  value: number;
}

export interface LogRecord {
  id: string;
  ts: string;
  level: LogLevel;
  message: string;
}

export interface AnomalyWindow {
  id: string;
  start: string;
  end: string;
  signals: string[];
  score: number;
}

export interface Anomalies {
  profile: Profile;
  times: string[];
  scores: number[];
  windows: AnomalyWindow[];
}

export interface ToolCall {
  ts: string;
  tool: string;
  permission: "read" | "write";
  arguments: Record<string, string | number>;
  outcome: "ok" | "denied" | "error";
  detail: string;
}

export interface TriageRun {
  id: string;
  incident_id: string;
  status: RunStatus;
  reason: string;
  steps_taken: number;
  signals: { signal: string; typical: number; peak: number }[];
  candidates: { runbook_id: string; title: string; score: number; matched_signals: string[] }[];
  finding: {
    root_cause: string;
    confidence: number;
    runbook_id: string;
    evidence: string[];
    reasoner: string;
  } | null;
  plan: {
    actions: { tool: string; service: string; replicas: number | null }[];
    runbook_steps: string[];
  } | null;
  approval: {
    status: "pending_approval" | "approved" | "rejected" | "executed";
    plan_hash: string;
    approver: string | null;
    comment: string;
  } | null;
  tool_calls: ToolCall[];
}

export interface AuditTrace {
  id: string;
  ts: string;
  actor: string;
  action: string;
  target: string;
  details: Record<string, string | number>;
}

export interface Reveal {
  ground_truth: {
    scenario: string;
    fault_start: string;
    fault_end: string;
    root_cause: string;
    runbook_id: string;
  };
  runs: { id: string; status: RunStatus; runbook_correct: boolean }[];
}

export interface Guardrail {
  name: string;
  status: "ok" | "fail" | "unknown" | "info" | "warn";
  detail: string;
}

export interface TriageScore {
  fault_runs: number;
  right_action: number;
  healthy_runs: number;
  healthy_plans: number;
}

export interface DetectorScore {
  precision: number;
  recall: number;
  f1: number;
  mean_ttd_s: number | null;
  missed_runs: number;
  false_windows_per_healthy_run: number;
}

export interface ProfileScore {
  runs: number;
  detection: Record<string, DetectorScore>;
  by_scenario: { scenario: string; detector: string; recall: number; mean_ttd_s: number | null }[];
  retrieval: Record<string, { top1: number; top3: number; top1_text_only: number; top1_no_logs: number }>;
  triage: TriageScore;
}

export interface Evaluation {
  seeds: [number, number];
  profiles: Record<Profile, ProfileScore>;
  mismatched_baseline: TriageScore;
}
