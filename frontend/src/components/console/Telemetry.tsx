import { motion } from "framer-motion";
import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { clock, METRICS, sentence, signalName } from "../../lib/format.ts";
import type { Incident, MetricName, TriageRun } from "../../types/api.ts";
import { Button, Heading, ICON } from "../ui.tsx";
import type { TelemetryData } from "./Console.tsx";

const FLOOR = 0.1; // a log axis cannot show zero
const NORMAL = "#1e47b8";
const WARN = "#9d4300";
const QUIET = "#6b665c";
const AXIS = { fill: "#5d584e", fontSize: 11, fontFamily: "JetBrains Mono Variable" };

export function Telemetry({ data, incident, run }: { data: TelemetryData; incident: Incident; run: TriageRun | null }) {
  const { times, scores, windows } = data.anomalies;
  const [upto, setUpto] = useState(times.length); // how far the replay has got
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setUpto((n) => Math.min(n + 1, times.length)), 150);
    return () => clearInterval(timer);
  }, [playing, times.length]);
  useEffect(() => {
    if (playing && upto >= times.length) setPlaying(false);
  }, [playing, upto, times.length]);

  const series = useMemo(() => {
    const out = new Map<MetricName, number[]>();
    for (const m of data.metrics) {
      const values = out.get(m.name) ?? [];
      values.push(m.value);
      out.set(m.name, values);
    }
    return out;
  }, [data.metrics]);

  // Nothing past the replay position may show: not the peak, the shading or the named signals.
  const now = times[upto - 1] ?? "";
  const seen = windows.filter((w) => w.start <= now);
  const flagged = new Set(seen.flatMap((w) => w.signals));
  const shown = scores.slice(0, upto);
  const peak = Math.max(...shown, 0);
  const breach = seen.length > 0;

  const points = times.map((t, i) => ({ t, score: i < upto ? Math.max(scores[i] ?? FLOOR, FLOOR) : null }));
  const top = 10 ** Math.max(1, Math.ceil(Math.log10(Math.max(...scores, 1))));
  const ticks: number[] = [];
  for (let v = FLOOR; v <= top * 1.01; v *= 10) ticks.push(Number(v.toPrecision(1)));
  const first = seen[0] ? times.indexOf(seen[0].start) : -1;
  const turn = first >= 0 ? first / Math.max(upto - 1, 1) : 1;

  const latency = series.get("latency_p99_ms") ?? [];
  const errors = series.get("error_rate") ?? [];
  const status = run?.status === "pending_approval" ? "In review" : sentence(incident.status);

  return (
    <>
      <div className="rise panel p-5" style={{ "--i": 1 } as CSSProperties}>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className={`figure-num text-6xl leading-none sm:text-7xl ${peak >= 1 ? "text-warn" : "text-ink"}`}>{peak.toFixed(1)}×</p>
            <h2 className="mt-2 text-sm text-dim">Peak anomaly score, times the threshold</h2>
          </div>
          <p className={`text-sm ${breach ? "text-warn" : "text-dim"}`}>
            {seen[0] ? `Over threshold since ${clock(seen[0].start)} UTC` : "Within threshold"}
          </p>
        </div>
        <div className="mt-4 h-80 min-w-0" role="img" aria-label={`Anomaly score over time. Peak so far ${peak.toFixed(1)} times the threshold.`}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 8, right: 22, bottom: 0, left: -8 }}>
              <defs>
                <linearGradient id="stroke" x1="0" y1="0" x2="1" y2="0">
                  <stop offset={turn} stopColor={NORMAL} />
                  <stop offset={turn} stopColor={WARN} />
                </linearGradient>
                <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={breach ? WARN : NORMAL} stopOpacity={0.3} />
                  <stop offset="1" stopColor={breach ? WARN : NORMAL} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="rgba(40,34,24,0.12)" vertical={false} />
              {seen.map((w) => (
                <ReferenceArea key={w.id} x1={w.start} x2={w.end > now ? now : w.end} fill={WARN} fillOpacity={0.09} stroke={WARN} strokeOpacity={0.25} />
              ))}
              <XAxis dataKey="t" tickFormatter={(t: string) => t.slice(11, 16)} minTickGap={40} tick={AXIS} tickLine={false} axisLine={false} />
              <YAxis scale="log" domain={[FLOOR, top]} ticks={ticks} allowDataOverflow tickFormatter={(v: number) => `${v}x`} tick={AXIS} tickLine={false} axisLine={false} />
              <Tooltip
                cursor={{ stroke: "rgba(40,34,24,0.4)", strokeDasharray: "3 3" }}
                content={({ active, label }) => {
                  const i = times.indexOf(String(label));
                  if (!active || i < 0 || i >= upto) return null;
                  const score = scores[i] ?? 0;
                  return (
                    <div className="rounded-[10px] border border-line bg-raised px-3 py-2 text-xs shadow-lg shadow-ink/20">
                      <p className="font-mono text-faint">{clock(times[i]!)} UTC</p>
                      <p className={`font-mono text-base font-medium ${score >= 1 ? "text-warn" : "text-ink"}`}>{score.toFixed(2)}x</p>
                      {[...series].map(([name, values]) => (
                        <p key={name} className="flex justify-between gap-4 text-dim">
                          {METRICS[name].label}<span className="font-mono text-ink">{METRICS[name].show(values[i] ?? 0)}</span>
                        </p>
                      ))}
                    </div>
                  );
                }}
              />
              <ReferenceLine y={1} stroke={WARN} strokeDasharray="6 4"
                label={{ value: "threshold", position: "insideBottomLeft", fill: WARN, fontSize: 11 }} />
              <Area dataKey="score" baseValue={FLOOR} stroke="url(#stroke)" strokeWidth={2} fill="url(#fill)" isAnimationActive={false} activeDot={{ r: 4, fill: "#fdfbf6", stroke: NORMAL }} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <Button tone={playing ? "ghost" : "primary"} label={playing ? "Pause replay" : "Play replay"} className="w-28"
            onClick={() => {
              if (!playing && upto >= times.length) setUpto(1);
              setPlaying(!playing);
            }}>
            {playing ? <Pause {...ICON} /> : <Play {...ICON} />}
            {playing ? "Pause" : "Replay"}
          </Button>
          <input type="range" className="scrub min-w-0 flex-1" aria-label="Replay position" aria-valuetext={`${clock(now)} UTC`}
            min={1} max={times.length} value={upto}
            onChange={(e) => { setPlaying(false); setUpto(Number(e.target.value)); }} />
          <span className="font-mono text-xs text-dim">{clock(now)}</span>
          {upto < times.length && (
            <Button label="Show the whole incident" className="w-10 !px-0" onClick={() => { setPlaying(false); setUpto(times.length); }}>
              <RotateCcw {...ICON} />
            </Button>
          )}
        </div>
      </div>

      <dl className="grid grid-cols-3 divide-x divide-line py-2">
        <Readout label="p99 latency" value={METRICS.latency_p99_ms.show(latency[upto - 1] ?? 0)} hot={flagged.has("latency_p99_ms")} />
        <Readout label="Error rate" value={METRICS.error_rate.show(errors[upto - 1] ?? 0)} hot={flagged.has("error_rate")} />
        <Readout label="Status" value={status} hot={false} />
      </dl>

      <div className="panel p-5">
        <Heading aside={<span className="text-xs text-faint">at {clock(now)} UTC</span>}>Signals</Heading>
        <ul className="mt-2 divide-y divide-line">
          {[...series].sort((a, b) => Number(flagged.has(b[0])) - Number(flagged.has(a[0]))).map(([name, values]) => (
            <motion.li layout="position" key={name} className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] sm:gap-4">
              <span className="truncate text-sm text-dim">{METRICS[name].label}</span>
              <Spark values={values.slice(0, upto)} length={times.length} color={flagged.has(name) ? WARN : QUIET} height={32} />
              <span className={`w-20 text-right font-mono text-sm sm:w-24 ${flagged.has(name) ? "text-warn" : "text-ink"}`}>{METRICS[name].show(values[upto - 1] ?? 0)}</span>
            </motion.li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-faint">
          {flagged.size ? `Implicated: ${[...flagged].map(signalName).join(", ")}` : "No signal implicated yet"}
        </p>
      </div>

      <Logs data={data} now={now} />
    </>
  );
}

function Readout({ label, value, hot }: { label: string; value: string; hot: boolean }) {
  return (
    <div className="min-w-0 px-4 first:pl-1">
      <dt className="truncate text-xs text-faint">{label}</dt>
      <dd className={`figure-num mt-1 truncate text-2xl sm:text-3xl ${hot ? "text-warn" : "text-ink"}`}>{value}</dd>
    </div>
  );
}

function Spark({ values, color, height, length = values.length }: { values: number[]; color: string; height: number; length?: number }) {
  const data = Array.from({ length }, (_, i) => ({ v: values[i] ?? null }));
  return (
    <div className="min-w-0" aria-hidden="true">
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={data} margin={{ top: 3, right: 0, bottom: 0, left: 0 }} accessibilityLayer={false}>
          <YAxis hide domain={["dataMin", "dataMax"]} />
          <Area dataKey="v" stroke={color} strokeWidth={1.5} fill={color} fillOpacity={0.1} isAnimationActive={false} dot={false} activeDot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function Logs({ data, now }: { data: TelemetryData; now: string }) {
  const [problems, setProblems] = useState(true);
  const box = useRef<HTMLOListElement>(null);
  const lines = data.logs.filter((l) => l.ts <= now && (!problems || l.level !== "INFO"));
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [now, problems]);
  return (
    <div className="panel p-5">
      <Heading aside={
        <button type="button" aria-pressed={problems} onClick={() => setProblems(!problems)}
          className={`h-8 cursor-pointer rounded-[10px] border px-3 text-xs font-medium transition-colors ${problems ? "border-ink/35 bg-raised text-ink" : "border-line text-dim hover:text-ink"}`}>
          Warnings and errors only
        </button>
      }>
        Logs <span className="font-normal text-faint">{lines.length}</span>
      </Heading>
      <ol ref={box} tabIndex={0} aria-label="Log lines" className="mt-2 h-44 overflow-y-auto font-mono text-xs leading-6">
        {!lines.length && <li className="text-faint">No lines up to this moment</li>}
        {lines.map((l) => (
          <li key={l.id} className="flex gap-3 rounded px-1 hover:bg-ink/5">
            <span className="shrink-0 text-faint">{clock(l.ts)}</span>
            <span className={`w-11 shrink-0 font-medium ${l.level === "INFO" ? "text-faint" : l.level === "WARN" ? "text-warn" : "text-bad"}`}>{l.level}</span>
            <span className="min-w-0 break-words text-dim">{l.message}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
