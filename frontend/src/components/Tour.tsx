import { X } from "lucide-react";
import { useState } from "react";
import { Modal } from "./Modal.tsx";
import { Button, ICON } from "./ui.tsx";

type Area = "queue" | "telemetry" | "decision" | "audit" | "scorecard";

export const STEPS: { area: Area; title: string; where: string; what: string; when: string }[] = [
  {
    area: "queue", title: "Queue and simulation", where: "Left sidebar, or Incidents and New on a small screen",
    what: "Pick one of three faults, clean or noisy telemetry and a seed. The queue lists incidents, with those waiting for you first.",
    when: "Start here. The same fault, telemetry and seed always give the same incident.",
  },
  {
    area: "telemetry", title: "Telemetry and replay", where: "Centre of the console",
    what: "The anomaly score against its threshold, the signals behind it and the log lines. Replay steps through the incident without showing what comes later.",
    when: "Read it before you judge a plan: check that the breach and the flagged signals match the claim.",
  },
  {
    area: "decision", title: "Decision and approval", where: "Right of the console, below the chart on a smaller screen",
    what: "Run triage for a root cause, cited runbooks and a plan. Approve and execute, or reject. Both need your name.",
    when: "Approve only when the evidence supports the plan. An incident gets at most one remediation.",
  },
  {
    area: "audit", title: "Audit trace", where: "Under the decision panel",
    what: "Every tool call and human decision, in the order written. Entries cannot be edited or deleted.",
    when: "Open it to see what the agent read and who decided what.",
  },
  {
    area: "scorecard", title: "Scorecard and evaluation", where: "The Scorecard view",
    what: "Scores detection, runbook retrieval and triage on seeds the models never saw, beside the guardrail checks.",
    when: "Run it before trusting the proposals, and again after changing a detector or a runbook.",
  },
];

/** A small plan of the console with one area filled in. */
function Plan({ area }: { area: Area }) {
  const box = (name: Area, label: string, className: string) => (
    <span className={`grid place-items-center rounded-md border px-1 text-center ${className} ${name === area ? "border-live bg-live font-semibold text-panel" : "border-line bg-raised text-faint"}`}>
      {label}
    </span>
  );
  return (
    <div className="grid h-32 grid-cols-[1fr_2fr_1.3fr] grid-rows-[1fr_1fr_auto] gap-1.5 text-[11px]" aria-hidden="true">
      {box("queue", "Queue", "row-span-2")}
      {box("telemetry", "Telemetry", "row-span-2")}
      {box("decision", "Decision", "")}
      {box("audit", "Audit", "")}
      {box("scorecard", "Scorecard", "col-span-3 h-6")}
    </div>
  );
}

export function Tour({ onDone }: { onDone: () => void }) {
  const [index, setIndex] = useState(0);
  const step = STEPS[index]!;
  const last = index === STEPS.length - 1;
  return (
    <Modal label="Environment tour" onClose={onDone}>
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between gap-4">
          <p className="text-xs font-medium text-faint">Step {index + 1} of {STEPS.length}</p>
          <Button label="Close tour" className="w-10 !px-0" onClick={onDone}><X {...ICON} /></Button>
        </div>
        <Plan area={step.area} />
        <div aria-live="polite" className="min-h-56 space-y-2 sm:min-h-48">
          <h2 className="display text-2xl">{step.title}</h2>
          <p className="text-xs text-faint">{step.where}</p>
          <p className="text-sm">{step.what}</p>
          <p className="text-sm text-dim"><b className="font-semibold text-ink">When to use it:</b> {step.when}</p>
        </div>
        <div className="flex items-center gap-2">
          {!last && <Button onClick={onDone}>Skip</Button>}
          <span className="flex-1" />
          {index > 0 && <Button onClick={() => setIndex(index - 1)}>Back</Button>}
          <Button tone="primary" onClick={() => (last ? onDone() : setIndex(index + 1))}>{last ? "Finish" : "Next"}</Button>
        </div>
      </div>
    </Modal>
  );
}
