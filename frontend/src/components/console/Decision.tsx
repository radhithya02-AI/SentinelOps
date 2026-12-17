import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpen, Check, Eye, Loader2, Play, Radar, ShieldCheck, TriangleAlert, UserCheck, X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { api } from "../../lib/api.ts";
import { clock, errorText, OPEN_RUNS, percent, sentence, signalName, signalValue, words } from "../../lib/format.ts";
import type { AuditTrace, Incident, Reveal, RunStatus, TriageRun } from "../../types/api.ts";
import { Button, Heading, ICON, useToast } from "../ui.tsx";
import { AuditTimeline } from "./AuditTimeline.tsx";

type Busy = "triage" | "approved" | "rejected" | "resume" | "reveal";

const OUTCOME: Record<RunStatus, { title: string; tone: string }> = {
  running: { title: "Triage running", tone: "text-live" },
  pending_approval: { title: "Awaiting approval", tone: "text-hold" },
  approved: { title: "Approved, not run", tone: "text-hold" },
  executed: { title: "Mitigated", tone: "text-good" },
  rejected: { title: "Rejected", tone: "text-bad" },
  escalated: { title: "Escalated to a person", tone: "text-warn" },
  no_anomaly: { title: "No anomaly found", tone: "text-good" },
  failed: { title: "Failed", tone: "text-bad" },
};

export function Decision({ incident, run, audit, loaded, refresh }: {
  incident: Incident;
  run: TriageRun | null;
  audit: AuditTrace[];
  loaded: boolean;
  refresh: () => Promise<void>;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<Busy | null>(null);
  const [approver, setApprover] = useState("");
  const [comment, setComment] = useState("");
  const [answer, setAnswer] = useState<Reveal | null>(null);

  async function act(kind: Busy, work: () => Promise<void>) {
    setBusy(kind);
    try {
      await work();
    } catch (e) {
      toast(errorText(e), "bad");
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  const triage = () => act("triage", async () => {
    const next = await api.triage(incident.id);
    setAnswer(null);
    toast(`Triage finished: ${words(next.status)}`);
  });

  const resume = async (runId: string) => {
    const done = await api.resume(runId);
    const ok = done.status === "executed";
    toast(ok ? "Plan executed (simulated)" : `Execution ${words(done.status)}: ${done.reason}`, ok ? "good" : "bad");
  };

  // The hash is the one on screen, so a plan that changed since is refused.
  const decide = (decision: "approved" | "rejected") => {
    if (!run?.approval) return;
    const hash = run.approval.plan_hash;
    if (!approver.trim()) {
      toast("Enter your name before deciding", "bad");
      document.getElementById("approver")?.focus();
      return;
    }
    void act(decision, async () => {
      await api.decide(run.id, { decision, approver: approver.trim(), comment, plan_hash: hash });
      if (decision === "approved") await resume(run.id);
      else toast("Plan rejected. Nothing was executed");
    });
  };

  const canTriage = incident.status === "open" && !(run && OPEN_RUNS.includes(run.status));
  const finished = run !== null && !OPEN_RUNS.includes(run.status);
  const stage = busy === "triage" ? 1 : !run ? 0 : finished ? 3 : 2;

  return (
    <aside className="space-y-4" aria-label="Decision and audit">
      <div className="panel space-y-5 p-5">
        <Heading aside={<span className="text-xs text-faint">Actions are simulated</span>}>Decision</Heading>
        <Stages stage={stage} />
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={busy === "triage" ? "busy" : run ? `${run.id}:${run.status}` : "idle"}
            initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2 }} className="space-y-5">
            {busy === "triage" ? (
              <div className="text-sm" role="status">
                <p className="display flex items-center gap-2 text-2xl text-live"><Loader2 {...ICON} className="animate-spin" />Triage running</p>
                <p className="mt-1 text-dim">The agent is reading telemetry and searching runbooks. Its steps appear in the trace when it returns</p>
              </div>
            ) : !run ? (
              <div className="text-sm">
                <p className="display text-2xl">{loaded ? "Not triaged yet" : "Loading"}</p>
                <p className="mt-1 text-dim">Triage only reads. Nothing changes until you approve a plan</p>
              </div>
            ) : (
              <>
                <div>
                  <p className={`display text-2xl ${OUTCOME[run.status].tone}`}>{OUTCOME[run.status].title}</p>
                  {run.reason && <p className="mt-1 text-sm text-dim">{run.reason}</p>}
                  {run.approval?.approver && <p className="mt-1 text-sm text-dim">By {run.approval.approver}{run.approval.comment && `: ${run.approval.comment}`}</p>}
                </div>
                <Why run={run} />
                <Plan run={run} />
              </>
            )}
          </motion.div>
        </AnimatePresence>

        {run?.status === "pending_approval" && run.approval && busy !== "triage" && (
          <div className="sticky bottom-0 border-t-2 border-hold z-10 -mx-5 space-y-2 bg-panel px-5 pt-4 pb-3">
            <p className="text-xs text-faint">Plan hash<span className="mt-0.5 block font-mono text-[11px] break-all text-dim">{run.approval.plan_hash}</span></p>
            <label htmlFor="approver" className="sr-only">Your name</label>
            <input id="approver" className="field" placeholder="Your name (required)" maxLength={80} autoComplete="off" value={approver} onChange={(e) => setApprover(e.target.value)} />
            <label htmlFor="comment" className="sr-only">Comment</label>
            <input id="comment" className="field" placeholder="Comment (optional)" maxLength={500} autoComplete="off" value={comment} onChange={(e) => setComment(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button tone="hold" className="flex-[2]" busy={busy === "approved"} disabled={busy !== null} onClick={() => decide("approved")}>
                {busy !== "approved" && <ShieldCheck {...ICON} />}Approve &amp; Execute
              </Button>
              <Button tone="bad" className="flex-1" busy={busy === "rejected"} disabled={busy !== null} onClick={() => decide("rejected")}>
                {busy !== "rejected" && <X {...ICON} />}Reject
              </Button>
            </div>
          </div>
        )}
        {run?.status === "approved" && (
          <Button tone="hold" className="w-full" busy={busy === "resume"} disabled={busy !== null} onClick={() => act("resume", () => resume(run.id))}>
            <Play {...ICON} />Execute the approved plan
          </Button>
        )}
        {canTriage && loaded && (
          <Button tone={run ? "ghost" : "primary"} className="w-full" busy={busy === "triage"} disabled={busy !== null} onClick={triage}>
            {busy !== "triage" && <Radar {...ICON} />}{run ? "Run triage again" : "Run triage"}
          </Button>
        )}
        {finished && !answer && (
          <Button className="w-full" busy={busy === "reveal"} disabled={busy !== null} onClick={() => act("reveal", async () => setAnswer(await api.reveal(incident.id)))}>
            <Eye {...ICON} />Reveal simulator answer
          </Button>
        )}
        {answer && finished && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="overflow-hidden rounded-[12px] bg-raised text-sm">
            <div className="space-y-2 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold">{sentence(answer.ground_truth.scenario)}</p>
                <Button label="Close answer" className="w-10 shrink-0 !px-0" onClick={() => setAnswer(null)}><X {...ICON} /></Button>
              </div>
              <p className="text-dim">{answer.ground_truth.root_cause}</p>
              <p className="font-mono text-[11px] text-faint">True fault {clock(answer.ground_truth.fault_start)} to {clock(answer.ground_truth.fault_end)}, expected {answer.ground_truth.runbook_id}</p>
              {answer.runs.map((r) => (
                <p key={r.id} className={`flex items-center gap-1.5 text-xs ${r.runbook_correct ? "text-good" : "text-bad"}`}>
                  {r.runbook_correct ? <Check {...ICON} /> : <X {...ICON} />}
                  <span className="font-mono">{r.id.slice(4, 12)}</span>
                  {words(r.status)}: {r.runbook_correct ? "right runbook" : "no correct runbook"}
                </p>
              ))}
            </div>
          </motion.div>
        )}
      </div>
      <AuditTimeline run={run} audit={audit} />
    </aside>
  );
}

function Stages({ stage }: { stage: number }) {
  return (
    <ol className="flex items-center gap-1 text-xs" aria-label="Progress">
      {["Idle", "Triage", "Approval", "Outcome"].map((name, i) => (
        <li key={name} aria-current={i === stage ? "step" : undefined} className="flex-1">
          <span className={`block h-0.5 transition-colors duration-300 ${i === stage ? (name === "Approval" ? "bg-hold" : "bg-live") : i < stage ? "bg-ink/40" : "bg-ink/15"}`} />
          <span className={`mt-1.5 block ${i === stage ? "font-semibold text-ink" : "text-faint"}`}>{name}</span>
        </li>
      ))}
    </ol>
  );
}

const Title = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
  <h3 className="mb-2 flex items-center gap-2 text-xs font-medium text-faint">{icon}{children}</h3>
);

function Why({ run }: { run: TriageRun }) {
  const { finding } = run;
  if (!finding) return null;
  // The rules reasoner appends the raw numbers in brackets; the evidence table shows them.
  const claim = finding.root_cause.split(" (")[0];
  return (
    <>
      <section className="border-t border-line pt-4">
        <Title icon={<TriangleAlert {...ICON} />}>Root cause</Title>
        <p className="text-base font-medium">{claim}</p>
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-raised">
          <motion.div className="h-full rounded-full bg-live" initial={{ width: 0 }} animate={{ width: percent(finding.confidence) }} transition={{ duration: 0.6 }} />
        </div>
        <p className="mt-1 text-[11px] text-faint">Confidence <span className="font-mono">{finding.confidence.toFixed(2)}</span>, by {finding.reasoner}</p>
        {run.signals.length > 0 && (
          <table className="mt-2 w-full text-xs">
            <thead className="text-faint">
              <tr><th className="py-1 text-left font-medium">Signal</th><th className="text-right font-medium">Typical</th><th className="text-right font-medium">Peak</th></tr>
            </thead>
            <tbody>
              {run.signals.map((s) => (
                <tr key={s.signal} className="border-t border-line">
                  <td className="py-1">{signalName(s.signal)}</td>
                  <td className="text-right font-mono text-dim">{signalValue(s.signal, s.typical)}</td>
                  <td className="text-right font-mono text-warn">{signalValue(s.signal, s.peak)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {run.candidates.length > 0 && (
        <section className="border-t border-line pt-4">
          <Title icon={<BookOpen {...ICON} />}>Runbook citations</Title>
          <ul className="divide-y divide-line">
            {run.candidates.map((m) => (
              <li key={m.runbook_id} className={`py-2 ${m.runbook_id === finding.runbook_id ? "" : "text-dim"}`}>
                <p className="flex justify-between gap-2 text-sm"><span className={m.runbook_id === finding.runbook_id ? "font-semibold" : ""}>{m.title.replace("Runbook: ", "")}</span><span className="font-mono text-xs text-dim">{m.score.toFixed(3)}</span></p>
                <p className="text-[11px] text-faint">{m.matched_signals.map(signalName).join(", ") || "No matching signals"}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function Plan({ run }: { run: TriageRun }) {
  if (!run.plan) return null;
  return (
    <section className="border-t border-line pt-4">
      <Title icon={<UserCheck {...ICON} />}>Proposed plan</Title>
      <ol className="space-y-2">
        {run.plan.actions.map((a, i) => (
          <motion.li key={a.tool} initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.08 }}
            className="flex items-baseline gap-3 text-sm">
            <span className="figure-num w-4 shrink-0 text-xl text-faint">{i + 1}</span>
            <span><b className="font-semibold">{sentence(a.tool)}</b> <span className="text-dim">on {a.service}{a.replicas ? ` (+${a.replicas} replicas)` : ""}</span></span>
          </motion.li>
        ))}
      </ol>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer font-medium text-dim hover:text-ink">Runbook steps ({run.plan.runbook_steps.length}), for review, not executed</summary>
        <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-dim">{run.plan.runbook_steps.map((s) => <li key={s}>{s}</li>)}</ol>
      </details>
    </section>
  );
}
