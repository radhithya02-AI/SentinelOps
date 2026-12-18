import { ArrowRight, X } from "lucide-react";
import { useState } from "react";
import { Modal } from "./Modal.tsx";
import { Button, ICON } from "./ui.tsx";

const LOOP = [
  ["Simulate", "You inject a fault into a mock service. Its metrics and logs are generated, not real."],
  ["Triage", "The agent only reads. It scores the telemetry, cites runbooks and may propose a plan."],
  ["Decide", "Nothing changes until a named person approves or rejects that exact plan."],
  ["Record", "Each step goes into an append-only audit log."],
];

/** `onClose` is given only to someone reviewing it again; a first visit has to accept. `accounts`: signed in to a server with accounts. */
export function Welcome({ onAccept, onClose, accounts = false }: { onAccept: () => void; onClose?: () => void; accounts?: boolean }) {
  const [ticked, setTicked] = useState(false);
  return (
    <Modal label="About SentinelOps" onClose={onClose} className="sheet-wide">
      <div className="space-y-5 p-5 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <h2 className="display text-3xl text-balance">Before you start</h2>
          {onClose && <Button label="Close" className="w-10 !px-0" onClick={onClose}><X {...ICON} /></Button>}
        </div>
        <p className="text-dim">
          SentinelOps watches a simulated service, finds what broke and proposes a fix. It is a human-in-the-loop
          tool: the software investigates, and you decide.
        </p>
        <ol className="threshold-rule space-y-3 pt-4">
          {LOOP.map(([name, text]) => (
            <li key={name} className="grid gap-1 sm:grid-cols-[96px_1fr]">
              <span className="display text-base">{name}</span>
              <span className="text-sm text-dim">{text}</span>
            </li>
          ))}
        </ol>
        <p className="rounded-[12px] bg-raised p-3 text-sm">
          Actions are simulated and touch no real infrastructure.{" "}
          {accounts
            ? "Your account keeps its incidents, runs and audit trail apart from other visitors. Approver names are still self-reported, and a free demo server can reset, so keep nothing you need."
            : "There is no sign-in, so approver names are self-reported and the app is meant to run on your own machine only."}
        </p>
        {onClose ? (
          <Button tone="primary" className="w-full" onClick={onAccept}>Take the tour<ArrowRight {...ICON} /></Button>
        ) : (
          <>
            <label className="flex cursor-pointer items-start gap-3 text-sm font-medium">
              <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-live" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
              I have read this and understand that I am responsible for every approval I give
            </label>
            <Button tone="primary" className="w-full" disabled={!ticked} onClick={onAccept}>
              Accept and continue<ArrowRight {...ICON} />
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}
