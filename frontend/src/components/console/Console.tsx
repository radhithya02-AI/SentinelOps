import { Trash2, X } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import type { Link } from "../../lib/connection.ts";
import { api, hosted } from "../../lib/api.ts";
import { errorText, OPEN_RUNS, profileName } from "../../lib/format.ts";
import { usePoll } from "../../lib/usePoll.ts";
import type { Anomalies, Incident, LogRecord, MetricSample } from "../../types/api.ts";
import { Button, ICON, SeverityBadge, useToast } from "../ui.tsx";
import { Decision } from "./Decision.tsx";
import { ConfirmDelete, Launcher } from "./Rail.tsx";
import { Telemetry } from "./Telemetry.tsx";

export interface TelemetryData {
  id: string;
  metrics: MetricSample[];
  logs: LogRecord[];
  anomalies: Anomalies;
}

export function Console({ incidents, loaded, link, selected, onClose, onCreated, onDelete, refreshQueue }: {
  incidents: Incident[];
  loaded: boolean;
  link: Link;
  selected: string | null;
  onClose: () => void;
  onCreated: (id: string, fresh: boolean) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  refreshQueue: () => Promise<void>;
}) {
  const [telemetry, setTelemetry] = useState<TelemetryData | null>(null);
  // Holds an incident id, so a prompt left open never carries over to the next incident.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [retry, setRetry] = useState({ attempt: 0, reason: "" });
  const incident = incidents.find((i) => i.id === selected) ?? null;
  const cid = incident?.correlation_id ?? null;

  // Telemetry never changes once simulated, so it is loaded once per incident.
  useEffect(() => {
    if (!selected || !cid) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    Promise.all([api.metrics(cid), api.logs(cid), api.anomalies(selected)])
      .then(([metrics, logs, anomalies]) => {
        if (current) setTelemetry({ id: selected, metrics, logs, anomalies });
      })
      .catch((e) => {
        // A background load: say so in the panel and try again, rather than raise a toast.
        if (current) timer = setTimeout(() => setRetry((r) => ({ attempt: r.attempt + 1, reason: errorText(e) })), 3000);
      });
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [selected, cid, retry.attempt]);

  const activity = usePoll(cid, () => Promise.all([api.runs(cid!), api.audit(cid!)]), 3000);
  const [incidentRuns = [], audit = []] = activity.data ?? [];
  const run = incidentRuns.filter((r) => r.incident_id === selected).at(-1) ?? null;
  const ready = telemetry && telemetry.id === selected ? telemetry : null;

  async function refresh() {
    await Promise.all([activity.refresh(), refreshQueue()]);
  }

  if (link === "offline" && !incident) return <Offline />;
  if (!incident) {
    if (!loaded) return <p className="text-sm text-faint">{link === "online" ? "Loading" : "Connecting to the backend"}</p>;
    return (
      <div className="mx-auto max-w-4xl space-y-8 py-4 lg:py-12">
        <header className="rise space-y-3">
          <h1 className="display text-4xl text-balance sm:text-6xl">Break a service. Watch it get caught</h1>
          <p className="max-w-xl text-base text-dim">SentinelOps scores the telemetry, names the fault and proposes a fix. Nothing changes until you approve it.</p>
        </header>
        <div className="rise panel p-5 sm:p-6" style={{ "--i": 1 } as CSSProperties}>
          <Launcher incidents={incidents} onReady={onCreated} />
        </div>
        <ol className="rise threshold-rule grid gap-4 pt-4 sm:grid-cols-4" style={{ "--i": 2 } as CSSProperties}>
          {[["Detect", "Every time step is scored"], ["Explain", "Runbooks are cited with scores"], ["Approve", "You decide, by name"], ["Execute", "Simulated, and written to the audit log"]].map(([name, text]) => (
            <li key={name}><p className="display text-base">{name}</p><p className="mt-1 text-sm text-faint">{text}</p></li>
          ))}
        </ol>
      </div>
    );
  }

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_376px]">
      <section className="min-w-0 space-y-4" aria-label="Telemetry">
        <header key={incident.id} className="rise space-y-2">
          <div className="flex items-start justify-between gap-3">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-dim">
            <SeverityBadge severity={incident.severity} />
            <span className="font-medium text-ink">{incident.service}</span>
            {ready && <span>{profileName(ready.anomalies.profile)} telemetry</span>}
            <span className="font-mono text-xs text-faint">{incident.id}</span>
          </p>
          <div className="flex shrink-0 gap-2">
            <Button label="Delete incident" className="w-10 !px-0" disabled={Boolean(run && OPEN_RUNS.includes(run.status))}
              onClick={() => setConfirming(incident.id)}><Trash2 {...ICON} /></Button>
            <Button label="Close incident" className="w-10 !px-0" onClick={onClose}><X {...ICON} /></Button>
          </div>
          </div>
          {confirming === incident.id && (
            <ConfirmDelete service={incident.service} busy={deleting} className="max-w-sm" onCancel={() => setConfirming(null)}
              onConfirm={async () => {
                setDeleting(true);
                await onDelete(incident.id);
                setDeleting(false);
                setConfirming(null);
              }} />
          )}
          <h1 className="display text-3xl text-balance sm:text-[40px] sm:leading-[1.1]">{incident.title}</h1>
        </header>
        {ready ? (
          <Telemetry key={`telemetry-${ready.id}`} data={ready} incident={incident} run={run} />
        ) : (
          <div className="panel grid h-[480px] place-items-center p-5 text-center text-sm text-faint">
            {retry.reason ? `Loading telemetry again. Last try: ${retry.reason}` : "Loading telemetry"}
          </div>
        )}
      </section>
      <div className="min-w-0">
        <Decision key={incident.id} incident={incident} run={run} audit={audit} loaded={activity.data !== null} refresh={refresh} />
      </div>
    </div>
  );
}

const COMMAND = "npm --prefix frontend run dev";

export function Offline() {
  const toast = useToast();
  if (hosted()) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 py-4 lg:py-16" role="alert">
        <h1 className="display text-4xl sm:text-5xl">Waking the demo backend</h1>
        <p className="text-dim">A sleeping free server can take about a minute to start. This page reconnects on its own.</p>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-2xl space-y-4 py-4 lg:py-16" role="alert">
      <h1 className="display text-4xl sm:text-5xl">The backend is not answering</h1>
      <p className="text-dim">Run this from the project folder. It starts both servers, and this page reconnects on its own.</p>
      <div className="panel flex flex-wrap items-center gap-3 p-3 pl-5">
        <code className="min-w-0 flex-1 font-mono text-sm break-all">{COMMAND}</code>
        <Button onClick={() => navigator.clipboard.writeText(COMMAND).then(() => toast("Command copied"), () => toast("Copy failed", "bad"))}>Copy</Button>
      </div>
    </div>
  );
}
