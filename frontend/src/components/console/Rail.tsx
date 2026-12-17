import { Dices, Zap } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../../lib/api.ts";
import { clock, errorText, OPEN_RUNS, sentence } from "../../lib/format.ts";
import { usePoll } from "../../lib/usePoll.ts";
import type { Incident, Profile, TriageRun } from "../../types/api.ts";
import { Button, ICON, Segmented, SeverityBadge, STATUS_DOT, useToast } from "../ui.tsx";

/** Picks a fault and simulates it. Fills the empty console, and the sheet once there are incidents. */
export function Launcher({ incidents, onReady }: { incidents: Incident[]; onReady: (id: string) => Promise<void> }) {
  const toast = useToast();
  const id = useId();
  const options = usePoll("scenarios", api.scenarios, 5000).data;
  const [scenario, setScenario] = useState("memory_leak");
  const [profile, setProfile] = useState<Profile>("clean");
  const [seed, setSeed] = useState("42");
  const [busy, setBusy] = useState(false);
  const valid = /^\d{1,9}$/.test(seed);

  async function simulate() {
    setBusy(true);
    try {
      const incident = await api.simulate(scenario, Number(seed), profile);
      const known = incidents.some((i) => i.id === incident.id);
      await onReady(incident.id);
      toast(known ? "That scenario, telemetry and seed already exist, so it was selected" : "Incident ready", known ? "info" : "good");
    } catch (e) {
      toast(errorText(e), "bad");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="@container space-y-4">
      <fieldset>
        <legend className="mb-2 text-xs font-medium text-dim">Fault to inject</legend>
        <div className="grid gap-2 @xl:grid-cols-3">
          {(options?.scenarios ?? []).map((s) => (
            <label key={s.id} className="block cursor-pointer">
              <input type="radio" name={`${id}-scenario`} className="peer sr-only" checked={s.id === scenario} onChange={() => setScenario(s.id)} />
              <span className="block h-full rounded-[12px] border border-line px-4 py-3 transition-colors hover:border-ink/40 peer-checked:border-live peer-checked:bg-raised peer-focus-visible:outline-2 peer-focus-visible:outline-live">
                <span className="display block text-[15px]">{sentence(s.id)}</span>
                <span className="mt-1 block font-mono text-xs text-faint">{s.service}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid items-end gap-4 @xl:grid-cols-[1fr_1fr_auto]">
        <Segmented<Profile> legend="Telemetry" value={profile} onChange={setProfile}
          options={[{ value: "clean", label: "Clean" }, { value: "hard", label: "Noisy" }]} />
        <div>
          <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-dim">Seed</label>
          <div className="flex gap-2">
            <input id={id} className="field h-11 font-mono" inputMode="numeric" value={seed} aria-invalid={!valid} onChange={(e) => setSeed(e.target.value.trim())} />
            <Button label="Pick a new seed" className="min-h-11 w-11 shrink-0 !px-0" onClick={() => setSeed(String(1 + Math.floor(Math.random() * 9999)))}>
              <Dices {...ICON} />
            </Button>
          </div>
        </div>
        <Button tone="primary" className="min-h-11" busy={busy} disabled={!valid || !options} onClick={simulate}>
          {!busy && <Zap {...ICON} />}
          Simulate incident
        </Button>
      </div>
    </div>
  );
}

export function Queue({ incidents, runs, selected, loaded, onSelect }: {
  incidents: Incident[];
  runs: TriageRun[];
  selected: string | null;
  loaded: boolean;
  onSelect: (id: string) => void;
}) {
  const open = new Map(runs.filter((r) => OPEN_RUNS.includes(r.status)).map((r) => [r.incident_id, r.status]));
  const rank = (i: Incident) => (open.has(i.id) ? 0 : i.status === "open" ? 1 : 2);
  const queue = [...incidents].sort((a, b) => rank(a) - rank(b) || a.severity.localeCompare(b.severity));

  if (!queue.length) return <p className="px-2 text-sm text-faint">{loaded ? "Nothing to triage" : "Loading"}</p>;
  return (
    <ul className="max-h-56 space-y-1 overflow-y-auto lg:max-h-none" aria-label="Incident queue">
      {queue.map((i) => {
        const waiting = open.get(i.id);
        const active = i.id === selected;
        return (
          <li key={i.id}>
            <button type="button" aria-current={active || undefined} onClick={() => onSelect(i.id)}
              className={`w-full cursor-pointer rounded-[10px] border px-3 py-2 text-left transition-colors ${active ? "border-ink/25 bg-raised" : "border-transparent hover:bg-raised/60"}`}>
              <span className="flex items-center gap-2">
                <span className={`size-2 shrink-0 rounded-full ${STATUS_DOT[waiting ? "waiting" : i.status]}`} />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">{i.service}</span>
                <SeverityBadge severity={i.severity} />
              </span>
              <span className="mt-1 flex justify-between gap-2 pl-4 text-xs">
                <span className={`truncate ${waiting ? "text-hold" : "text-faint"}`}>
                  {waiting === "pending_approval" ? "Awaiting decision" : waiting === "approved" ? "Approved, not run" : sentence(i.status)}
                </span>
                <span className="font-mono text-faint">{clock(i.opened_at)}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
