import { motion } from "framer-motion";
import { CircleCheck, CircleHelp, CircleX, FlaskConical, Info, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../lib/api.ts";
import { errorText, profileName, sentence } from "../lib/format.ts";
import type { Evaluation, Guardrail, Profile, TriageScore } from "../types/api.ts";
import { Button, Heading, ICON, Segmented, useToast } from "./ui.tsx";

const DETECTORS = [
  { key: "ensemble", label: "Ensemble", color: "#1e47b8" },
  { key: "iforest", label: "Isolation Forest", color: "#b9b3a6" },
  { key: "ewma", label: "EWMA", color: "#76705f" },
];

const GUARD: Record<Guardrail["status"], { icon: typeof Info; tone: string; word: string }> = {
  ok: { icon: CircleCheck, tone: "text-good", word: "Passing" },
  fail: { icon: CircleX, tone: "text-bad", word: "Failing" },
  unknown: { icon: CircleHelp, tone: "text-warn", word: "Unknown" },
  warn: { icon: TriangleAlert, tone: "text-warn", word: "Warning" },
  info: { icon: Info, tone: "text-faint", word: "Setting" },
};

// The API has no live check for these, so they are stated, not shown as passing.
const BY_DESIGN = [
  ["Audit log is append-only", "SQLite triggers block update and delete."],
  ["Labels never reach the agent", "Triage gets ids and the service name only."],
  ["Repeat triage is refused", "TriageRunner raises a conflict, shown as HTTP 409."],
];

export function Scorecard({ guards, evaluation, onEvaluation }: {
  guards: Guardrail[] | null;
  evaluation: Evaluation | null;
  onEvaluation: (e: Evaluation | null) => void;
}) {
  const toast = useToast();
  const [seeds, setSeeds] = useState(5);
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    try {
      onEvaluation(await api.evaluation(seeds));
    } catch (e) {
      toast(errorText(e), "bad");
    } finally {
      setRunning(false);
    }
  }

  const live = (guards ?? []).filter((g) => g.status !== "info");
  const settings = (guards ?? []).filter((g) => g.status === "info");

  return (
    <div className="space-y-8">
      <header className="rise flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-xl">
          <h1 className="display text-4xl sm:text-5xl">Scorecard</h1>
          <p className="mt-2 text-dim">How often triage gets the first action right on seeds it never saw, and what stops it acting alone</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Segmented legend="Seeds per scenario" value={seeds} onChange={setSeeds} options={[1, 5, 20].map((n) => ({ value: n, label: String(n) }))} />
          <Button tone="primary" busy={running} onClick={run} className="min-h-11">
            {!running && <FlaskConical {...ICON} />}{running ? "Evaluating" : "Run evaluation"}
          </Button>
        </div>
      </header>

      {running && (
        <div className="h-0.5 w-full overflow-hidden bg-raised" role="progressbar" aria-label="Evaluation running">
          <motion.div className="h-full w-1/3 bg-live" animate={{ x: ["-100%", "300%"] }} transition={{ repeat: Infinity, duration: 1.4, ease: "easeInOut" }} />
        </div>
      )}

      {evaluation ? (
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button onClick={() => onEvaluation(null)}><X {...ICON} />Close results</Button>
          </div>
          <Results data={evaluation} />
        </div>
      ) : (
        <div className="threshold-rule py-8">
          <p className="display text-2xl text-dim">{running ? "Scoring held-out seeds" : "No results yet"}</p>
          <p className="mt-1 text-sm text-faint">{running ? "20 seeds can take a minute" : "Run the evaluation to score detection, runbook retrieval and triage"}</p>
        </div>
      )}

      <section className="grid gap-x-12 gap-y-8 lg:grid-cols-2" aria-label="Guardrails">
        <div>
          <Heading aside={<span className="text-xs text-faint">Read from the audit log</span>}>Checked live</Heading>
          {!guards && <p className="mt-2 text-sm text-faint">Loading checks</p>}
          <ul className="mt-2 divide-y divide-line">
            {live.map((g) => {
              const { icon: Icon, tone, word } = GUARD[g.status];
              return (
                <li key={g.name} className="flex gap-3 py-3">
                  <Icon size={18} strokeWidth={1.75} className={`mt-0.5 shrink-0 ${tone}`} aria-label={word} />
                  <div className="min-w-0"><p className="text-sm font-semibold">{g.name}</p><p className="text-sm text-dim">{g.detail}</p></div>
                </li>
              );
            })}
          </ul>
        </div>
        <div>
          <Heading aside={<span className="text-xs text-faint">Covered by tests, not checked live</span>}>Enforced in code</Heading>
          <ul className="mt-2 divide-y divide-line">
            {BY_DESIGN.map(([name, text]) => (
              <li key={name} className="py-3"><p className="text-sm font-semibold">{name}</p><p className="text-sm text-dim">{text}</p></li>
            ))}
          </ul>
          <dl className="threshold-rule mt-2 pt-3 text-sm">
            {settings.map((g) => (
              <div key={g.name} className="flex justify-between gap-3 py-1">
                <dt className="text-faint">{g.name}</dt><dd className="text-right font-mono text-xs leading-5 text-dim">{g.detail}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </div>
  );
}

function Results({ data }: { data: Evaluation }) {
  const [profile, setProfile] = useState<Profile>("hard");
  const result = data.profiles[profile];
  const scenarios = Object.keys(result.retrieval);
  const recall = scenarios.map((scenario) => ({
    scenario: sentence(scenario),
    ...Object.fromEntries(DETECTORS.map((d) => [d.key, result.by_scenario.find((r) => r.scenario === scenario && r.detector === d.key)?.recall ?? 0])),
  }));
  const main = data.profiles.hard.triage;
  const others: [string, TriageScore][] = [
    ["Clean telemetry, matched baseline", data.profiles.clean.triage],
    ["Noisy telemetry, matched baseline", main],
    ["Noisy telemetry, clean baseline (mismatch)", data.mismatched_baseline],
  ];

  return (
    <div className="space-y-4">
      <div className="rise panel grid gap-6 p-6 lg:grid-cols-[auto_1fr] lg:gap-12">
        <div>
          <p className={`figure-num text-7xl leading-none sm:text-8xl ${main.right_action === main.fault_runs ? "text-ink" : "text-warn"}`}>
            {main.right_action}<span className="text-faint">/{main.fault_runs}</span>
          </p>
          <p className="mt-2 max-w-56 text-sm text-dim">faulty runs given the right first action, noisy telemetry</p>
        </div>
        <div className="min-w-0 self-center overflow-x-auto" tabIndex={0} role="region" aria-label="Triage by setup">
          <table className="w-full text-sm">
            <thead className="text-xs text-faint">
              <tr><th scope="col" className="py-2 text-left font-medium">Seeds {data.seeds[0]} to {data.seeds[1] - 1}, simulated</th><th scope="col" className="px-3 text-right font-medium">Right action</th><th scope="col" className="text-right font-medium">Healthy runs given a plan</th></tr>
            </thead>
            <tbody>
              {others.map(([name, score]) => (
                <tr key={name} className="border-t border-line">
                  <td className="py-3">{name}</td>
                  <td className="px-3 text-right font-mono">{score.right_action}/{score.fault_runs}</td>
                  <td className={`text-right font-mono ${score.healthy_plans ? "text-warn" : "text-good"}`}>{score.healthy_plans}/{score.healthy_runs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3 pt-4">
        <ul className="flex flex-wrap gap-4 text-xs text-dim" aria-label="Legend">
          {DETECTORS.map((d) => (
            <li key={d.key} className="flex items-center gap-2">
              <svg width="10" height="10" aria-hidden="true"><rect width="10" height="10" rx="2" fill={d.color} /></svg>{d.label}
            </li>
          ))}
        </ul>
        <div className="w-56">
          <Segmented<Profile> legend="Telemetry below" value={profile} onChange={setProfile}
            options={[{ value: "clean", label: "Clean" }, { value: "hard", label: "Noisy" }]} />
        </div>
      </div>

      <Grouped title="Recall by scenario" data={recall} x="scenario" />

      <div className="grid gap-4 2xl:grid-cols-[3fr_2fr]">
        <Table title="Detectors" head={["Detector", "Precision", "Recall", "F1", "Time to detect", "Missed runs", "False windows per healthy run"]}
          rows={DETECTORS.flatMap((d) => {
            const v = result.detection[d.key];
            return v ? [[d.label, v.precision.toFixed(2), v.recall.toFixed(2), v.f1.toFixed(2), v.mean_ttd_s === null ? "-" : `${v.mean_ttd_s.toFixed(1)} s`, String(v.missed_runs), v.false_windows_per_healthy_run.toFixed(2)]] : [];
          })} />
        <Table title={`Runbook retrieval, ${profileName(profile).toLowerCase()}`} head={["Scenario", "Top 1", "Top 3", "Top 1, text only", "Top 1, no logs"]} heat
          rows={scenarios.map((key) => {
            const r = result.retrieval[key]!;
            return [sentence(key), r.top1.toFixed(2), r.top3.toFixed(2), r.top1_text_only.toFixed(2), r.top1_no_logs.toFixed(2)];
          })} />
      </div>
    </div>
  );
}

function Grouped({ title, data, x }: { title: string; data: object[]; x: string }) {
  return (
    <figure className="panel min-w-0 p-5">
      <figcaption className="text-[15px] font-semibold">{title}</figcaption>
      <div className="mt-4 h-72 min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 16, right: 0, bottom: 0, left: -24 }} barGap={2}>
            <CartesianGrid stroke="rgba(40,34,24,0.12)" vertical={false} />
            <XAxis dataKey={x} tick={{ fill: "#46423a", fontSize: 11 }} tickLine={false} axisLine={false} interval={0} />
            <YAxis domain={[0, 1]} tick={{ fill: "#5d584e", fontSize: 11 }} tickLine={false} axisLine={false} />
            <Tooltip cursor={{ fill: "rgba(40,34,24,0.06)" }} formatter={(v) => Number(v).toFixed(3)}
              itemStyle={{ color: "#201d18" }} contentStyle={{ background: "#fdfbf6", border: "1px solid rgba(40,34,24,0.25)", borderRadius: 10, fontSize: 12 }} />
            {DETECTORS.map((d) => (
              <Bar key={d.key} dataKey={d.key} name={d.label} fill={d.color} radius={[4, 4, 0, 0]} maxBarSize={40} isAnimationActive={false}>
                {d.key === "ensemble" && <LabelList dataKey={d.key} position="top" fill="#201d18" fontSize={11} formatter={(v) => Number(v).toFixed(2)} />}
              </Bar>
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

function Table({ title, head, rows, heat = false }: { title: string; head: string[]; rows: string[][]; heat?: boolean }) {
  return (
    <div className="panel min-w-0 p-5">
      <h3 className="text-[15px] font-semibold">{title}</h3>
      <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label={title}>
        <table className="w-full text-xs">
          <thead className="text-faint">
            <tr>{head.map((h, i) => <th key={h} scope="col" className={`py-1.5 font-medium ${i ? "px-2 text-right" : "text-left"}`}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row[0]} className="border-t border-line">
                {row.map((cell, i) => (
                  <td key={i} className={i ? `px-2 py-2 text-right font-mono ${heat && Number(cell) < 1 ? "text-warn" : ""}` : "py-2 pr-2 font-medium"}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {heat && <p className="mt-1 text-[11px] text-faint">Scores below 1.00 are amber</p>}
    </div>
  );
}
