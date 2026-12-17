import type { MetricName, RunStatus } from "../types/api";

export const clock = (ts: string) => ts.slice(11, 19);
export const words = (text: string) => text.replaceAll("_", " ");
export const sentence = (text: string) => words(text).replace(/^./, (c) => c.toUpperCase());
export const profileName = (p: string) => (p === "hard" ? "Noisy" : "Clean");
export const percent = (v: number) => `${(v * 100).toFixed(1)}%`;
export const OPEN_RUNS: RunStatus[] = ["running", "pending_approval", "approved"];
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const METRICS: Record<MetricName, { label: string; show: (v: number) => string }> = {
  latency_p99_ms: { label: "p99 latency", show: (v) => `${Math.round(v)} ms` },
  error_rate: { label: "Error rate", show: percent },
  thread_pool_utilization: { label: "Thread pool", show: percent },
  heap_used_ratio: { label: "Heap used", show: percent },
  request_rate_rps: { label: "Request rate", show: (v) => `${Math.round(v)} req/s` },
};

/** Signals are metric names or log counts such as error_logs. */
export const signalName = (s: string) => METRICS[s as MetricName]?.label ?? sentence(s);
export const signalValue = (s: string, v: number) =>
  METRICS[s as MetricName]?.show(v) ?? `${v} ${v === 1 ? "line" : "lines"}`;
